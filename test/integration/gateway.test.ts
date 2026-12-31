import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod/v4";
import type { Limits } from "../../src/constants.ts";
import { Call } from "../../src/net/call.ts";
import { createEndpoints, type SiteId } from "../../src/net/endpoints.ts";
import { Gateway } from "../../src/net/gateway.ts";
import { MockServer } from "../mock/server.ts";
import { assignment, course, file, uuid, world } from "../mock/world.ts";
import { passTime } from "../support/clock.ts";
import { FAST, pipeName } from "../support/limits.ts";

const site = "2099_01_TEST01" as SiteId;
const placement = uuid(`placement:${site}`);
const any = z.unknown();
let mock: MockServer;
let gateway: Gateway;
let e: ReturnType<typeof createEndpoints>;

beforeEach(async () => {
  mock = await MockServer.start(
    world([
      course(site, "試験用の科目", {
        assignments: Array.from({ length: 7 }, (_, i) => assignment(`課題${i}`)),
        resources: [
          { file: file(site, "a.bin", Buffer.alloc(25, 7)) },
          { file: file(site, "consent.pdf", "x", { consent: true }) },
          { file: file(site, "empty.txt", "") },
        ],
      }),
    ]),
  );
  gateway = new Gateway({
    lmsOrigin: mock.lmsOrigin,
    idpOrigin: mock.idpOrigin,
    pipeName: pipeName(),
    userAgent: "test/1",
  });
  gateway.useCookies(mock.login());
  e = createEndpoints(mock.lmsOrigin);
});
afterEach(() => mock.close());

const call = (limits: Partial<Limits> = {}, signal?: AbortSignal) => new Call({ ...FAST, ...limits }, signal);
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error) => error.code,
  );

