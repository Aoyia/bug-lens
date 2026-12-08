import { DevProfiler } from "../shared/dev-profiler.ts";
import { recordMicroOp } from "../diagnostics/diagnostics-store.ts";
import type {
  IssueScene,
  NetworkEntry,
  RecordingSession,
} from "../shared/protocol.ts";
import {
  applyFrameworkStateEvidenceCountsDelta,
  applyIssueSceneEvidenceCountsDelta,
  applyNetworkEvidenceCountsDelta,
  createEmptyEvidenceCounts,
} from "./evidence-summary.ts";
import { openEvidenceDatabase, type StoreName } from "./indexed-db-schema.ts";
import { t } from "../shared/i18n.ts";

export type BudgetWriteResult = {
  stored: boolean;
  usedBytes: number;
  limitReached: boolean;
};
export type StorageBudgetListener = (
  sessionId: string,
  result: BudgetWriteResult
) => void;
/** 全局唯一的预算写入结果监听器（供存储健康协调模块订阅）。 */
let budgetListener: StorageBudgetListener | undefined;

export function setStorageBudgetListener(
  listener: StorageBudgetListener | undefined
): void {
  budgetListener = listener;
}

/**
 * 入队期 O(1)/浅层字节近似估算：彻底避免在打开的 IndexedDB 事务内递归遍历大对象与逐字符计算 UTF-8，
 * 大幅缩短事务持锁窗口。
 */
