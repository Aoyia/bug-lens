import { render } from "preact";
import { OptionsApp } from "../../options/OptionsApp";
import { applyCachedTheme } from "../../shared/theme";

applyCachedTheme();

const container = document.getElementById("app");
if (container) {
  render(<OptionsApp />, container);
}