describe("大学への接続", () => {
  it("要求の間隔を空け、重ねない（LOAD-01）", async () => {
    await gateway.withTurn(call({ intervalMs: 60 }), (lms) =>
      Promise.all([lms.json(e.session(), any), lms.json(e.user(), any), lms.json(e.sites(), any)]),
    );
    const log = mock.requests();
    expect(log).toHaveLength(3);
    for (const [i, entry] of log.entries()) {
      if (i === 0) continue;
      const before = log[i - 1];
      // タイマーは、指定より数ミリ秒早く戻ることがある。
      expect(entry.start - (before?.end ?? 0)).toBeGreaterThanOrEqual(55);
    }
  });

  it("前の応答が遅いときは、終わるまで次を送らない", async () => {
    mock.fail("/direct/session/current.json", { kind: "delay", ms: 120 });
    await gateway.withTurn(call(), (lms) => Promise.all([lms.json(e.session(), any), lms.json(e.user(), any)]));
    const [first, second] = mock.requests();
    expect(second?.start).toBeGreaterThanOrEqual(first?.end ?? 0);
  });

  it("1回の呼び出しで送る要求の数と時間を守る（LOAD-02、COM-03）", async () => {
    const many = gateway.withTurn(call({ maxRequests: 3 }), async (lms) => {
      for (;;) await lms.json(e.session(), any);
    });
    expect(await code(many)).toBe("timeout");
    expect(mock.requests()).toHaveLength(3);
    mock.fail("/direct/user/current.json", { kind: "delay", ms: 5_000 });
    const start = performance.now();
    expect(await code(gateway.withTurn(call({ callMs: 200 }), (lms) => lms.json(e.user(), any)))).toBe("timeout");
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("時計の読みが少しずれていても、時間切れを接続の失敗と取り違えない", async () => {
    mock.fail("/direct/user/current.json", { kind: "delay", ms: 1_000 });
    const waiting = code(gateway.withTurn(call({ callMs: 200 }), (lms) => lms.json(e.user(), any)));
    await expect.poll(() => mock.requests(), { interval: 5 }).toHaveLength(1);
    passTime(-30);
    expect(await waiting).toBe("timeout");
  });

  it("途中でやめられない送信は、上限や取り消しの後でも、間隔を空けて行う（AUTH-04、LOAD-01）", async () => {
    const abort = new AbortController();
    await gateway.withTurn(call({ intervalMs: 80, maxRequests: 1 }, abort.signal), async (lms) => {
      await lms.json(e.session(), any);
      const before = performance.now();
      const step = async () => performance.now();
      expect(await code(lms.browserStep(step))).toBe("timeout");
      abort.abort();
      expect(await code(lms.browserStep(step))).toBe("cancelled");
      expect((await lms.browserStep(step, true)) - before).toBeGreaterThanOrEqual(60);
    });
  });

  it("順番を取れなければ、その旨を返す", async () => {
    const other = new Gateway({ ...gateway.options });
    await gateway.withTurn(call(), async () => {
      expect(await code(other.withTurn(call({ callMs: 200 }), (lms) => lms.json(e.session(), any)))).toBe("turn_busy");
    });
    expect(mock.requests()).toHaveLength(0);
    expect(await code(other.withTurn(call(), (lms) => lms.json(e.session(), any)))).toBe("ok");
  });

  it("順番を待つのは、取れた後に読む時間が残るところまでにする", async () => {
    const other = new Gateway({ ...gateway.options });
    const waiting = call({ callMs: 1_200 });
    await gateway.withTurn(call(), async () => {
      expect(await code(other.withTurn(waiting, async () => undefined))).toBe("turn_busy");
    });
    expect(waiting.remainingMs()).toBeGreaterThan(150);
  });

  it("順番を待つ間も、取り消されたらすぐに終える", async () => {
    const other = new Gateway({ ...gateway.options });
    const abort = new AbortController();
    const start = performance.now();
    await gateway.withTurn(call(), async () => {
      setTimeout(() => abort.abort(), 50);
      const waiting = other.withTurn(call({ callMs: 10_000 }, abort.signal), async () => undefined);
      expect(await code(waiting)).toBe("cancelled");
    });
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("取り消されたら、すぐに終える", async () => {
    mock.fail("/direct/session/current.json", { kind: "delay", ms: 5_000 });
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    expect(await code(gateway.withTurn(call({}, abort.signal), (lms) => lms.json(e.session(), any)))).toBe("cancelled");
  });

  it.each([
    ["秒数", "0"],
    ["日時", new Date(0).toUTCString()],
    ["指定なし", undefined],
  ])("混雑の応答の後に送り直す。待ち時間は%s（LOAD-05）", async (_name, retryAfter) => {
    const fault = { kind: "status" as const, status: 503, ...(retryAfter === undefined ? {} : { retryAfter }) };
    mock.fail("/direct/session/current.json", fault, { times: 2 });
    expect(await code(gateway.withTurn(call(), (lms) => lms.json(e.session(), any)))).toBe("ok");
    expect(mock.requests()).toHaveLength(3);
  });

  it("3回続けて混雑なら終え、長く待つよう示されたら待たずに秒数を返す", async () => {
    mock.fail("/direct/session/current.json", { kind: "status", status: 429 });
    expect(await code(gateway.withTurn(call(), (lms) => lms.json(e.session(), any)))).toBe("lms_busy");
    expect(mock.requests()).toHaveLength(3);
    mock.fail("/direct/user/current.json", { kind: "status", status: 503, retryAfter: "120" });
    await expect(gateway.withTurn(call(), (lms) => lms.json(e.user(), any))).rejects.toMatchObject({
      code: "lms_busy",
      retryAfterSeconds: 120,
    });
    expect(mock.requests("/direct/user/current.json")).toHaveLength(1);
  });

  it.each([
    ["ログイン画面への転送", { kind: "redirect", to: "/sakai-login-tool/container" }, "login_required"],
    ["同意画面への転送", { kind: "redirect", to: "/access/require?ref=x" }, "consent_required"],
    ["知らない画面への転送", { kind: "redirect", to: "/portal/unknown" }, "unexpected_format"],
    ["拒否", { kind: "status", status: 403 }, "forbidden"],
    ["見つからない", { kind: "status", status: 404 }, "not_found"],
    ["サーバーのエラー", { kind: "status", status: 500 }, "lms_error"],
    ["切断", { kind: "drop" }, "lms_unreachable"],
    ["途中で終わる本文", { kind: "truncate" }, "lms_unreachable"],
    ["JSONの代わりのHTML", { kind: "html" }, "unexpected_format"],
  ] as const)("%s を見分ける", async (_name, fault, expected) => {
    mock.fail("/direct/user/current.json", fault);
    expect(await code(gateway.withTurn(call(), (lms) => lms.json(e.user(), any)))).toBe(expected);
    expect(mock.requests()).toHaveLength(1);
  });

  it("許可していない相手や統合認証へ転送されても、接続しない（SEC-01、PRIV-08）", async () => {
    mock.fail("/direct/user/current.json", { kind: "redirect", to: `${mock.otherOrigin}/steal` });
    expect(await code(gateway.withTurn(call(), (lms) => lms.json(e.user(), any)))).toBe("unexpected_format");
    mock.fail("/direct/site.json", { kind: "redirect", to: `${mock.idpOrigin}/auth/session` });
    expect(await code(gateway.withTurn(call(), (lms) => lms.json(e.sites(), any)))).toBe("login_required");
    expect(mock.log.filter((entry) => entry.host !== "lms")).toHaveLength(0);
  });

  it("課題一覧の転送だけを1回追い、件数に数える", async () => {
    const all = e.assignmentList(site, placement, "all");
    const current = e.assignmentList(site, placement, "current");
    const html = await gateway.withTurn(call(), (lms) => lms.html(all, current));
    expect(html).toContain("課題6");
    expect(mock.requests()).toHaveLength(2);
    expect(await code(gateway.withTurn(call({ maxRequests: 1 }), (lms) => lms.html(all, current)))).toBe("timeout");
    expect(await code(gateway.withTurn(call(), (lms) => lms.html(all)))).toBe("unexpected_format");
  });

  it("LMSの時刻を基準にする（COM-07）", async () => {
    mock.dateOffsetMs = 10 * 60_000;
    await gateway.withTurn(call(), async (lms) => {
      await lms.json(e.session(), any);
      expect(Math.abs(lms.now().getTime() - Date.now() - 600_000)).toBeLessThan(2_000);
      expect(Math.abs(lms.clockSkewMs() + 600_000)).toBeLessThan(2_000);
    });
  });

  it("セッションが別のものに替わったことに気づき、手元のCookieを替えない", async () => {
    const before = gateway.cookies.get("SAKAI2SESSIONID");
    mock.expireAll();
    await gateway.withTurn(call(), async (lms) => {
      expect(lms.sessionReplaced()).toBe(false);
      await lms.json(e.assignments(), any);
      expect(lms.sessionReplaced()).toBe(true);
    });
    expect(gateway.cookies.get("SAKAI2SESSIONID")).toBe(before);
  });

  it("ファイルを区切って読む", async () => {
    const heads: unknown[] = [];
    let received = 0;
    const read = (name: string, from = 0) =>
      gateway.withTurn(call({ chunkBytes: 10 }), (lms) =>
        lms.chunk(e.file(site, `/access/content/group/${site}/${name}`), from, {
          begin: async ({ start, total, version }) => {
            heads.push([start, total, typeof version]);
            return true;
          },
          write: async (part) => {
            received += part.byteLength;
          },
        }),
      );
    for (const from of [0, 10, 20, 25]) expect(await read("a.bin", from)).toBe(false);
    expect(heads).toEqual([0, 10, 20, 25].map((start) => [start, 25, "string"]));
    expect(received).toBe(25);
    await read("empty.txt");
    expect(heads.at(-1)).toEqual([0, 0, "string"]);
    expect(await code(read("consent.pdf"))).toBe("consent_required");
  });

  it("名乗りを付け、本人の情報は付けない（LOAD-06）", async () => {
    await gateway.withTurn(call(), (lms) => lms.json(e.session(), any));
    expect(mock.requests()[0]?.userAgent).toBe("test/1");
  });
});
