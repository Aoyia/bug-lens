import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCaptureIssue,
  dataUrlToBytes,
  enqueueByKey,
  toEvidenceImageMimeType,
  withTimeout,
} from "../../src/shared/utils.ts";

test("withTimeout: 正常完成时返回结果并清理定时器", async () => {
  let cleared = false;
  const origClear = globalThis.clearTimeout;
  (globalThis as any).clearTimeout = (id: any) => {
    cleared = true;
    origClear(id);
  };
  try {
    const value = await withTimeout(Promise.resolve("ok"), 500, "TIMEOUT");
    assert.equal(value, "ok");
    assert.equal(cleared, true);
  } finally {
    globalThis.clearTimeout = origClear;
  }
});

test("withTimeout: 超时抛出指定错误，AbortSignal 立即中断", async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 20, "MY_TIMEOUT"),
    /MY_TIMEOUT/
  );

  const ac = new AbortController();
  const p = withTimeout(new Promise(() => {}), 5000, "MY_TIMEOUT", ac.signal);
  ac.abort();
  await assert.rejects(p, /CAPTURE_ABORTED/);

  await assert.rejects(
    withTimeout(Promise.resolve(1), 5000, "MY_TIMEOUT", ac.signal),
    /CAPTURE_ABORTED/
  );
});

test("dataUrlToBytes: 真实解析 PNG/JPEG/WebP MIME 并解码字节", () => {
  const b64 = Buffer.from("hello").toString("base64");
  const png = dataUrlToBytes(`data:image/png;base64,${b64}`);
  assert.equal(png.mimeType, "image/png");
  assert.equal(Buffer.from(png.bytes).toString("utf8"), "hello");
  assert.equal(png.buffer.byteLength, 5);

  const jpeg = dataUrlToBytes(`data:IMAGE/JPEG;base64,${b64}`);
  assert.equal(jpeg.mimeType, "image/jpeg");
  assert.equal(toEvidenceImageMimeType("image/jpg"), "image/jpeg");
  assert.equal(toEvidenceImageMimeType("image/webp"), "image/webp");
  assert.equal(
    toEvidenceImageMimeType("application/octet-stream", "image/png"),
    "image/png"
  );

  assert.throws(
    () =>
      dataUrlToBytes("invalid-data-url", { invalidErrorMessage: "CUSTOM_ERR" }),
    /CUSTOM_ERR/
  );
});

test("buildCaptureIssue: 构造标准 CaptureIssue 结构", () => {
  const before = Date.now();
  const item = buildCaptureIssue("CODE_1", "msg", "screenshot", false);
  assert.equal(item.code, "CODE_1");
  assert.equal(item.message, "msg");
  assert.equal(item.source, "screenshot");
  assert.equal(item.recoverable, false);
  assert.ok(item.occurredAt >= before);
});

test("enqueueByKey: 同 key 严格串行、异常不阻断后续并在完成后自动回收", async () => {
  const queues = new Map<string, Promise<unknown>>();
  const order: string[] = [];

  const p1 = enqueueByKey(queues, "k1", async () => {
    order.push("start-1");
    await new Promise((r) => setTimeout(r, 20));
    order.push("end-1");
    return 1;
  });
  const p2 = enqueueByKey(queues, "k1", async () => {
    order.push("fail-2");
    throw new Error("boom");
  });
  const p3 = enqueueByKey(queues, "k1", async () => {
    order.push("run-3");
    return 3;
  });

  assert.equal(await p1, 1);
  await assert.rejects(p2, /boom/);
  assert.equal(await p3, 3);
  assert.deepEqual(order, ["start-1", "end-1", "fail-2", "run-3"]);
  // 等待队列清理微任务完成
  await Promise.resolve();
  assert.equal(queues.size, 0);
});
