import { createCoverageConfig } from "../vitest.base.mts";

export default createCoverageConfig({
  name: "responses-ws-payload-limits",
  environment: "node",
  testFiles: ["tests/unit/server-ws-payload-*.test.ts"],
  sourceFiles: ["server-lib/responses-ws-payload.js", "server-lib/responses-ws-error-message.js"],
  thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
});
