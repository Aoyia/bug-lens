import type {
  ExpectedStatement,
  FrameworkStateTrigger,
  TargetDomSnapshot,
} from "../../../shared/protocol";
import { defaultAnnotation } from "../../../domain/issue-scene";
import { message } from "../../../shared/protocol";
import type { RecordingWidget } from "./recording-widget";
import { SelectionOverlay } from "./selection-overlay";
import { IssueEditor, type IssueSceneInit } from "./issue-editor";
import { ExpectedCaptureCard } from "./expected-capture-card";
import type { ViewportRect } from "./region-target-resolver";

export type IssueFlowSessionRef = {
  sessionId: string;
  nonce: string;
  startedAtEpochMs?: number;
  privacyMode: "safe" | "strict" | "raw";
  captureFrameworkState?: boolean;
  frameId?: number;
};

export type CircleIssuePromotionInput = {
  sourceInteractionId?: string;
  observedAtEpochMs: number;
  target: TargetDomSnapshot;
  highlightRect: ViewportRect;
};

type IssueFlowUiPorts = {
  editor: Pick<IssueEditor, "open" | "close" | "isOpen" | "element">;
  overlay: Pick<SelectionOverlay, "open" | "close" | "isActive">;
  expectedCard: Pick<ExpectedCaptureCard, "open" | "close" | "isOpen">;
};

type IssueFlowUiHooks = {
  getPendingSourceInteractionId(): string | undefined;
  onEditorClose(restoreWidget: boolean): void;
  onReselect(): void;
  onStopAfterCommit(): void;
  onOverlayCaptureComplete(scene: IssueSceneInit, dataUrl?: string): void;
  onOverlayCancel(): void;
  onOverlayError(message: string): void;
  onExpectedSubmit(expected: ExpectedStatement): void;
  onExpectedSkip(): void;
  onExpectedCancel(): void;
};

export interface IssueFlowCoordinator {
  beginIssueSelection(anchor?: { x: number; y: number }): void;
  beginIssueFromCircleGesture(input: CircleIssuePromotionInput): void;
  proceedToIssueSelection(): void;
  removeIssueUi(): void;
  isIssueActive(): boolean;
  isAnyUiOpen(): boolean;
}