export function fastApproximateBytes(
  storeName: StoreName,
  value: unknown
): number {
  if (value == null || typeof value !== "object") return 0;
  const rec = value as Record<string, any>;
  switch (storeName) {
    case "mediaChunks": {
      const chunk = rec.chunk;
      const chunkBytes =
        chunk instanceof ArrayBuffer
          ? chunk.byteLength
          : ArrayBuffer.isView(chunk)
            ? chunk.byteLength
            : 0;
      return 128 + chunkBytes;
    }
    case "evidenceAssets": {
      const bytes = rec.bytes;
      const assetBytes =
        bytes instanceof ArrayBuffer
          ? bytes.byteLength
          : ArrayBuffer.isView(bytes)
            ? bytes.byteLength
            : 0;
      return 160 + assetBytes;
    }
    case "consoleEntries": {
      const textLen = typeof rec.text === "string" ? rec.text.length : 0;
      const urlLen = typeof rec.url === "string" ? rec.url.length : 0;
      const sourceLen = typeof rec.source === "string" ? rec.source.length : 0;
      const idLen = typeof rec.id === "string" ? rec.id.length : 0;
      const sidLen =
        typeof rec.sessionId === "string" ? rec.sessionId.length : 0;
      const stackLen = Array.isArray(rec.stackTrace)
        ? rec.stackTrace.length
        : 0;
      return 64 + idLen + sidLen + textLen + urlLen + sourceLen + stackLen * 96;
    }
    case "networkEntries": {
      const urlLen = typeof rec.url === "string" ? rec.url.length : 0;
      const reqBodyLen =
        typeof rec.requestBody === "string" ? rec.requestBody.length : 0;
      const reqHeaderCount =
        rec.requestHeaders && typeof rec.requestHeaders === "object"
          ? Object.keys(rec.requestHeaders).length
          : 0;
      const resp = rec.response;
      let respBytes = 0;
      if (resp && typeof resp === "object") {
        const bodyBytes =
          typeof resp.capturedByteLength === "number"
            ? resp.capturedByteLength
            : typeof resp.byteLength === "number"
              ? resp.byteLength
              : typeof resp.body === "string"
                ? resp.body.length
                : 0;
        const respHeaderCount =
          resp.headers && typeof resp.headers === "object"
            ? Object.keys(resp.headers).length
            : 0;
        const errLen = typeof resp.error === "string" ? resp.error.length : 0;
        respBytes = 64 + bodyBytes + respHeaderCount * 48 + errLen;
      }
      return 192 + urlLen + reqBodyLen + reqHeaderCount * 48 + respBytes;
    }
    case "interactions": {
      const screenshotLen =
        typeof rec.screenshot?.dataUrl === "string"
          ? rec.screenshot.dataUrl.length
          : 0;
      const textLen =
        typeof rec.element?.text === "string" ? rec.element.text.length : 0;
      const valLen =
        typeof rec.metadata?.value === "string" ? rec.metadata.value.length : 0;
      const locatorCount = Array.isArray(rec.element?.locators)
        ? rec.element.locators.length
        : 0;
      return 384 + screenshotLen + textLen + valLen + locatorCount * 80;
    }
    case "issueScenes": {
      const noteLen =
        typeof rec.userNote === "string" ? rec.userNote.length : 0;
      const expectedLen =
        typeof rec.expected?.text === "string" ? rec.expected.text.length : 0;
      const htmlLen =
        typeof rec.domSnapshot?.sanitizedHtml === "string"
          ? rec.domSnapshot.sanitizedHtml.length
          : 0;
      const seqInteractions = Array.isArray(rec.sequenceContext?.interactions)
        ? rec.sequenceContext.interactions.length
        : 0;
      const seqConsole = Array.isArray(rec.sequenceContext?.consoleEntries)
        ? rec.sequenceContext.consoleEntries.length
        : 0;
      return (
        384 +
        noteLen +
        expectedLen +
        htmlLen +
        seqInteractions * 140 +
        seqConsole * 96
      );
    }
    case "frameworkStates": {
      const urlLen =
        typeof rec.page?.url === "string" ? rec.page.url.length : 0;
      const parentCount = Array.isArray(rec.snapshot?.parentChain)
        ? rec.snapshot.parentChain.length
        : 0;
      const globalKeys =
        rec.globalState && typeof rec.globalState === "object"
          ? Object.keys(rec.globalState).length
          : 0;
      const localKeys =
        rec.webStorage?.localStorage &&
        typeof rec.webStorage.localStorage === "object"
          ? Object.keys(rec.webStorage.localStorage).length
          : 0;
      const sessionKeys =
        rec.webStorage?.sessionStorage &&
        typeof rec.webStorage.sessionStorage === "object"
          ? Object.keys(rec.webStorage.sessionStorage).length
          : 0;
      return (
        384 +
        urlLen +
        parentCount * 160 +
        (globalKeys + localKeys + sessionKeys) * 64
      );
    }
    default: {
      let total = 128;
      for (const key in rec) {
        if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
        const v = rec[key];
        if (typeof v === "string") total += v.length;
        else if (v instanceof ArrayBuffer) total += v.byteLength;
        else if (ArrayBuffer.isView(v)) total += v.byteLength;
        else total += 16;
      }
      return total;
    }
  }
}

export async function putWithinSessionBudget<T extends { sessionId: string }>(
  storeName: StoreName,
  value: T
): Promise<BudgetWriteResult> {
  return batchPutWithinSessionBudget(storeName, value);
}

type PendingBatchItem<T> = {
  storeName: StoreName;
  value: T;
  estimatedBytes: number;
  resolve: (result: BudgetWriteResult) => void;
  reject: (error: unknown) => void;
};

/**
 * 批量合并窗口：高频证据写入（如交互/网络事件）在 200ms 内并入同一事务，
 * 将大量小事务合并为少量事务，显著降低 IndexedDB 提交开销。
 */
const BATCH_INTERVAL_MS = 200;
/** 单事务分片最大条目数：避免单个巨型事务长时间垄断锁表导致查询饥饿。 */
const MAX_BATCH_SIZE = 100;
/** 待批量写入队列（Promise 形式挂起，等待合并窗口关闭后统一处理）。 */
let pendingBatchQueue: PendingBatchItem<any>[] = [];
let batchTimer: ReturnType<typeof setTimeout> | undefined;
let activeFlushPromise: Promise<void> = Promise.resolve();

