import type {
  ExpectedStatement,
  FrameworkStateTrigger,
} from "../../../shared/protocol";
import type { RecordingWidget } from "./recording-widget";
import { SelectionOverlay } from "./selection-overlay";
import { IssueEditor } from "./issue-editor";
import { ExpectedCaptureCard } from "./expected-capture-card";

export type IssueFlowSessionRef = {
  sessionId: string;
  nonce: string;
  startedAtEpochMs?: number;
  privacyMode: "safe" | "strict" | "raw";
  captureFrameworkState?: boolean;
  frameId?: number;
};

export interface IssueFlowCoordinator {
  beginIssueSelection(anchor?: { x: number; y: number }): void;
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
}): IssueFlowCoordinator {
  const { widget } = deps;
  /** 速记卡确认的期望，随 issue-scene/capture 透传，编辑器打开后清空。 */
  let pendingExpected: ExpectedStatement | undefined;

  let editor: IssueEditor | undefined;
  let overlay: SelectionOverlay | undefined;
  let expectedCard: ExpectedCaptureCard | undefined;

  function beginIssueSelection(anchor?: { x: number; y: number }): void {
    if (!deps.isTopFrame) return;
    if (widget.isSaving || widget.isClosing) return;
    if (overlay?.isActive || editor?.isOpen || expectedCard?.isOpen) return;
    widget.setSuppressedForSubflow(true);
    try {
      expectedCard?.open(anchor);
    } catch (error) {
      widget.setSuppressedForSubflow(false);
      throw error;
    }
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
      widget.setSuppressedForSubflow(false);
      throw error;
    }
  }

  function removeIssueUi(): void {
    if (deps.isTopFrame) {
      try {
        overlay?.close();
        editor?.close(false);
        expectedCard?.close();
      } finally {
        widget.setIssueSelecting(false);
        widget.setSuppressedForSubflow(false);
      }
    }
  }

  // 问题编辑器：编辑已捕获的场景快照，与选区流程分离
  editor = new IssueEditor({
    getSession: deps.getSession,
    onClose(restoreWidget) {
      try {
        widget.setIssueSelecting(false);
      } finally {
        widget.setSuppressedForSubflow(false);
        if (restoreWidget && deps.getSession()) widget.mount();
      }
    },
    onReselect() {
      beginIssueSelection();
    },
    onStopAfterCommit() {
      try {
        widget.setIssueSelecting(false);
      } finally {
        widget.setSuppressedForSubflow(false);
        widget.unmount();
      }
    },
    get isMac() {
      return deps.getIsMac();
    },
  });

  // 元素选择遮罩：在页面上框选问题区域，确认后进入编辑器
  overlay = new SelectionOverlay({
    getSession: deps.getSession,
    getPendingExpected: () => pendingExpected,
    onCaptureComplete(scene, dataUrl) {
      pendingExpected = undefined;
      widget.setSuppressedForSubflow(true);
      widget.unmount();
      try {
        editor?.open(scene, dataUrl);
      } catch (error) {
        widget.setSuppressedForSubflow(false);
        throw error;
      }
    },
    onCancel() {
      try {
        widget.setIssueSelecting(false);
      } finally {
        widget.setSuppressedForSubflow(false);
      }
    },
    onError: (message) => {
      widget.setSuppressedForSubflow(false);
      widget.showToast(message, 5_500, "error");
    },
    getEditorElement: () => editor?.element,
    get shortcutKeyText() {
      return widget.shortcutKeyText;
    },
  });

  // 期望速记卡：选区前置步骤，先记录"预期应该发生什么"
  expectedCard = new ExpectedCaptureCard({
    onSubmit(expected) {
      pendingExpected = expected;
      proceedToIssueSelection();
    },
    onSkip() {
      pendingExpected = undefined;
      proceedToIssueSelection();
    },
    onCancel() {
      try {
        widget.setIssueSelecting(false);
      } finally {
        widget.setSuppressedForSubflow(false);
      }
    },
  });

  return {
    beginIssueSelection,
    proceedToIssueSelection,
    removeIssueUi,
    isIssueActive: () => (overlay?.isActive || editor?.isOpen) ?? false,
    isAnyUiOpen: () =>
      (overlay?.isActive || editor?.isOpen || expectedCard?.isOpen) ?? false,
  };
}
