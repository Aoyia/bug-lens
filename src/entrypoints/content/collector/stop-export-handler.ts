import { message } from "../../../shared/protocol";
import { t } from "../../../shared/i18n";
import {
  copyTextToClipboard,
  copyRichTextToClipboard,
} from "../../../shared/clipboard";
import {
  incrementPromptCopyCount,
  recordTaskProfile,
} from "../../../diagnostics/diagnostics-store";
import { getSilentExportFailure } from "../../../domain/silent-export";
import { consumeStage2OnboardingToast } from "../../../domain/quick-export-guide";
import {
  DEFAULT_APP_SETTINGS,
  loadAppSettings,
} from "../../../shared/settings";
import { DevProfiler } from "../../../shared/dev-profiler";
import {
  buildExportPipelineDashboard,
  createExportTraceContext,
  getEpochTimestampMs,
  type Stage6Metrics,
} from "../../../export/export-trace";
import type { RecordingWidget, WidgetClickInfo } from "./recording-widget";
import type { InactivityMonitor } from "./inactivity-monitor";

export function createStopExportHandler(deps: {
  getWidget: () => RecordingWidget;
  getMonitor: () => InactivityMonitor | undefined;
  getPausedDurationMs?: () => number;
  getSessionId: () => string | undefined;
  clearSession: () => void;
}): (clickInfo?: WidgetClickInfo) => Promise<void> {
  return async (clickInfo) => {
    const widget = deps.getWidget();
    const monitor = deps.getMonitor();
    const sessionIdSnapshot = deps.getSessionId();

    const t0EpochMs = clickInfo?.clickEpochMs ?? getEpochTimestampMs();
    const t0Perf = clickInfo?.clickTimestamp ?? performance.now();
    const clickResponseDurationMs = Math.max(0, performance.now() - t0Perf);
    const tFreezeStart = performance.now();
    const exportMode = clickInfo?.exportMode ?? "ai";
    const pausedDurationMs =
      deps.getPausedDurationMs?.() ?? monitor?.getPausedDurationMs() ?? 0;
    widget.setSavingState(true, undefined, { kind: "export", exportMode });
    monitor?.stop();
    const uiFreezeDurationMs = performance.now() - tFreezeStart;

    const traceContext = createExportTraceContext(t0EpochMs);
    const tSendEpochMs = getEpochTimestampMs();
    traceContext.stage1 = {
      clickEpochMs: t0EpochMs,
      clickResponseDurationMs,
      uiFreezeDurationMs,
      sendEpochMs: tSendEpochMs,
      totalDurationMs: clickResponseDurationMs + uiFreezeDurationMs,
    };

    try {
      const res = await chrome.runtime.sendMessage(
        message("session/stop", {
          commandId: crypto.randomUUID(),
          // 结束即导出：直出证据包下载，不打开预览页（业务契约，勿改）
          silentExport: true,
          exportMode,
          traceStartMs: t0Perf,
          traceContext,
          pausedDurationMs,
        })
      );
      const exportFailure = getSilentExportFailure(res, t("stopFailed"));
      if (exportFailure) {
        // 停止失败：会话仍存活，恢复挂件交互以便用户重试
        widget.setSavingState(false);
        widget.showToast(t("exportFailed", exportFailure), 5_500, "error");
        monitor?.start();

        if (DevProfiler.isEnabled()) {
          try {
            const failureTrace =
              res?.session?.silentExportResult?.traceContext ?? traceContext;
            const failureDashboard = buildExportPipelineDashboard(
              failureTrace,
              getEpochTimestampMs(),
              {
                导出状态: "失败 (Failed)",
                失败原因: exportFailure,
                "会话 ID": sessionIdSnapshot ?? "-",
              }
            );
            DevProfiler.printExportDashboard(failureDashboard);
          } catch {
            // 忽略调试输出异常
          }
        }
        return;
      }

      const appSettings = await loadAppSettings().catch(
        () => DEFAULT_APP_SETTINGS
      );
      const shouldAutoCopy = appSettings.workflow.autoCopyPrompt !== false;

      const clipboardStart = performance.now();
      const prompt = res?.session?.silentPrompt;
      const ticketHtml = res?.session?.silentTicketHtml;
      const effectiveExportMode = res?.session?.silentExportMode ?? exportMode;
      let copiedPrompt = false;
      if (prompt && shouldAutoCopy) {
        try {
          if (effectiveExportMode === "ticket" && ticketHtml) {
            await copyRichTextToClipboard({
              html: ticketHtml,
              text: prompt,
            });
          } else {
            await copyTextToClipboard(prompt);
          }
          copiedPrompt = true;
        } catch {
          // 忽略
        }
      }
      const clipboardWriteDurationMs = performance.now() - clipboardStart;
      if (copiedPrompt) {
        await incrementPromptCopyCount().catch(() => undefined);
      }

      const toastStart = performance.now();
      const targetSessionId =
        res?.session?.id ??
        (res?.session as { sessionId?: string })?.sessionId ??
        sessionIdSnapshot;
      let openedStage1Preview = false;

      if (appSettings.workflow.stopAction === "preview" && targetSessionId) {
        try {
          const openRes = (await chrome.runtime.sendMessage(
            message("session/open-preview", {
              sessionId: targetSessionId,
              fromStopExport: true,
              exportMode: effectiveExportMode,
            })
          )) as { ok?: boolean } | undefined;
          openedStage1Preview = Boolean(openRes?.ok);
        } catch {
          openedStage1Preview = false;
        }
      }

      if (!openedStage1Preview) {
        try {
          const isTicket = effectiveExportMode === "ticket";
          const showStage2Hint =
            appSettings.workflow.stopAction === "silentExport"
              ? await consumeStage2OnboardingToast().catch(() => false)
              : false;
          const baseMsg = copiedPrompt
            ? isTicket
              ? t("exportSuccessTicketCopied")
              : t("exportSuccessCopied")
            : t("exportSuccessCanCopy");
          const successMsg = showStage2Hint
            ? `${baseMsg}\n${t("stage2SilentExportToastHint")}`
            : baseMsg;
          widget.showToast(
            successMsg,
            6000,
            "normal",
            targetSessionId
              ? {
                  label: `${t("openPreview")} ↗`,
                  onClick: () => {
                    void chrome.runtime.sendMessage(
                      message("session/open-preview", {
                        sessionId: targetSessionId,
                      })
                    );
                  },
                }
              : undefined
          );
        } catch {
          // 忽略 Toast 展示异常
        }
        const doneLabel =
          effectiveExportMode === "ticket"
            ? t("savingDoneTicket")
            : t("savingDoneAi");
        await widget
          .completeSavingVisual(doneLabel, 560)
          .catch(() => undefined);
      }
      const toastDurationMs = performance.now() - toastStart;

      // 导出完成并弹出 Toast 后，平滑卸载悬浮条并清理会话
      const teardownStart = performance.now();
      try {
        await widget.closeSmoothly();
      } catch {
        try {
          widget.unmount();
        } catch {
          // 忽略卸载异常
        }
      }
      deps.clearSession();
      const teardownDurationMs = performance.now() - teardownStart;

      const stage6Metrics: Stage6Metrics = {
        clipboardWriteDurationMs,
        toastDurationMs,
        teardownDurationMs,
        toastAndTeardownDurationMs: toastDurationMs + teardownDurationMs,
        totalDurationMs:
          clipboardWriteDurationMs + toastDurationMs + teardownDurationMs,
      };

      const returnedTrace =
        res?.session?.silentExportResult?.traceContext ?? traceContext;
      returnedTrace.stage6 = stage6Metrics;

      // 输出全流程结构化大盘（时间账本闭环 + 算法/IO看板 + 瀑布流）
      try {
        const dashboard = buildExportPipelineDashboard(
          returnedTrace,
          getEpochTimestampMs(),
          {
            导出文件: res?.session?.silentExportResult?.filename ?? "-",
            "会话 ID": sessionIdSnapshot ?? "-",
          }
        );
        DevProfiler.printExportDashboard(dashboard);

        const resolvedSessionId =
          res?.session?.id ??
          (res?.session as { sessionId?: string })?.sessionId ??
          sessionIdSnapshot;
        if (resolvedSessionId) {
          void recordTaskProfile({
            id: resolvedSessionId,
            taskType: "recording",
            status: "success",
            durationMs: res?.session?.timeline?.durationMs ?? 0,
            pipelineWallClockMs: dashboard.totalWallClockMs,
            breakdown: {
              stage1_ipcDispatchMs: returnedTrace.stage1?.totalDurationMs,
              stage2_cdpDrainMs: returnedTrace.stage2?.totalDurationMs,
              stage3_assemblyMs: returnedTrace.stage3?.totalDurationMs,
              stage3_idbReadMs: returnedTrace.stage3?.idbReadDurationMs,
              stage3_sourceMapMs: returnedTrace.stage3?.sourceMapDurationMs,
              stage4_zipPackMs: returnedTrace.stage4?.totalDurationMs,
              stage5_browserDownloadMs: returnedTrace.stage5?.totalDurationMs,
              stage6_feedbackMs: stage6Metrics.totalDurationMs,
              unaccountedOverheadMs: dashboard.ledger?.unaccountedOverheadMs,
            },
            exportTrace: returnedTrace,
            exportDashboard: dashboard,
          }).catch(() => undefined);
        }

        const serverMetrics =
          res?.session?.silentExportResult?.e2eMetrics ?? [];
        if (serverMetrics.length > 0) {
          const allE2EMetrics = [
            {
              step: "1. 触发与 IPC 分发",
              durationMs: returnedTrace.stage1?.totalDurationMs ?? 0,
              note:
                returnedTrace.stage1?.clickResponseDurationMs !== undefined
                  ? `点击响应 ${returnedTrace.stage1.clickResponseDurationMs.toFixed(2)} ms, UI 冻结 ${(returnedTrace.stage1.uiFreezeDurationMs ?? 0).toFixed(2)} ms, IPC ${(returnedTrace.stage1.ipcDispatchDurationMs ?? 0).toFixed(2)} ms`
                  : `UI 冻结 ${(returnedTrace.stage1?.uiFreezeDurationMs ?? 0).toFixed(2)} ms, IPC ${(returnedTrace.stage1?.ipcDispatchDurationMs ?? 0).toFixed(2)} ms`,
            },
            ...serverMetrics,
            {
              step: "6. 终端反馈（剪贴板与挂件卸载）",
              durationMs: stage6Metrics.totalDurationMs,
              size: prompt ? `${prompt.length} 字符` : "-",
              note: "AI Prompt 注入剪贴板、呈现 Toast 并平滑卸载挂件",
            },
          ];
          const totalE2EMs = dashboard.totalWallClockMs;
          DevProfiler.printSummaryTable(
            "端到端（E2E）导出耗时全链路大盘",
            allE2EMetrics,
            {
              端到端总感知耗时: `${totalE2EMs.toFixed(2)} ms`,
              导出文件: res?.session?.silentExportResult?.filename ?? "-",
            }
          );
        }

        const perfReport = res?.session?.silentExportResult?.perfReport;
        if (perfReport) {
          DevProfiler.printReport(perfReport);
        }
      } catch (profError) {
        // eslint-disable-next-line no-console
        console.error("性能监控看板构建失败:", profError);
      }
    } catch (error) {
      // 通道异常：会话大概率仍存活，恢复挂件交互以便用户重试
      widget.setSavingState(false);
      widget.showToast(t("exportFailed", String(error)), 5_500, "error");
      monitor?.start();
    }
  };
}
