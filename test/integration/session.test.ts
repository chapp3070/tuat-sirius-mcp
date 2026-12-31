import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { createServices } from "../../src/app.ts";
import type { BrowserHandle, BrowserLauncher } from "../../src/auth/browser.ts";
import { runCli } from "../../src/cli/run-cli.ts";
import { runTool } from "../../src/mcp/run-tool.ts";
import { TOOLS } from "../../src/mcp/server.ts";
import type { Services } from "../../src/services.ts";
import { course, USER, world } from "../mock/world.ts";
import { memorySecrets, startApp, type TestApp } from "../support/app.ts";
import { fullCourse, fullWorld, readEverything, SITE } from "../support/everything.ts";
import { ScriptedTerminal } from "../support/terminal.ts";

let app: TestApp;
afterEach(() => app?.close());

const allowAll = { courses: { [SITE]: { name: "x", body: true, materials: true } } };
const readers = [
  "lms_list_courses",
  "lms_list_assignments",
  "lms_get_assignment",
  "lms_list_announcements",
  "lms_get_announcement",
  "lms_list_materials",
  "lms_download_material",
  "lms_list_events",
  "sirius_open_in_browser",
];
const statuses = (replies: Awaited<ReturnType<typeof readEverything>>) =>
  Object.fromEntries(readers.map((name) => [name, replies[name]?.envelope.status]));
const all = (status: string) => Object.fromEntries(readers.map((name) => [name, status]));

describe("ログインの確認（AUTH-05）", () => {
  it("ログインしていれば、大学を読む全ツールが成功する", async () => {
    app = await startApp(fullWorld(), { config: allowAll });
    app.signIn();
    expect(statuses(await readEverything(app))).toEqual(all("ok"));
  });

  it("ログインしていなければ、どのツールも login_required を返し、LMSには何も尋ねない", async () => {
    app = await startApp(fullWorld(), { config: allowAll });
    expect(statuses(await readEverything(app))).toEqual(all("login_required"));
    expect(app.mock.requests()).toEqual([]);
    expect((await app.data("sirius_status")).loggedIn).toBe(false);
    expect(app.opened).toEqual([]);
  });

  it("一覧の控えが残っていても、切れていれば login_required を返す", async () => {
    app = await startApp(fullWorld(), { config: allowAll });
    app.signIn();
    await readEverything(app);
    app.mock.expireAll();
    expect(statuses(await readEverything(app))).toEqual(all("login_required"));
  });

  it("読んでいる途中で切れても、0件や別のエラーとして返さない", async () => {
    // 1つの応答ごとに切れる位置をずらし、どこで切れても同じ結果になることを見る。
    for (let expireAfter = 1; expireAfter <= 8; expireAfter += 1) {
      app = await startApp(fullWorld(), { config: allowAll });
      app.mock.expireAfter = expireAfter;
      app.signIn();
      const { envelope } = await app.call("lms_list_assignments", { range: "all", term: "all" });
      expect(["ok", "login_required"], `${expireAfter}`).toContain(envelope.status);
      if (envelope.status === "ok") {
        // biome-ignore lint/suspicious/noExplicitAny: 件数だけを見る。
        expect((envelope.data as any).items).toHaveLength(1);
        expect(expireAfter).toBeGreaterThanOrEqual(7);
      }
      if (expireAfter < 8) await app.close();
    }
  });

  it("本当の0件は ok で返す", async () => {
    app = await startApp(world([]));
    app.signIn();
    for (const name of ["lms_list_courses", "lms_list_assignments", "lms_list_announcements", "lms_list_events"]) {
      const { envelope } = await app.call(name);
      expect(envelope, name).toMatchObject({ status: "ok", data: { items: [] }, missing: [], nextCursor: null });
    }
  });

  it("本人の情報を読めなければ、何も返さない（PRIV-05）", async () => {
    app = await startApp(fullWorld(), { config: allowAll });
    app.signIn();
    app.mock.fail("/direct/user/current.json", {
      kind: "transform",
      body: (body) => body.replace(/"displayName":"[^"]*"/, '"displayName":""'),
    });
    const replies = await readEverything(app);
    for (const name of readers) expect(replies[name]?.envelope.error?.code, name).toBe("unexpected_format");
    expect(JSON.stringify(replies)).not.toContain("MARK-COURSE-NAME");
  });

  it("設定が済んでいなければ、どのツールも setup_required を返す（PRIV-01）", async () => {
    app = await startApp(fullWorld(), { config: null });
    app.signIn();
    for (const tool of TOOLS) {
      const args = tool.name === "sirius_open_in_browser" ? { screen: "home" } : {};
      const envelope = await runTool(app.services, tool, args, new AbortController().signal);
      expect(envelope.error?.code, tool.name).toBe("setup_required");
    }
    expect(app.mock.requests()).toEqual([]);
    expect(app.opened).toEqual([]);
  });
});