export function createIssueFlowCoordinator(deps: {
  widget: RecordingWidget;
  getSession: () => IssueFlowSessionRef | undefined;
  getIsMac: () => boolean;
  isTopFrame: boolean;
  captureFrameworkTick: (trigger: FrameworkStateTrigger) => void;
  onStopAfterCommit?: () => void;
  createUi?: (hooks: IssueFlowUiHooks) => IssueFlowUiPorts;
}): IssueFlowCoordinator {
  const { widget } = deps;
  /** 速记卡确认的期望，随 issue-scene/capture 透传，编辑器打开后清空。 */
  let pendingExpected: ExpectedStatement | undefined;
  let activeSourceInteractionId: string | undefined;
  let reselectCarryoverId: string | undefined;

  let editor: IssueFlowUiPorts["editor"] | undefined;
  let overlay: IssueFlowUiPorts["overlay"] | undefined;
  let expectedCard: IssueFlowUiPorts["expectedCard"] | undefined;

  function waitForCleanFrame(): Promise<void> {
    if (typeof requestAnimationFrame !== "function") {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }

  function computeBoxRatio(rect: ViewportRect, vw: number, vh: number) {
    const width = Math.max(1, vw);
    const height = Math.max(1, vh);
    return {
      xRatio: Math.min(1, Math.max(0, rect.left / width)),
      yRatio: Math.min(1, Math.max(0, rect.top / height)),
      widthRatio: Math.min(1, Math.max(0, rect.width / width)),
      heightRatio: Math.min(1, Math.max(0, rect.height / height)),
    };
  }

  function openIssueSelectionInternal(
    anchor?: { x: number; y: number },
    preserveSource = false
  ): void {
    if (!preserveSource) {
      activeSourceInteractionId = undefined;
      reselectCarryoverId = undefined;
    }
    if (!deps.isTopFrame) return;
    if (widget.isSaving || widget.isClosing) return;
    if (overlay?.isActive || editor?.isOpen || expectedCard?.isOpen) return;
    widget.setSuppressedForSubflow(true);
    try {
      expectedCard?.open(anchor);
    } catch (error) {
      activeSourceInteractionId = undefined;
      reselectCarryoverId = undefined;
      widget.setSuppressedForSubflow(false);
      throw error;
    }
  }

  function beginIssueSelection(anchor?: { x: number; y: number }): void {
    openIssueSelectionInternal(anchor, false);
  }

  // 速记卡确认/跳过后进入元素选择，并采集当前框架状态作为问题上下文
  function proceedToIssueSelection(): void {
    if (!deps.isTopFrame) return;
    if (widget.isSaving || widget.isClosing) return;
    if (overlay?.isActive || editor?.isOpen) return;
    widget.setSuppressedForSubflow(true);
    widget.setIssueSelecting(true);
    try {
      overlay?.open();
      deps.captureFrameworkTick("issue-scene");
    } catch (error) {
      activeSourceInteractionId = undefined;
      reselectCarryoverId = undefined;
      widget.setSuppressedForSubflow(false);
      throw error;
    }
  }

  function onCancel() {
    activeSourceInteractionId = undefined;
    reselectCarryoverId = undefined;
    try {
      widget.setIssueSelecting(false);
    } finally {
      widget.setSuppressedForSubflow(false);
      widget.setHiddenForCapture?.(false);
    }
  }

  function beginIssueFromCircleGesture(input: CircleIssuePromotionInput): void {
    if (!deps.isTopFrame) return;
    if (widget.isSaving || widget.isClosing) return;
    if (overlay?.isActive || editor?.isOpen || expectedCard?.isOpen) return;
    const session = deps.getSession();
    if (!session) return;
    activeSourceInteractionId = input.sourceInteractionId;
    reselectCarryoverId = undefined;

    try {
      widget.setSuppressedForSubflow(true);
      widget.setIssueSelecting(true);
      pendingExpected = undefined;
      deps.captureFrameworkTick("issue-scene");
      widget.setHiddenForCapture?.(true);
    } catch (error) {
      activeSourceInteractionId = undefined;
      reselectCarryoverId = undefined;
      widget.setIssueSelecting(false);
      widget.setSuppressedForSubflow(false);
      widget.setHiddenForCapture?.(false);
      widget.showToast(String(error), 5_500, "error");
      return;
    }

    const viewport = {
      width: window.innerWidth,
      height: window.innerHeight,
    };
    const targetBox = computeBoxRatio(
      input.highlightRect,
      viewport.width,
      viewport.height
    );
    const annotation = {
      ...defaultAnnotation(
        {
          clientX:
            (targetBox.xRatio + targetBox.widthRatio / 2) * viewport.width,
          clientY:
            (targetBox.yRatio + targetBox.heightRatio / 2) * viewport.height,
        },
        viewport,
        {
          x: input.highlightRect.left,
          y: input.highlightRect.top,
          width: input.highlightRect.width,
          height: input.highlightRect.height,
        }
      ),
      targetBox,
      targetBoxes: [targetBox],
    };

    void waitForCleanFrame()
      .then(() =>
        chrome.runtime.sendMessage(
          message(
            "issue-scene/capture",
            {
              captureId: crypto.randomUUID(),
              nonce: session.nonce,
              observedAtEpochMs: input.observedAtEpochMs,
              selectionStartedAtEpochMs: input.observedAtEpochMs,
              expectedAtMarkTime: undefined,
              ...(input.sourceInteractionId
                ? { sourceInteractionId: input.sourceInteractionId }
                : {}),
              page: {
                url: location.href,
                title: document.title,
                frameId: 0,
                viewport,
                scrollX: window.scrollX,
                scrollY: window.scrollY,
                devicePixelRatio: window.devicePixelRatio || 1,
              },
              target: input.target,
              targets: [input.target],
              annotation,
            },
            session.sessionId
          )
        )
      )
      .then((res) => {
        if (!res?.ok || !res.scene) {
          throw new Error(res?.error || "ISSUE_SCENE_CAPTURE_FAILED");
        }
        widget.unmount();
        editor?.open(res.scene, res.dataUrl);
      })
      .catch((error) => {
        activeSourceInteractionId = undefined;
        reselectCarryoverId = undefined;
        widget.setIssueSelecting(false);
        widget.setSuppressedForSubflow(false);
        widget.setHiddenForCapture?.(false);
        widget.showToast(String(error), 5_500, "error");
      });
  }

  function removeIssueUi(): void {
    activeSourceInteractionId = undefined;
    reselectCarryoverId = undefined;
    if (deps.isTopFrame) {
      try {
        overlay?.close();
        editor?.close(false);
        expectedCard?.close();
      } finally {
        widget.setIssueSelecting(false);
        widget.setSuppressedForSubflow(false);
        widget.setHiddenForCapture?.(false);
      }
    }
  }

  const createUi =
    deps.createUi ??
    ((hooks: IssueFlowUiHooks): IssueFlowUiPorts => ({
      // 问题编辑器：编辑已捕获的场景快照，与选区流程分离
      editor: new IssueEditor({
        getSession: deps.getSession,
        onClose: hooks.onEditorClose,
        onReselect: hooks.onReselect,
        onStopAfterCommit: hooks.onStopAfterCommit,
        get isMac() {
          return deps.getIsMac();
        },
      }),
      // 元素选择遮罩：在页面上框选问题区域，确认后进入编辑器
      overlay: new SelectionOverlay({
        getSession: deps.getSession,
        getPendingExpected: () => pendingExpected,
        getPendingSourceInteractionId: () => activeSourceInteractionId,
        onCaptureComplete: hooks.onOverlayCaptureComplete,
        onCancel: hooks.onOverlayCancel,
        onBeforeCapture: () => widget.setHiddenForCapture?.(true),
        onError: (message) => {
          hooks.onOverlayError(message);
        },
        getEditorElement: () => editor?.element,
        get shortcutKeyText() {
          return widget.shortcutKeyText;
        },
      }),
      // 期望速记卡：选区前置步骤，先记录"预期应该发生什么"
      expectedCard: new ExpectedCaptureCard({
        onSubmit: hooks.onExpectedSubmit,
        onSkip: hooks.onExpectedSkip,
        onCancel: hooks.onExpectedCancel,
      }),
    }));

  const ui = createUi({
    getPendingSourceInteractionId: () => activeSourceInteractionId,
    onEditorClose(restoreWidget) {
      const closedId = activeSourceInteractionId;
      activeSourceInteractionId = undefined;
      reselectCarryoverId = closedId;
      queueMicrotask(() => {
        if (reselectCarryoverId === closedId) reselectCarryoverId = undefined;
      });
      try {
        widget.setIssueSelecting(false);
      } finally {
        widget.setSuppressedForSubflow(false);
        widget.setHiddenForCapture?.(false);
        if (restoreWidget && deps.getSession()) widget.mount();
      }
    },
    onReselect() {
      const carried = reselectCarryoverId;
      reselectCarryoverId = undefined;
      activeSourceInteractionId = carried;
      openIssueSelectionInternal(undefined, true);
    },
    onStopAfterCommit() {
      activeSourceInteractionId = undefined;
      reselectCarryoverId = undefined;
      try {
        widget.setIssueSelecting(false);
      } finally {
        widget.setSuppressedForSubflow(false);
        widget.setHiddenForCapture?.(false);
        if (deps.onStopAfterCommit) {
          if (deps.getSession()) widget.mount();
          deps.onStopAfterCommit();
        } else {
          widget.unmount();
        }
      }
    },
    onOverlayCaptureComplete(scene, dataUrl) {
      pendingExpected = undefined;
      widget.setSuppressedForSubflow(true);
      widget.unmount();
      try {
        editor?.open(scene, dataUrl);
      } catch (error) {
        activeSourceInteractionId = undefined;
        reselectCarryoverId = undefined;
        widget.setSuppressedForSubflow(false);
        widget.setHiddenForCapture?.(false);
        throw error;
      }
    },
    onOverlayCancel: onCancel,
    onOverlayError(message) {
      activeSourceInteractionId = undefined;
      reselectCarryoverId = undefined;
      widget.setSuppressedForSubflow(false);
      widget.setHiddenForCapture?.(false);
      widget.showToast(message, 5_500, "error");
    },
    onExpectedSubmit(expected) {
      pendingExpected = expected;
      proceedToIssueSelection();
    },
    onExpectedSkip() {
      pendingExpected = undefined;
      proceedToIssueSelection();
    },
    onExpectedCancel: onCancel,
  });
  editor = ui.editor;
  overlay = ui.overlay;
  expectedCard = ui.expectedCard;

  return {
    beginIssueSelection,
    beginIssueFromCircleGesture,
    proceedToIssueSelection,
    removeIssueUi,
    isIssueActive: () => (overlay?.isActive || editor?.isOpen) ?? false,
    isAnyUiOpen: () =>
      (overlay?.isActive || editor?.isOpen || expectedCard?.isOpen) ?? false,
  };
}
