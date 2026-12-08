import type {
  EvidenceState,
  EvidenceSummary,
  IssueScene,
  NetworkEntry,
  RecordingSession,
  SessionEvidenceCounts,
} from "../shared/protocol.ts";
import { t } from "../shared/i18n.ts";

type MediaSummary = { count: number; mimeType?: string };

export function createEmptyEvidenceCounts(): SessionEvidenceCounts {
  return {
    networkCount: 0,
    failedNetworkCount: 0,
    bodyBytes: 0,
    redactedBodyCount: 0,
    truncatedBodyCount: 0,
    issueSceneCount: 0,
    frameworkStateCount: 0,
  };
}

function networkEntryContribution(entry?: NetworkEntry) {
  if (!entry?.response) {
    return {
      networkCount: 0,
      failedNetworkCount: 0,
      bodyBytes: 0,
      redactedBodyCount: 0,
      truncatedBodyCount: 0,
    };
  }
  const resp = entry.response;
  return {
    networkCount: 1,
    failedNetworkCount:
      resp.bodyStatus === "unavailable" || resp.bodyStatus === "pending"
        ? 1
        : 0,
    bodyBytes: resp.capturedByteLength ?? resp.byteLength ?? 0,
    redactedBodyCount: resp.bodyStatus === "redacted" ? 1 : 0,
    truncatedBodyCount: resp.truncated ? 1 : 0,
  };
}

export function applyNetworkEvidenceCountsDelta(
  counts: SessionEvidenceCounts,
  prev: NetworkEntry | undefined,
  next: NetworkEntry | undefined
): SessionEvidenceCounts {
  const before = networkEntryContribution(prev);
  const after = networkEntryContribution(next);
  return {
    ...counts,
    networkCount: Math.max(
      0,
      counts.networkCount + after.networkCount - before.networkCount
    ),
    failedNetworkCount: Math.max(
      0,
      counts.failedNetworkCount +
        after.failedNetworkCount -
        before.failedNetworkCount
    ),
    bodyBytes: Math.max(
      0,
      counts.bodyBytes + after.bodyBytes - before.bodyBytes
    ),
    redactedBodyCount: Math.max(
      0,
      counts.redactedBodyCount +
        after.redactedBodyCount -
        before.redactedBodyCount
    ),
    truncatedBodyCount: Math.max(
      0,
      counts.truncatedBodyCount +
        after.truncatedBodyCount -
        before.truncatedBodyCount
    ),
  };
}

export function applyIssueSceneEvidenceCountsDelta(
  counts: SessionEvidenceCounts,
  prev: IssueScene | undefined,
  next: IssueScene | undefined
): SessionEvidenceCounts {
  const delta = (next ? 1 : 0) - (prev ? 1 : 0);
  if (delta === 0) return counts;
  return {
    ...counts,
    issueSceneCount: Math.max(0, counts.issueSceneCount + delta),
  };
}

export function applyFrameworkStateEvidenceCountsDelta(
  counts: SessionEvidenceCounts,
  prev: unknown | undefined,
  next: unknown | undefined
): SessionEvidenceCounts {
  const delta = (next ? 1 : 0) - (prev ? 1 : 0);
  if (delta === 0) return counts;
  return {
    ...counts,
    frameworkStateCount: Math.max(0, counts.frameworkStateCount + delta),
  };
}

function hasIssue(session: RecordingSession, source: string): boolean {
  return (session?.quality?.issues ?? []).some(
    (entry) => entry.source === source
  );
}

/**
 * 由「开关 / 采集数量 / 是否故障」推导证据状态：
 * - 未开启 → disabled；有故障且一条没采到 → failed；有故障但采到部分 → partial；
 * - 其余正常 → captured。
 */
function enabledState(
  enabled: boolean,
  count: number,
  failed: boolean
): EvidenceState {
  if (!enabled) return "disabled";
  if (failed && count === 0) return "failed";
  if (failed) return "partial";
  return "captured";
}