describe("ログインに使うブラウザーの起動に時間がかかる場合（COM-03）", () => {
  let state: "waiting" | "launching" | "closed";
  const slow: BrowserLauncher = async () => {
    state = "launching";
    await sleep(1_200);
    const close = async () => {
      state = "closed";
    };
    return { close } as BrowserHandle;
  };
  const start = async () => {
    state = "waiting";
    app = await startApp(fullWorld(), { limits: { callMs: 500 }, options: { launchBrowser: slow } });
  };
  /** 順番をすぐに放していて、後から開いた窓も閉じることを確かめる。 */
  const expectReleased = async () => {
    expect(state).toBe("launching");
    app.signIn();
    expect((await app.call("lms_list_courses", { term: "all" })).envelope.status).toBe("ok");
    expect(state).toBe("launching");
    await expect.poll(() => state, { timeout: 3_000 }).toBe("closed");
  };

  it("時間が切れたら timeout を返し、後から開いた窓を閉じる", async () => {
    await start();
    expect((await app.call("sirius_login")).envelope.error?.code).toBe("timeout");
    await expectReleased();
  });

  it("取り消されたら待つのをやめ、後から開いた窓を閉じる", async () => {
    await start();
    const abort = new AbortController();
    const login = app.client
      .callTool({ name: "sirius_login", arguments: {} }, { signal: abort.signal })
      .catch((error) => error);
    await expect.poll(() => state, { interval: 5 }).toBe("launching");
    abort.abort();
    expect(await login).toBeInstanceOf(Error);
    await expectReleased();
  });
});

describe("学生以外の役割の科目（AUTH-08）", () => {
  it("どのツールの応答にも出ず、その科目への要求も送らない", async () => {
    const hidden = ["Instructor", "Teaching Assistant", ""].map((role, i) => ({
      ...fullCourse(`2099_01_HIDDEN${i}`),
      title: `HIDDEN-COURSE-${i}`,
      role,
    }));
    app = await startApp(world([fullCourse(), ...hidden]), {
      config: {
        courses: Object.fromEntries(
          [SITE, ...hidden.map((c) => c.id)].map((id) => [id, { name: "x", body: true, materials: true }]),
        ),
      },
    });
    app.signIn();
    const replies = await readEverything(app);
    expect(statuses(replies)).toEqual(all("ok"));
    expect(JSON.stringify(replies)).not.toContain("HIDDEN");
    expect(replies.lms_list_courses?.envelope.warnings).toEqual([expect.stringContaining("3件")]);
    for (const { id } of hidden) {
      const direct = await readEverything(app, id);
      for (const name of readers) {
        if (name.startsWith("lms_list_") && name !== "lms_list_materials") continue;
        expect(direct[name]?.envelope.error?.code, name).toBe("not_found");
      }
    }
    expect(app.mock.log.filter(({ path }) => path.includes("HIDDEN"))).toEqual([]);
  });
});

describe("セッションの保存（AUTH-06、AUTH-07）", () => {
  const status = TOOLS[0] as (typeof TOOLS)[number];
  const loggedIn = async (services: Services) => {
    const { data } = await runTool(services, status, {}, new AbortController().signal);
    return (data as { loggedIn: boolean }).loggedIn;
  };

  it("保存する設定なら、ほかのプロセスでも使える。消すと、動いているサーバーも使えなくなる", async () => {
    const secrets = memorySecrets();
    app = await startApp(world([course(SITE, "x")]), { config: { saveSession: true }, options: { secrets } });
    app.signIn();
    expect(await loggedIn(app.services)).toBe(true);
    const other = createServices(app.options);
    expect(await loggedIn(other)).toBe(true);

    const terminal = new ScriptedTerminal([], { interactive: false });
    expect(await runCli(other, ["logout"], terminal)).toBe(0);
    expect(terminal.text).toContain("保存したセッションを消しました");
    expect(await loggedIn(app.services)).toBe(false);
    expect(await loggedIn(createServices(app.options))).toBe(false);
    // 大学側のログアウトは行わない。
    expect(app.mock.log.filter(({ path }) => /logout/i.test(path))).toEqual([]);
  });

  it("保存しない設定なら、ほかのプロセスからは使えない", async () => {
    app = await startApp(world([course(SITE, "x")]));
    app.signIn();
    expect(await loggedIn(app.services)).toBe(true);
    expect(await loggedIn(createServices(app.options))).toBe(false);
  });

  it("切れたセッションを捨て、ほかのプロセスが新しく書いたものに替える", async () => {
    app = await startApp(world([course(SITE, "x")]), { config: { saveSession: true } });
    app.signIn();
    expect(await loggedIn(app.services)).toBe(true);
    app.mock.expireAll();
    expect(await loggedIn(app.services)).toBe(false);
    const other = createServices(app.options);
    expect(await loggedIn(other)).toBe(false);
    other.sessions.offer(app.mock.login());
    expect(await loggedIn(other)).toBe(true);
    expect(await loggedIn(app.services)).toBe(true);
  });

  it("別の人がログインし直したら、前の人の一覧や続きの値を使わない", async () => {
    app = await startApp(world([course(SITE, "前の人の科目")]));
    app.signIn();
    expect(JSON.stringify(await app.data("lms_list_courses", { term: "all" }))).toContain("前の人の科目");
    app.mock.world = { ...world([course(SITE, "次の人の科目")]), user: { ...USER, displayName: "別人　花子" } };
    app.signIn();
    expect(JSON.stringify(await app.data("lms_list_courses", { term: "all" }))).toContain("次の人の科目");
  });
});
