import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { USER, world } from "../mock/world.ts";
import { fullCourse, fullWorld, SITE } from "../support/everything.ts";
import { type ProcessWorld, startWorld } from "../support/process.ts";

let app: ProcessWorld;
afterEach(() => app?.close());

describe("別のプロセスとして動くサーバー", () => {
  it.each([
    ["2026-07-28", { mode: { pin: "2026-07-28" } }],
    ["2025-11-25", { mode: "legacy" }],
  ] as const)("公式のクライアントから %s 版で使える（COMPAT-03、TOOL-01）", async (version, versionNegotiation) => {
    app = await startWorld(fullWorld());
    const client = new Client({ name: "test", version: "1" }, { versionNegotiation });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: app.argsFor(),
      env: app.env,
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    await client.connect(transport);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      expect(client.getInstructions()).toContain("sirius_login");
      const { tools } = await client.listTools();
      expect(tools.every((tool) => tool.inputSchema && tool.outputSchema && tool.annotations)).toBe(true);
      const result = await client.callTool({ name: "lms_list_assignments", arguments: {} });
      expect(result.structuredContent).toMatchObject({
        status: "ok",
        data: { items: [{ title: "MARK-ASSIGNMENT-TITLE", state: "submitted" }] },
      });
      // 知らない引数や、形の違う値は、LMSに尋ねる前に断る。
      const count = app.mock.requests().length;
      for (const args of [{ unknown: 1 }, { courseId: "../x" }, { range: "MARK" }]) {
        const bad = await client.callTool({ name: "lms_list_assignments", arguments: args }).catch(() => null);
        expect(bad === null || bad.isError === true).toBe(true);
      }
      expect(app.mock.requests()).toHaveLength(count);
    } finally {
      await client.close();
    }
    for (const line of stderr.split("\n").filter(Boolean)) expect(line).toMatch(/^\[tuat-sirius-mcp\] \w+ \w+ \d+ms$/);
  });

  it("応答、記録、残るファイルに、秘密の値と、渡さないと決めた情報が出ない（AC6、AC7、OPS-01）", async () => {
    app = await startWorld(fullWorld(), {
      config: { courses: { [SITE]: { name: "x", body: true, materials: true } } },
    });
    const child = app.start();
    await child.initialize();
    const names = ["sirius_status", "lms_list_courses", "lms_list_assignments", "lms_list_announcements"];
    for (const [i, name] of names.entries()) child.call(i + 1, name);
    child.call(5, "lms_get_assignment", { courseId: SITE, assignmentId: fullCourse().homework.id });
    child.call(6, "lms_list_materials", { courseId: SITE });
    for (let id = 1; id <= 6; id += 1) {
      expect((await child.reply(id)).result.structuredContent.status, `${id}`).toBe("ok");
    }
    child.end();
    expect(await child.exited).toBe(0);

    expect(child.messages().every((message) => message.jsonrpc === "2.0")).toBe(true);
    expect((await readdir(app.dataDir)).sort()).toEqual(
      ["config.json", "session.bin", "tmp"].filter((name) => existsSync(path.join(app.dataDir, name))),
    );
    const files = await Promise.all(
      ["config.json", "session.bin"].map((name) => readFile(path.join(app.dataDir, name), "latin1")),
    );
    const seen = [child.stdout, child.stderr, ...files].join("\n");
    const cookies = [...app.cookies.values()];
    for (const mark of [...cookies, "MARK-SESSION-ID", "MARK-UNKNOWN", "MARK-TEACHER", USER.studentId, USER.email]) {
      expect(seen).not.toContain(mark);
    }
  });

  it("標準入力が閉じたら、要求の途中でも終わり、後片付けをする（AUTH-06、OPS-01）", async () => {
    app = await startWorld(fullWorld(), { config: { saveSession: false } });
    // 前の強制終了で残った一時フォルダー。
    await mkdir(path.join(app.dataDir, "tmp", "4294967", "profile"), { recursive: true });
    const child = app.start();
    await child.initialize();
    app.mock.fail(/./, { kind: "delay", ms: 5_000 });
    child.call(1, "lms_list_courses");
    child.end();
    const started = performance.now();
    expect(await child.exited).toBe(0);
    expect(performance.now() - started).toBeLessThan(4_500);
    expect(await readdir(path.join(app.dataDir, "tmp"))).toEqual([]);
  });

  // 通信の直後に process.exit を呼ぶと、24.20.0より前のNode.jsは、結果を出した後に異常終了する。
  it.each([
    ["login", 0, "ログインできています。"],
    // ブラウザーを使えない環境なので、問題が1件ある。
    ["doctor", 1, "×の付いた項目が1件あります。"],
  ])("LMSと通信する %s が、最後まで正しく終わる（CLI-01）", async (command, code, text) => {
    app = await startWorld(world([]));
    const child = app.start(command);
    await expect.poll(() => child.stdout, { interval: 5, timeout: 10_000 }).toContain(text);
    const printedAt = performance.now();
    expect(await child.exited).toBe(code);
    // 後片付けの後にタイマーなどが残ると、打ち切るまでの1秒を毎回待つことになる。
    expect(performance.now() - printedAt).toBeLessThan(1_000);
    expect(child.stderr).toBe("");
    expect(app.mock.requests().length).toBeGreaterThan(0);
  });

  it("設定コマンドを、パイプでつないでも設定を変えない（PRIV-02）", async () => {
    app = await startWorld(world([]));
    const before = await readFile(path.join(app.dataDir, "config.json"));
    for (const command of ["setup", "allow", "deny", "auto-login", "forget"]) {
      const child = app.start(command);
      child.process.stdin?.end("y\ny\n1\n1\ny\ny\n");
      expect(await child.exited, command).toBe(1);
    }
    expect(await readFile(path.join(app.dataDir, "config.json"))).toEqual(before);
    const child = app.start("logout");
    expect(await child.exited).toBe(0);
    expect(await readdir(app.dataDir)).toEqual(["config.json"]);
  });
});
