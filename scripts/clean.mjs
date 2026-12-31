// 引数で渡された、このリポジトリの中のフォルダーだけを消す。
import { rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
for (const name of process.argv.slice(2)) {
  const target = path.resolve(root, name);
  if (path.dirname(target) !== root) throw new Error("リポジトリの直下のフォルダーだけを指定できます");
  rmSync(target, { recursive: true, force: true });
}
