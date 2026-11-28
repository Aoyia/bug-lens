<template>
  <div
    class="workbench-shell"
    data-scene="form"
    data-testid="approval-form-workbench"
  >
    <header class="workbench-header">
      <h1 class="workbench-title">BPM 审批表单工作台 (Form Scene)</h1>
      <div class="workbench-meta">
        <img
          id="workbench-inline-badge"
          data-testid="inline-badge"
          class="inline-badge-img"
          :src="inlineBadgeDataUrl"
          alt="Approval Workflow Badge"
        />
        <span data-testid="form-meta-summary">
          表单字段: {{ elementCount }} | 目标字段: {{ targetFieldSummary }} |
          分类字典: {{ dictCount }}
        </span>
      </div>
    </header>

    <section class="workbench-section">
      <div class="form-grid">
        <div class="form-field">
          <label for="approval-order-no">审批单号</label>
          <input
            id="approval-order-no"
            v-model="orderNo"
            data-testid="approval-order-no"
            type="text"
            placeholder="请输入审批单号"
          />
        </div>
        <div class="form-field">
          <label for="approval-comment">审批意见</label>
          <input
            id="approval-comment"
            v-model="comment"
            data-testid="approval-comment"
            type="text"
            placeholder="请输入审批意见"
          />
        </div>
      </div>

      <label class="checkbox-row" for="checkbox-standby-a">
        <input
          id="checkbox-standby-a"
          v-model="standbyEnabled"
          data-testid="checkbox-standby-a"
          type="checkbox"
        />
        <span>Form A Standby</span>
      </label>

      <div
        id="ssd_a_container"
        data-testid="ssd-a-container"
        class="standby-container"
      >
        <div class="standby-header">
          <strong>备用窗口选择区域 (#ssd_a_container)</strong>
        </div>

        <div
          v-if="standbyOptionsVisible"
          id="ssd_a_options"
          data-testid="ssd-a-options"
          class="standby-options-list"
        >
          <div
            v-for="opt in standbyWindows"
            :key="opt.id"
            class="standby-option-item"
          >
            {{ opt.label }} ({{ opt.windowCode }})
          </div>
        </div>

        <div
          v-if="submitError"
          id="submit-error-banner"
          data-testid="submit-error-banner"
          class="error-banner"
          role="alert"
        >
          {{ submitError }}
        </div>
      </div>

      <div
        v-if="precheckStatus"
        id="precheck-status"
        data-testid="precheck-status"
        class="status-banner"
        role="status"
      >
        {{ precheckStatus }}
      </div>

      <div class="toolbar-actions">
        <button
          id="btn-emit-noise"
          data-testid="btn-emit-noise"
          type="button"
          @click="emitNoiseLogs"
        >
          触发噪音日志
        </button>
        <button
          id="btn-precheck"
          data-testid="btn-precheck"
          type="button"
          @click="runPrecheck"
        >
          预检流转
        </button>
        <button
          id="btn-submit-approval"
          data-testid="btn-submit-approval"
          class="btn-primary"
          type="button"
          @click="submitApproval"
        >
          提交审批
        </button>
      </div>
    </section>
  </div>
</template>

<script>
import { defineComponent, onMounted, ref } from "vue";

const INLINE_BADGE_PNG =
  "data:image/png;base64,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";

function resolveStandbyOptionsFromServer(payload) {
  const standbyConfig = payload?.standbyConfig;
  return standbyConfig.standbyOptions.length;
}

export default defineComponent({
  name: "ApprovalFormWorkbench",
  setup() {
    const orderNo = ref("BPM-2026-0091");
    const comment = ref("请校验备用窗口配置后流转");
    const standbyEnabled = ref(true);
    const standbyOptionsVisible = ref(true);
    const submitError = ref("");
    const precheckStatus = ref("");
    const elementCount = ref(0);
    const targetFieldSummary = ref("pending");
    const dictCount = ref(0);
    const standbyWindows = ref([
      { id: "win-east-1", label: "华东一区主备切换窗口", windowCode: "W-E1" },
      { id: "win-north-2", label: "华北二区容灾备用窗口", windowCode: "W-N2" },
    ]);

    onMounted(async () => {
      try {
        window.localStorage.setItem(
          "triage_workbench_user",
          JSON.stringify({ role: "approver", scene: "form" })
        );
      } catch {
        // ignore storage errors
      }

      const definitionPromise = fetch("/api/triage/form/definition")
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          const elements =
            data?.data?.definition?.form?.elements || data?.elements;
          if (Array.isArray(elements)) {
            elementCount.value = elements.length;
            const ssdField = elements.find((item) => item.id === "ssd_a");
            targetFieldSummary.value =
              ssdField?.opt_ass?.target || "standby_window";
          }
        })
        .catch(() => {
          // keep fallback state when running without mock API
        });

      const dictPromise = Promise.all([
        fetch("/api/triage/dict/categories").then((res) =>
          res.ok ? res.json() : null
        ),
        fetch("/api/triage/dict/categories").then((res) =>
          res.ok ? res.json() : null
        ),
      ])
        .then(([first]) => {
          const list = Array.isArray(first)
            ? first
            : first?.items || first?.data?.items || first?.data;
          if (Array.isArray(list)) {
            dictCount.value = list.length;
          }
        })
        .catch(() => {
          // ignore
        });

      await Promise.all([definitionPromise, dictPromise]);
    });

    function emitNoiseLogs() {
      for (let i = 0; i < 35; i += 1) {
        console.warn('[Vue warn]: Invalid prop "optAss" in BpmSelectFromField');
      }
    }

    async function runPrecheck() {
      try {
        const res = await fetch("/api/triage/approval/precheck", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            fieldKey: "ssd_a",
            action: "precheck",
            orderNo: orderNo.value,
          }),
        });
        const data = await res.json();
        precheckStatus.value = `预检返回: code=${data.code}, result=${data.result}, msg=${data.msg}`;
      } catch (err) {
        precheckStatus.value = `预检异常: ${err?.message || String(err)}`;
      }
    }

    async function submitApproval() {
      submitError.value = "";
      try {
        const res = await fetch("/api/triage/approval/submit", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            orderNo: orderNo.value,
            comment: comment.value,
            fieldKey: "ssd_a",
            standbyEnabled: Boolean(standbyEnabled.value),
            authToken: "Bearer mock-secret-token-9981",
          }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          setTimeout(() => {
            resolveStandbyOptionsFromServer(payload);
          }, 0);
          setTimeout(() => {
            standbyOptionsVisible.value = false;
            submitError.value = `提交失败 (${res.status}): ${payload?.error || payload?.msg || "STANDBY_CONFIG_MISSING"}`;
          }, 350);
        }
      } catch (err) {
        setTimeout(() => {
          resolveStandbyOptionsFromServer(undefined);
        }, 0);
        setTimeout(() => {
          standbyOptionsVisible.value = false;
          submitError.value = `提交失败: ${err?.message || "STANDBY_CONFIG_MISSING"}`;
        }, 350);
      }
    }

    return {
      inlineBadgeDataUrl: INLINE_BADGE_PNG,
      orderNo,
      comment,
      standbyEnabled,
      standbyOptionsVisible,
      submitError,
      precheckStatus,
      elementCount,
      targetFieldSummary,
      dictCount,
      standbyWindows,
      emitNoiseLogs,
      runPrecheck,
      submitApproval,
    };
  },
});
</script>
