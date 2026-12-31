import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** 配布するものと同じ手順で `dist` を作ってから、e2eの試験を始める。 */
export default function build(): void {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  execFileSync(process.execPath, ["scripts/clean.mjs", "dist"], { cwd: root, stdio: "inherit" });
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], {
    cwd: root,
    stdio: "inherit",
  });
}
