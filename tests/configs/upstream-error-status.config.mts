import { createCoverageConfig } from "../vitest.base.mts";

export default createCoverageConfig({
  name: "upstream-error-status",
  environment: "node",
  testFiles: [
    "src/lib/utils/upstream-error-detection.test.ts",
    "tests/unit/lib/upstream-error-detection-status.test.ts",
    "tests/unit/lib/upstream-error-status-sse.test.ts",
  ],
  sourceFiles: ["src/lib/utils/upstream-error-detection.ts"],
  thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
});
