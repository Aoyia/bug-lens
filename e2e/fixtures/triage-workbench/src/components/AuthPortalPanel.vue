<template>
  <div
    class="workbench-shell"
    data-scene="auth"
    data-testid="auth-portal-panel"
  >
    <header class="workbench-header">
      <h1 class="workbench-title">附件预览鉴权门户 (Auth Scene)</h1>
    </header>

    <section class="workbench-section">
      <div class="toolbar-actions">
        <button
          id="btn-load-attachment"
          data-testid="btn-load-attachment"
          class="btn-primary"
          type="button"
          @click="loadAttachmentPreview"
        >
          加载附件预览
        </button>
      </div>

      <div
        v-if="authError"
        id="auth-error-panel"
        data-testid="auth-error-panel"
        class="error-banner"
        role="alert"
      >
        {{ authError }}
      </div>
    </section>
  </div>
</template>

<script>
import { defineComponent, ref } from "vue";

export default defineComponent({
  name: "AuthPortalPanel",
  setup() {
    const authError = ref("");

    async function loadAttachmentPreview() {
      authError.value = "";
      try {
        const res = await fetch("/api/triage/auth/profile", {
          method: "GET",
          headers: {
            Authorization: "Bearer expired-token-001",
          },
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          const reason = payload?.msg || payload?.code || "TOKEN_EXPIRED";
          console.error(
            `[AuthPortal] Attachment preview failed: HTTP ${res.status} ${reason}`
          );
          authError.value = `鉴权失败: HTTP ${res.status} ${reason}`;
        }
      } catch (err) {
        console.error(
          "[AuthPortal] Attachment preview failed: HTTP 401 TOKEN_EXPIRED"
        );
        authError.value = `鉴权失败: ${err?.message || "TOKEN_EXPIRED"}`;
      }
    }

    return {
      authError,
      loadAttachmentPreview,
    };
  },
});
</script>