function resolveIssueScenesState(
  issueScenes: IssueScene[] | undefined,
  fallbackCount: number,
  partialIssueSceneCount = 0
): EvidenceState {
  if (issueScenes) {
    return issueScenes.some((scene) => scene?.status === "failed")
      ? issueScenes.some((scene) => scene?.status === "complete")
        ? "partial"
        : "failed"
      : issueScenes.some((scene) => scene?.status === "partial")
        ? "partial"
        : "captured";
  }
  if (fallbackCount > 0 && partialIssueSceneCount > 0) {
    return "partial";
  }
  return "captured";
}

function assembleEvidenceSummary(
  session: RecordingSession,
  media: MediaSummary,
  counts: SessionEvidenceCounts,
  issueScenes?: IssueScene[]
): EvidenceSummary[] {
  const quality = session?.quality ?? {
    overall: "complete",
    interactionCount: 0,
    confirmedInteractionCount: 0,
    primaryScreenshotCount: 0,
    fallbackScreenshotCount: 0,
    unavailableScreenshotCount: 0,
    consoleEntryCount: 0,
    networkEntryCount: 0,
    issues: [],
  };
  const options = session?.options ?? {
    captureAudio: false,
    captureVideo: false,
    captureScreenshots: false,
    captureConsole: false,
    captureNetwork: false,
    captureNetworkBodies: false,
    privacyMode: "safe" as const,
    mediaTimesliceMs: 1000,
    maxResponseBodyBytes: 0,
    maxSessionBytes: 0,
  };
  const screenshotCount =
    (quality.primaryScreenshotCount ?? 0) +
    (quality.fallbackScreenshotCount ?? 0);
  const unavailableScreenshots = quality.unavailableScreenshotCount ?? 0;

  const networkBodyCount = counts.networkCount;
  const bodyBytes = counts.bodyBytes;
  const redactedBodyCount = counts.redactedBodyCount;
  const truncatedBodyCount = counts.truncatedBodyCount;
  const unavailableBodyCount = counts.failedNetworkCount;
  const issueSceneCount = issueScenes
    ? issueScenes.length
    : counts.issueSceneCount;
  const frameworkStateCount = counts.frameworkStateCount;

  const mediaCount = media?.count ?? 0;
  const videoState = enabledState(
    Boolean(options.captureVideo),
    mediaCount,
    hasIssue(session, "media")
  );
  const screenshotState = !options.captureScreenshots
    ? "disabled"
    : unavailableScreenshots
      ? screenshotCount
        ? "partial"
        : "failed"
      : "captured";
  const consoleState = enabledState(
    Boolean(options.captureConsole),
    quality.consoleEntryCount ?? 0,
    hasIssue(session, "debugger")
  );
  const networkState = enabledState(
    Boolean(options.captureNetwork),
    quality.networkEntryCount ?? 0,
    hasIssue(session, "debugger")
  );
  let bodiesState: EvidenceState = "disabled";
  if (options.captureNetwork && options.captureNetworkBodies) {
    bodiesState = redactedBodyCount
      ? "redacted"
      : unavailableBodyCount
        ? networkBodyCount
          ? "partial"
          : "failed"
        : "captured";
  }

  const issueScenesState = resolveIssueScenesState(
    issueScenes,
    issueSceneCount,
    quality.partialIssueSceneCount ?? 0
  );

  return [
    {
      kind: "video",
      state: videoState,
      count: mediaCount,
      sizeBytes: 0,
      detail: mediaCount
        ? t("webmChunks", String(mediaCount))
        : t("videoNotCaptured"),
    },
    {
      kind: "audio",
      state: !options.captureAudio ? "disabled" : videoState,
      count: options.captureAudio && mediaCount ? 1 : 0,
      sizeBytes: 0,
      detail: options.captureAudio ? t("audioReused") : t("notCaptured"),
    },
    {
      kind: "screenshots",
      state: screenshotState,
      count: screenshotCount,
      sizeBytes: 0,
      detail: !options.captureScreenshots
        ? t("notCaptured")
        : unavailableScreenshots
          ? t("screenshotDetailPartial", [
              String(screenshotCount),
              String(unavailableScreenshots),
            ])
          : t("countItems", String(screenshotCount)),
    },
    {
      kind: "issueScenes",
      state: issueScenesState,
      count: issueSceneCount,
      sizeBytes: 0,
      detail: issueSceneCount
        ? t("issueSceneCountDetail", String(issueSceneCount))
        : t("noIssueScene"),
    },
    {
      kind: "console",
      state: consoleState,
      count: quality.consoleEntryCount ?? 0,
      sizeBytes: 0,
      detail: t("countEntries", String(quality.consoleEntryCount ?? 0)),
    },
    {
      kind: "network",
      state: networkState,
      count: quality.networkEntryCount ?? 0,
      sizeBytes: 0,
      detail: t("countEntries", String(quality.networkEntryCount ?? 0)),
    },
    {
      kind: "networkBodies",
      state: bodiesState,
      count: networkBodyCount,
      sizeBytes: bodyBytes,
      detail: !options.captureNetworkBodies
        ? t("notCaptured")
        : redactedBodyCount && truncatedBodyCount
          ? t("redactedAndTruncatedBodies", [
              String(redactedBodyCount),
              String(truncatedBodyCount),
            ])
          : redactedBodyCount
            ? t("redactedBodies", String(redactedBodyCount))
            : truncatedBodyCount
              ? t("truncatedBodies", String(truncatedBodyCount))
              : t("countEntries", String(networkBodyCount)),
    },
    {
      kind: "frameworkStates",
      state: !options.captureFrameworkState
        ? "disabled"
        : frameworkStateCount > 0
          ? "captured"
          : "partial",
      count: frameworkStateCount,
      sizeBytes: 0,
      detail: !options.captureFrameworkState
        ? t("notCaptured")
        : frameworkStateCount > 0
          ? t("frameworkFrames", String(frameworkStateCount))
          : t("noFrameworkDetected"),
    },
  ];
}

