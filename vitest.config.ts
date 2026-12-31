import { defineConfig } from "vitest/config";

// ファイルごとに模擬サーバー、パイプ名、データフォルダーを分けるので、すべて並べて動かせる。
export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000,
    projects: [
      { extends: true, test: { name: "unit", include: ["test/unit/**/*.test.ts"] } },
      { extends: true, test: { name: "integration", include: ["test/integration/**/*.test.ts"] } },
      { extends: true, test: { name: "browser", include: ["test/browser/**/*.test.ts"], maxWorkers: 3 } },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.test.ts"],
          maxWorkers: 4,
          globalSetup: ["test/support/build.ts"],
        },
      },
    ],
  },
});
