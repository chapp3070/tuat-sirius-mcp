import { afterEach, describe, expect, it } from "vitest";
import { type EdgeApp, isOpen, startWithEdge } from "../support/edge.ts";

let app: EdgeApp;
afterEach(() => app?.close());

const ENTRY = "/sakai-login-tool/container";
/** 呼び出しを始め、`when` になったら本人がAIクライアントで取り消す。 */
async function cancelWhen(when: () => number): Promise<void> {
  const abort = new AbortController();
  const pending = app.client
    .callTool({ name: "sirius_login", arguments: {} }, { signal: abort.signal })
    .catch((error) => error);
  await expect.poll(when, { timeout: 10_000, interval: 5 }).toBeGreaterThan(0);
  abort.abort();
  expect(await pending).toBeInstanceOf(Error);
}

describe("自動ログインの途中の、取り消しと時間切れ（AUTH-04）", () => {
  it("送る前に取り消されたら、何も送らず、次も使える", async () => {
    app = await startWithEdge({}, { registered: true });
    app.mock.fail(ENTRY, { kind: "delay", ms: 1_000 }, { times: 1 });
    await cancelWhen(() => app.mock.requests(ENTRY).length);
    // すぐに順番を放すので、次の呼び出しは待たされない。
    expect(await app.data("sirius_status")).toMatchObject({ loggedIn: false, autoLogin: "ready" });
    expect(app.mock.submissions).toEqual([]);
    expect(isOpen(await app.window())).toBe(false);
    expect((await app.data("sirius_login")).loggedIn).toBe(true);
  });

  it("結果を見届ける時間が残っていなければ、送らずに timeout を返す", async () => {
    app = await startWithEdge({ limits: { callMs: 5_000 } }, { registered: true });
    app.mock.fail(ENTRY, { kind: "delay", ms: 2_500 });
    const { envelope } = await app.call("sirius_login");
    expect(envelope.error).toMatchObject({ code: "timeout", retryable: true });
    expect(app.mock.submissions).toEqual([]);
    expect((await app.data("sirius_status")).autoLogin).toBe("ready");
  });

  it("送った後に取り消されても、最後まで見届ける", async () => {
    app = await startWithEdge({ limits: { intervalMs: 300 } }, { registered: true });
    await cancelWhen(() => app.mock.submissions.length);
    await expect.poll(() => app.secrets.values.get("auto_login_mark"), { timeout: 10_000 }).toBe("ready");
    expect(app.mock.submissions).toEqual(["password", "totp"]);
    expect(await app.data("sirius_status")).toMatchObject({ loggedIn: true, autoLogin: "ready" });
  });

  it("送った後に時間が切れても、最後まで見届ける", async () => {
    // 要求の間隔だけで、認証コードを送る前に上限の10秒を過ぎる。
    app = await startWithEdge({ limits: { callMs: 10_000, intervalMs: 3_400 } }, { registered: true });
    expect((await app.call("sirius_login")).envelope.error?.code).toBe("timeout");
    expect(app.mock.submissions).toEqual(["password", "totp"]);
    expect(await app.data("sirius_status")).toMatchObject({ loggedIn: true, autoLogin: "ready" });
  }, 40_000);
});
