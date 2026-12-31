import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

// ファイルごとに模擬サーバー、パイプ名、データフォルダーを分けるので、並べて動かせる。
// 並べる数の違う種類は、同じ順番（groupOrder）に入れられないので、数字の小さいものから順に動かす。

/** 同時に動かすEdgeの数。CPUの数に対して多いと、起動が遅くなり、時間を決めた試験が失敗する。 */
const BROWSERS = Math.min(3, Math.ceil(availableParallelism() / 4));

export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 20_000,
    projects: [
      { extends: true, test: { name: "unit", include: ["test/unit/**/*.test.ts"] } },
      { extends: true, test: { name: "integration", include: ["test/integration/**/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "browser",
          include: ["test/browser/**/*.test.ts"],
          maxWorkers: BROWSERS,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.test.ts"],
          maxWorkers: 4,
          sequence: { groupOrder: 2 },
          globalSetup: ["test/support/build.ts"],
        },
      },
    ],
  },
});
