<template>
  <div
    id="plan-board"
    class="workbench-shell plan-board"
    data-scene="layout"
    data-testid="plan-table-board"
  >
    <header class="workbench-header">
      <h1 class="workbench-title">发布排期看板 (Layout Scene)</h1>
      <button
        id="btn-toggle-portal"
        data-testid="btn-toggle-portal"
        type="button"
        @click="togglePortal"
      >
        {{ portalOpen ? "收起 Portal 浮层" : "展开 Portal 浮层" }}
      </button>
    </header>

    <section class="workbench-section">
      <div class="plan-table" data-testid="plan-table">
        <div class="plan-table-row">
          <div class="plan-table-cell">计划编号</div>
          <div
            id="plan-cell-compact"
            class="plan-table-cell is-compact"
            data-testid="plan-table-cell-compact"
          >
            跨区域高并发集群季度发布排期审批与主备节点自动切换策略配置明细表（华东一区核心生产环境全量灰度窗口）
          </div>
          <div class="plan-table-cell">状态：待核验</div>
        </div>
      </div>

      <div
        id="plan-action-bar"
        class="plan-action-bar"
        data-testid="plan-action-bar"
      >
        <button
          id="plan-btn-export"
          class="plan-action-btn"
          data-testid="plan-btn-export"
          type="button"
        >
          导出完整季度排期报表
        </button>
        <button
          id="plan-btn-validate"
          class="plan-action-btn"
          data-testid="plan-btn-validate"
          type="button"
        >
          批量校验并发发布计划
        </button>
        <button
          id="plan-btn-sync"
          class="plan-action-btn"
          data-testid="plan-btn-sync"
          type="button"
        >
          同步跨区生产资源配额
        </button>
      </div>

      <div
        id="plan-metrics-grid"
        class="plan-metrics-grid"
        data-testid="plan-metrics-grid"
      >
        <div
          id="plan-metric-card-1"
          class="plan-metric-card"
          data-testid="plan-metric-card-1"
        >
          CLUSTER-PROD-EAST-01-STANDBY-QUOTA-9988776655
        </div>
        <div
          id="plan-metric-card-2"
          class="plan-metric-card"
          data-testid="plan-metric-card-2"
        >
          CLUSTER-PROD-NORTH-02-BACKUP-NODE-4433221100
        </div>
        <div
          id="plan-metric-card-3"
          class="plan-metric-card"
          data-testid="plan-metric-card-3"
        >
          CLUSTER-PROD-SOUTH-03-FAILOVER-7766554433
        </div>
      </div>
    </section>

    <Teleport to="body">
      <div
        v-if="portalOpen"
        id="portal-dropdown-menu"
        class="portal-dropdown-menu"
        data-testid="portal-dropdown-menu"
        role="listbox"
      >
        <div class="portal-option" data-testid="portal-option-1">
          选项 A：跨区域高并发集群排期与自动降级策略（华东一区 / 华北二区 /
          华南三区全链路联调窗口配置）
        </div>
        <div class="portal-option" data-testid="portal-option-2">
          选项 B：主备节点容灾切换窗口与流量灰度配置（STANDBY_WINDOW_PRIMARY ->
          SECONDARY）
        </div>
        <div class="portal-option" data-testid="portal-option-3">
          选项 C：核心审批链路超长扩展字段兼容模式（overflow-x
          超出视口边界验证）
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script>
import { defineComponent, ref } from "vue";

export default defineComponent({
  name: "PlanTableBoard",
  setup() {
    const initialOpen =
      new URLSearchParams(window.location.search).get("portal") === "open";
    const portalOpen = ref(initialOpen);

    function togglePortal() {
      portalOpen.value = !portalOpen.value;
    }

    return {
      portalOpen,
      togglePortal,
    };
  },
});
</script>