/**
 * 基于会话上增量维护的 evidenceCounts 摘要直接构建证据概况（0 次读取 networkEntries）。
 */
export function buildEvidenceSummaryFromCounts(
  session: RecordingSession,
  media: MediaSummary,
  counts: SessionEvidenceCounts,
  issueScenes?: IssueScene[]
): EvidenceSummary[] {
  return assembleEvidenceSummary(session, media, counts, issueScenes);
}

/**
 * 汇总会话各类证据的采集概况（数量、状态、体积），供会话列表与详情页展示。
 * 网络响应体还会统计实际捕获字节数与脱敏/截断条数。
 */
export function buildEvidenceSummary(
  session: RecordingSession,
  media: MediaSummary,
  networkEntries: NetworkEntry[],
  issueScenes: IssueScene[] = [],
  frameworkStateCount = 0
): EvidenceSummary[] {
  const safeIssueScenes = issueScenes ?? [];
  const counts = createEmptyEvidenceCounts();
  counts.issueSceneCount = safeIssueScenes.length;
  counts.frameworkStateCount = frameworkStateCount;

  for (const entry of networkEntries ?? []) {
    if (!entry?.response) continue;
    counts.networkCount += 1;
    counts.bodyBytes +=
      entry.response.capturedByteLength ?? entry.response.byteLength ?? 0;
    if (entry.response.bodyStatus === "redacted") {
      counts.redactedBodyCount += 1;
    }
    if (entry.response.truncated) {
      counts.truncatedBodyCount += 1;
    }
    if (
      entry.response.bodyStatus === "unavailable" ||
      entry.response.bodyStatus === "pending"
    ) {
      counts.failedNetworkCount += 1;
    }
  }

  return assembleEvidenceSummary(session, media, counts, safeIssueScenes);
}
