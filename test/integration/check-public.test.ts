import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../support/app.ts";
import { NO_WARNING } from "../support/process.ts";

const run = promisify(execFile);
const SCRIPT = path.resolve("scripts/check-public.ts");
const NOREPLY = "1+someone@users.noreply.github.com";
// 見本をそのまま書くと、この試験のファイル自身が検査に掛かるので、つなげて作る。
const STUDENT_ID = ["1234", "5678901"].join("");

let dir: string;
const git = (...args: string[]) =>
  // このPCのGitの設定（名前、署名など）を使わない。
  run("git", args, { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "NUL", GIT_CONFIG_NOSYSTEM: "1" } });
const commit = async (message: string, email = NOREPLY) => {
  await git("add", "-A");
  await git("-c", "user.name=someone", "-c", `user.email=${email}`, "commit", "-m", message);
};
const write = async (name: string, text: string) => {
  await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
  await writeFile(path.join(dir, name), text);
};
const check = async (ci = "") => {
  const { stdout, stderr, code } = await run(process.execPath, [NO_WARNING, SCRIPT], {
    cwd: dir,
    env: { ...process.env, CI: ci },
  }).then(
    (result) => ({ ...result, code: 0 }),
    (error: { stdout: string; stderr: string; code: number }) => error,
  );
  expect(stdout + stderr).not.toContain(STUDENT_ID);
  return { code, stdout, found: stderr.split("\n").filter(Boolean) };
};

beforeEach(async () => {
  dir = await tempDir();
  await git("init", "-b", "main");
  await write("package.json", JSON.stringify({ name: "check-public-test", version: "1.0.0", files: ["dist"] }));
  await write("dist/main.js", "");
  await write(".gitignore", "dist/\n.check-public-words.txt\n");
  await write(".check-public-words.txt", "架空の科目名\n\n");
}, 90_000);
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

// gitとnpmを何度も起動するので、ほかの試験と並べると時間がかかる。
describe("公開前の検査を、仕込んだ違反に掛ける（PUB-03、AC12）", { timeout: 90_000 }, () => {
  it("違反がなければ成功する", async () => {
    await commit("feat: 初めの版");
    expect(await check()).toMatchObject({ code: 0, found: [] });
  });

  it("まだ追加していないファイルと、npmにだけ入るファイルも調べる", async () => {
    await write("docs/メモ.md", `一行目\n番号は${STUDENT_ID}です`);
    await write("dist/lms.js", `// ${STUDENT_ID}`);
    await write("docs/screen.png", "");
    await write("docs/b.md", "架空の 科目名");
    const { code, found } = await check();
    expect(code).toBe(1);
    expect(found.sort()).toEqual([
      "dist/lms.js:1　学籍番号の形をした数字",
      "docs/b.md:1　手元の一覧にある語",
      "docs/screen.png　想定していない種類のファイル",
      "docs/メモ.md:2　学籍番号の形をした数字",
    ]);
  });

  it("過去のコミットから、消したファイル、文、作者のメールアドレスを見つける", async () => {
    await write("a.md", STUDENT_ID);
    await write("a.har", "");
    await commit("feat: 1つ目");
    await rm(path.join(dir, "a.md"));
    await rm(path.join(dir, "a.har"));
    await commit(`fix: ${STUDENT_ID} を消す`, "someone@example.com");
    const { code, found } = await check();
    expect(code).toBe(1);
    const kinds = found.map((line) => line.replace(/^コミット [0-9a-f]{7,}/, "コミット"));
    expect(kinds.sort()).toEqual([
      "a.har　想定していない種類のファイル",
      "コミット　作者のメールアドレス",
      "コミット　学籍番号の形をした数字",
      "コミット　学籍番号の形をした数字",
    ]);
  });

  it("公開しない控えは調べず、ブランチとタグは調べる", async () => {
    await commit("feat: 初めの版");
    await write("a.md", STUDENT_ID);
    await commit("wip", "someone@example.com");
    await git("update-ref", "refs/backup/1", "HEAD");
    await git("reset", "--hard", "HEAD~1");
    expect(await check()).toMatchObject({ code: 0, found: [] });
    await git("tag", "v1.0.0", "refs/backup/1");
    const { code, found } = await check();
    expect(code).toBe(1);
    expect(found).toHaveLength(2);
  });

  it("手元では、公開してはいけない語の一覧がないか空なら失敗する。CIでは一覧なしで調べる", async () => {
    const found = [".check-public-words.txt　公開してはいけない語の一覧がない"];
    await write(".check-public-words.txt", "\n　\n");
    expect(await check()).toMatchObject({ code: 1, found });
    await rm(path.join(dir, ".check-public-words.txt"));
    expect(await check()).toMatchObject({ code: 1, found });
    expect(await check("true")).toMatchObject({ code: 0, found: [] });
  });

  it("ビルドしていなければ失敗する", async () => {
    await rm(path.join(dir, "dist"), { recursive: true });
    expect(await check()).toMatchObject({ code: 1, found: ["dist　先に npm run build が要る"] });
  });
});
