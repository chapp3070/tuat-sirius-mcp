import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOOLS } from "../../src/mcp/server.ts";
import { tempDir } from "../support/app.ts";
import { Child, cleanEnv, MAIN } from "../support/process.ts";

// 配布する入口そのものを試す。接続先を変えられないので、設定がなく、大学に接続しない範囲だけを動かす。

let home: string;
beforeEach(async () => {
  home = await tempDir();
});
afterEach(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const run = async (args: string[], extra: Record<string, string> = {}) => {
  const child = new Child([MAIN, ...args], cleanEnv(home, extra));
  child.end();
  return { code: await child.exited, stdout: child.stdout, stderr: child.stderr };
};

describe("起動", () => {
  it.each(["2025-06-18", "2025-11-25"])(
    "%s 版のクライアントとつながり、設定が済んでいないことを返す（COMPAT-03）",
    async (version) => {
      const child = new Child([MAIN], cleanEnv(home));
      expect(await child.initialize(version)).toBe(version);
      child.send({ id: 1, method: "tools/list" });
      const { result } = await child.reply(1);
      expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(TOOLS.map((tool) => tool.name));
      child.call(2, "lms_list_courses");
      const reply = await child.reply(2);
      expect(reply.result).toMatchObject({ isError: true, structuredContent: { error: { code: "setup_required" } } });
      child.end();
      expect(await child.exited).toBe(0);
      // 標準出力には、通信の内容だけが出る（SEC-04）。
      expect(child.messages().every((message) => message.jsonrpc === "2.0")).toBe(true);
      expect(child.stderr).toMatch(/^\[tuat-sirius-mcp\] lms_list_courses setup_required \d+ms\n$/);
      // 何も保存しない。
      expect(await readdir(home)).toEqual([]);
    },
  );

  it.each([
    ["NODE_TLS_REJECT_UNAUTHORIZED", "0"],
    ["NODE_DEBUG", "http"],
  ])("%s が設定されていたら起動しない（SEC-03）", async (name, value) => {
    const { code, stdout, stderr } = await run([], { [name]: value });
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(`${name} が設定されているため、起動しません`);
  });

  it("依存パッケージの記録を増やす環境変数を無視する（AUTH-02）", async () => {
    const child = new Child([MAIN], cleanEnv(home, { DEBUG: "*", PWDEBUG: "1", PLAYWRIGHT_BROWSERS_PATH: home }));
    await child.initialize();
    child.call(1, "sirius_login");
    await child.reply(1);
    child.end();
    await child.exited;
    expect(child.stderr).toMatch(/^\[tuat-sirius-mcp\] sirius_login setup_required \d+ms\n$/);
  });
});

describe("対話できない端末（CLI-02、PRIV-02）", () => {
  it.each(["setup", "allow", "deny", "auto-login", "forget"])("%s は何もせずに終わる", async (command) => {
    const { code, stdout } = await run([command]);
    expect(code).toBe(1);
    expect(stdout).toContain("本人が操作する端末でだけ使えます");
    expect(await readdir(home)).toEqual([]);
  });

  it("版、使い方、知らないコマンド", async () => {
    expect(await run(["--version"])).toMatchObject({ code: 0, stdout: expect.stringMatching(/^\d+\.\d+\.\d+\n$/) });
    expect((await run(["help"])).stdout).toContain("forget");
    const unknown = await run(["MARK-SECRET"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stdout + unknown.stderr).not.toContain("MARK");
    expect(path.isAbsolute(MAIN)).toBe(true);
  });
});
