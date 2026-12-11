// ESLint for every plugin in this repository; rules in harness/check/eslint-config.mjs.
import { pluginConfigs } from "./harness/check/eslint-config.mjs";

export default pluginConfigs(["core-plugins/*", "optional-plugins/*", "conformance/reference/*", "harness/fixtures/*", "conformance/fixtures/*"]);
