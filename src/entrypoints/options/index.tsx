import { render } from "preact";
import { OptionsApp } from "../../options/OptionsApp";

const container = document.getElementById("app");
if (container) {
  render(<OptionsApp />, container);
}
