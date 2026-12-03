import { render } from "preact";
import { PopupApp } from "../../popup/PopupApp";
import { applyCachedTheme } from "../../shared/theme";

applyCachedTheme();

const container = document.getElementById("app");
if (container) {
  render(<PopupApp />, container);
}
