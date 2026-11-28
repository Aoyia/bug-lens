import { createApp } from "vue";
import ApprovalFormWorkbench from "./components/ApprovalFormWorkbench.vue";
import PlanTableBoard from "./components/PlanTableBoard.vue";
import AuthPortalPanel from "./components/AuthPortalPanel.vue";

const params = new URLSearchParams(window.location.search);
const scene = params.get("scene") || "form";

let RootComponent = ApprovalFormWorkbench;
if (scene === "layout") {
  RootComponent = PlanTableBoard;
} else if (scene === "auth") {
  RootComponent = AuthPortalPanel;
}

createApp(RootComponent).mount("#app");