/** 立即清空队列并执行批量写入；通常由页面可见性切换等时机显式触发，避免数据滞留。 */
export function flushStorageBatchQueue(): Promise<void> {
  if (batchTimer) {
    clearTimeout(batchTimer);
    batchTimer = undefined;
  }
  if (pendingBatchQueue.length === 0) {
    return activeFlushPromise;
  }
  const itemsToFlush = pendingBatchQueue;
  pendingBatchQueue = [];
  const currentFlush = activeFlushPromise
    .catch(() => {})
    .then(() => executeBatchPut(itemsToFlush));
  activeFlushPromise = currentFlush;
  return currentFlush;
}

function batchPutWithinSessionBudget<T extends { sessionId: string }>(
  storeName: StoreName,
  value: T
): Promise<BudgetWriteResult> {
  // 入队阶段即完成 O(1)/浅层字节近似计算，避免在 IDB 事务打开后再计算
  const estimatedBytes = fastApproximateBytes(storeName, value);
  return new Promise((resolve, reject) => {
    // 入队并延迟启动计时器：同一窗口内的后续写入复用该计时器，从而批量合并
    pendingBatchQueue.push({
      storeName,
      value,
      estimatedBytes,
      resolve,
      reject,
    });
    if (pendingBatchQueue.length >= MAX_BATCH_SIZE) {
      if (batchTimer) {
        clearTimeout(batchTimer);
        batchTimer = undefined;
      }
      flushStorageBatchQueue().catch(() => {});
    } else if (!batchTimer) {
      batchTimer = setTimeout(() => {
        batchTimer = undefined;
        flushStorageBatchQueue().catch(() => {});
      }, BATCH_INTERVAL_MS);
    }
  });
}

