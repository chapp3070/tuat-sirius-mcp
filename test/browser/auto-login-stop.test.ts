import { afterEach, describe, expect, it } from "vitest";
import { type EdgeApp, expectStopped, startWithEdge } from "../support/edge.ts";

let app: EdgeApp;
afterEach(() => app?.close());

/** 拒否は画面の表示で見分ける。最後に送ってから、次の段階を待つ時間（ここでは10秒）が過ぎるのを、待つことはない。 */
const limits = { callMs: 40_000, loginStepMs: 10_000 };
async function rejectedLogin() {
  const result = await app.call("sirius_login");
  const sentAt = app.mock.log.findLast(({ method }) => method === "POST")?.start ?? Number.NaN;
  expect(performance.now() - sentAt).toBeLessThan(limits.loginStepMs);
  return result;
}

describe("自動ログインが止まる場合（AUTH-04）", () => {
  it("パスワードが拒否されたら、止めて送り直さない", async () => {
    app = await startWithEdge({ limits }, { registered: true });
    await app.secrets.set("password", "MARK-WRONG-PASSWORD");
    const { envelope, raw } = await rejectedLogin();
    expect(envelope).toMatchObject({ status: "login_required", error: { code: "auto_login_stopped" } });
    expect(app.mock.submissions).toEqual(["password"]);
    expect(raw + app.stderr()).not.toContain("MARK-WRONG");
    await expectStopped(app);
  });

  it("認証コードが拒否されたら、止めて送り直さない", async () => {
    app = await startWithEdge({ limits }, { registered: true });
    await app.secrets.set("totp_secret", "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK");
    expect((await rejectedLogin()).envelope.error?.code).toBe("auto_login_stopped");
    expect(app.mock.submissions).toEqual(["password", "totp"]);
    await expectStopped(app);
  });

  it("送った後に応答がなければ、結果が分からないものとして止める", async () => {
    app = await startWithEdge({}, { registered: true });
    app.mock.fail("/auth/session", { kind: "drop" });
    expect((await app.call("sirius_login")).envelope.error?.code).toBe("auto_login_stopped");
    // 途切れた接続を、ブラウザーが送り直すことはある。本ツールは押し直さない。
    expect(new Set(app.mock.submissions)).toEqual(new Set(["password"]));
    app.mock.clearFaults();
    await expectStopped(app);
  });
});