async function executeBatchPut(items: PendingBatchItem<any>[]): Promise<void> {
  if (items.length === 0) return;

  for (let i = 0; i < items.length; i += MAX_BATCH_SIZE) {
    const chunk = items.slice(i, i + MAX_BATCH_SIZE);
    try {
      await executeBatchChunk(chunk);
    } catch {
      // 分片异常已在事务级别 reject 给对应 item，此处继续消化后续分片
    }
    if (i + MAX_BATCH_SIZE < items.length) {
      // 分片之间 yield 事件循环，给读取和其他并发事务释放调度窗口
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}

function resolveItemKey(item: PendingBatchItem<any>): IDBValidKey | undefined {
  return (item.value as { id?: IDBValidKey })?.id ?? item.value?.sessionId;
}

function needsPreviousLookup(storeName: StoreName): boolean {
  return (
    storeName === "networkEntries" ||
    storeName === "issueScenes" ||
    storeName === "exportSelections" ||
    storeName === "exportArtifacts"
  );
}

async function executeBatchChunk(
  chunk: PendingBatchItem<any>[]
): Promise<void> {
  if (chunk.length === 0) return;

  const tBatchStart = performance.now();
  const endBatchTimer = DevProfiler.time(
    `IndexedDB 批量分片写入 (${chunk.length} 条记录)`
  );
  let database: IDBDatabase;
  try {
    database = await openEvidenceDatabase();
  } catch (err) {
    for (const item of chunk) {
      item.reject(err);
    }
    throw err;
  }

  // Store 粒度隔离：仅锁定当前分片实际涉及的 Object Stores + sessions
  const storeNameSet = new Set<StoreName>();
  for (const item of chunk) {
    storeNameSet.add(item.storeName);
  }
  storeNameSet.add("sessions");
  const storeNames = Array.from(storeNameSet);

  return new Promise((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(storeNames, "readwrite");
    } catch (err) {
      // 事务创建失败时仅拒绝当前分片，绝不关闭全局数据库连接，避免连带导致媒体分片写入中断
      for (const item of chunk) {
        item.reject(err);
      }
      reject(err);
      return;
    }
    const sessionsStore = transaction.objectStore("sessions");

    // 会话缓存：同一分片内多次写入同一会话时复用内存中的用量与摘要快照，避免重复读库
    const sessionCache = new Map<
      string,
      { session: RecordingSession; updated: boolean }
    >();
    const itemResults: Array<{
      item: PendingBatchItem<any>;
      result: BudgetWriteResult;
    }> = [];
    const failedItemIndices = new Set<number>();

    let hasError = false;

    const finishChunk = (previousValues: any[]) => {
      // 追踪同一分片内同主键的最新已写入值，防止批内重复写同 ID 造成字节与摘要双计
      const inChunkLatest = new Map<string, any>();

      for (let j = 0; j < chunk.length; j++) {
        if (failedItemIndices.has(j)) continue;

        const it = chunk[j];
        const itemKey = resolveItemKey(it);
        const compositeKey =
          itemKey != null ? `${it.storeName}:${String(itemKey)}` : undefined;
        const prev =
          compositeKey && inChunkLatest.has(compositeKey)
            ? inChunkLatest.get(compositeKey)
            : previousValues[j];
        const cached = it.value?.sessionId
          ? sessionCache.get(it.value.sessionId)
          : undefined;
        const session = cached?.session;

        if (!session) {
          itemResults.push({
            item: it,
            result: { stored: false, usedBytes: 0, limitReached: false },
          });
          continue;
        }

        const prevBytes = prev ? fastApproximateBytes(it.storeName, prev) : 0;
        const delta = Math.max(0, it.estimatedBytes - prevBytes);
        const usedBytes = session.storage?.usedBytes ?? 0;

        if (usedBytes + delta > session.options.maxSessionBytes) {
          session.storage = { usedBytes, limitReached: true };
          cached.updated = true;
          itemResults.push({
            item: it,
            result: { stored: false, usedBytes, limitReached: true },
          });
          continue;
        }

        const nextUsedBytes = Math.max(0, usedBytes + delta);
        const isNearLimit =
          nextUsedBytes >= session.options.maxSessionBytes * 0.9;
        try {
          const s = transaction.objectStore(it.storeName);
          s.put(it.value);
        } catch (err) {
          hasError = true;
          it.reject(err);
          failedItemIndices.add(j);
          continue;
        }

        // 新会话（显式带 evidenceCounts 或首次写入且 usedBytes === 0）增量维护 evidenceCounts 摘要；
        // 历史旧会话（usedBytes > 0 且无 evidenceCounts）保持 undefined 供读路径安全降级。
        if (!session.evidenceCounts && session.storage?.usedBytes === 0) {
          session.evidenceCounts = createEmptyEvidenceCounts();
        }
        if (session.evidenceCounts) {
          if (it.storeName === "networkEntries") {
            session.evidenceCounts = applyNetworkEvidenceCountsDelta(
              session.evidenceCounts,
              prev as NetworkEntry | undefined,
              it.value as NetworkEntry
            );
          } else if (it.storeName === "issueScenes") {
            session.evidenceCounts = applyIssueSceneEvidenceCountsDelta(
              session.evidenceCounts,
              prev as IssueScene | undefined,
              it.value as IssueScene
            );
          } else if (it.storeName === "frameworkStates") {
            session.evidenceCounts = applyFrameworkStateEvidenceCountsDelta(
              session.evidenceCounts,
              prev,
              it.value
            );
          }
        }

        if (compositeKey) {
          inChunkLatest.set(compositeKey, it.value);
        }

        session.storage = {
          usedBytes: nextUsedBytes,
          limitReached: isNearLimit,
        };
        cached.updated = true;

        itemResults.push({
          item: it,
          result: {
            stored: true,
            usedBytes: nextUsedBytes,
            limitReached: isNearLimit,
          },
        });
      }

      // 会话用量与证据摘要单次回写：单批次全部完成时才对有变动的会话执行一次 sessionsStore.put
      for (const { session, updated } of sessionCache.values()) {
        if (updated) {
          try {
            sessionsStore.put(session);
          } catch {
            hasError = true;
          }
        }
      }
    };

    const startProcessingItems = () => {
      let pendingGets = 0;
      const previousValues = new Array(chunk.length);

      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        // 仅可能存在“更新旧记录”的 Store（如网络条目补全、问题现场状态更新、导出态更新）需要读取旧值以计算增量；
        // 纯追加写入的 Store（日志、交互、媒体分片、框架状态）每条记录 ID 均为新 UUID，旧值必为 undefined，直接跳过 get
        if (needsPreviousLookup(item.storeName)) {
          const key = resolveItemKey(item);
          if (key == null) {
            continue;
          }

          pendingGets++;
          try {
            const store = transaction.objectStore(item.storeName);
            const req = store.get(key);

            req.onsuccess = () => {
              previousValues[i] = req.result;
              pendingGets--;
              if (pendingGets === 0) {
                finishChunk(previousValues);
              }
            };

            req.onerror = (event) => {
              event.preventDefault();
              event.stopPropagation();
              hasError = true;
              item.reject(req.error);
              failedItemIndices.add(i);
              pendingGets--;
              if (pendingGets === 0) {
                finishChunk(previousValues);
              }
            };
          } catch (err) {
            hasError = true;
            item.reject(err);
            failedItemIndices.add(i);
            pendingGets--;
            if (pendingGets === 0) {
              finishChunk(previousValues);
            }
          }
        }
      }

      if (pendingGets === 0) {
        finishChunk(previousValues);
      }
    };

    const sessionIds = Array.from(
      new Set(
        chunk
          .map((it) => it.value?.sessionId)
          .filter(
            (sid): sid is string => typeof sid === "string" && sid.length > 0
          )
      )
    );

    if (sessionIds.length === 0) {
      startProcessingItems();
    } else {
      let loadedSessions = 0;
      for (const sid of sessionIds) {
        try {
          const sReq = sessionsStore.get(sid);
          sReq.onsuccess = () => {
            const s = sReq.result as RecordingSession | undefined;
            if (s) {
              sessionCache.set(sid, {
                session: {
                  ...s,
                  ...(s.evidenceCounts
                    ? { evidenceCounts: { ...s.evidenceCounts } }
                    : {}),
                },
                updated: false,
              });
            }
            loadedSessions++;
            if (loadedSessions === sessionIds.length) {
              startProcessingItems();
            }
          };
          sReq.onerror = (event) => {
            event.preventDefault();
            event.stopPropagation();
            hasError = true;
            loadedSessions++;
            if (loadedSessions === sessionIds.length) {
              startProcessingItems();
            }
          };
        } catch {
          hasError = true;
          loadedSessions++;
          if (loadedSessions === sessionIds.length) {
            startProcessingItems();
          }
        }
      }
    }

    // 事务成功提交后才统一 resolve：保证调用方拿到的结果对应的是已落盘状态
    transaction.oncomplete = () => {
      const batchDurationMs = performance.now() - tBatchStart;
      endBatchTimer({
        分片写入条数: chunk.length,
        "参与 Store": storeNames.join(", "),
      });
      if (sessionIds[0]) {
        recordMicroOp(sessionIds[0], {
          category: "storage-batch-flush",
          name: "idb-batch-commit",
          durationMs: batchDurationMs,
          status: hasError ? "degraded" : "ok",
          detail: {
            itemCount: chunk.length,
            stores: storeNames,
          },
        });
      }
      for (const { item, result } of itemResults) {
        // 通过全局监听器广播每个写入的预算结果（供存储健康协调通知 UI）
        if (budgetListener && item.value?.sessionId) {
          budgetListener(item.value.sessionId, result);
        }
        item.resolve(result);
      }
      resolve();
    };

    transaction.onerror = () => {
      const err = transaction.error ?? new Error(t("evidenceBatchWriteError"));
      for (const item of chunk) {
        item.reject(err);
      }
      reject(err);
    };

    transaction.onabort = () => {
      const err =
        transaction.error ?? new Error(t("evidenceBatchWriteAborted"));
      for (const item of chunk) {
        item.reject(err);
      }
      reject(err);
    };
  });
}
