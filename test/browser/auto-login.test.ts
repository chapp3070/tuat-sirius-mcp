import { afterEach, describe, expect, it } from "vitest";
import { idpLoginPage } from "../mock/render.ts";
import type { Fault } from "../mock/server.ts";
import { type EdgeApp, expectNoSecrets, expectStopped, isOpen, startWithEdge } from "../support/edge.ts";

let app: EdgeApp;
afterEach(() => app?.close());

/** 1回目の「次へ」で、IDを問い合わせる先。 */
const ASK = "/auth/session/first_factor";

describe("自動ログイン（AUTH-03、AUTH-04）", () => {
  it("登録してあれば、パスワードと認証コードを1回ずつ送ってログインする", async () => {
    app = await startWithEdge({}, { registered: true });
    // PCの時計が5分ずれていても、統合認証の時計に合わせたコードを使う。
    app.mock.dateOffsetMs = 5 * 60_000;
    const { envelope, raw } = await app.call("sirius_login");
    expect(envelope).toMatchObject({ status: "ok", data: { loggedIn: true } });
    expect(app.mock.submissions).toEqual(["password", "totp"]);
    expect((await app.data("sirius_status")).autoLogin).toBe("ready");
    expectNoSecrets(raw + app.stderr());
    expect(isOpen(await app.window())).toBe(false);
  });

  it("二段階認証を求められなければ、認証コードを送らない", async () => {
    app = await startWithEdge({}, { registered: true });
    app.mock.secondFactor = false;
    expect((await app.data("sirius_login")).loggedIn).toBe(true);
    expect(app.mock.submissions).toEqual(["password"]);
  });

  it("パスワードの段階に移るのが遅くても、移ってから1回だけ送る", async () => {
    app = await startWithEdge({}, { registered: true });
    app.mock.fail(ASK, { kind: "delay", ms: 1_500 });
    expect((await app.data("sirius_login")).loggedIn).toBe(true);
    expect(app.mock.submissions).toEqual(["password", "totp"]);
  });

  it("パスキーを登録している人でも、パスワードでログインする", async () => {
    app = await startWithEdge({}, { registered: true });
    app.mock.passkey = true;
    expect((await app.data("sirius_login")).loggedIn).toBe(true);
    expect(app.mock.submissions).toEqual(["password", "totp"]);
  });

  it("二段階認証の方法を選ぶ部品が出なくても、認証コードを送る", async () => {
    app = await startWithEdge({}, { registered: true });
    app.mock.methodChooser = false;
    expect((await app.data("sirius_login")).loggedIn).toBe(true);
    expect(app.mock.submissions).toEqual(["password", "totp"]);
  });

  it.each<Fault>([
    { kind: "status", status: 500 },
    { kind: "delay", ms: 5_000 },
  ])("パスワードの段階に移れなければ、何も送らずに、本人が操作する窓を開く（$kind）", async (fault) => {
    app = await startWithEdge({ limits: { loginWaitMs: 300 } }, { registered: true });
    app.mock.fail(ASK, fault);
    expect((await app.call("sirius_login")).envelope.status).toBe("in_progress");
    expect(app.mock.submissions).toEqual([]);
    expect((await app.data("sirius_status")).autoLogin).toBe("ready");
  });

  it("ログイン画面が想定と違えば、何も送らずに、本人が操作する窓を開く", async () => {
    app = await startWithEdge({ limits: { loginWaitMs: 300 } }, { registered: true });
    app.mock.loginPage = (assets) => idpLoginPage(assets).replace('id="login"', 'id="signin"');
    expect((await app.call("sirius_login")).envelope.status).toBe("in_progress");
    expect(app.mock.submissions).toEqual([]);
    expect((await app.data("sirius_status")).autoLogin).toBe("ready");
    expect(app.browsers).toHaveLength(2);
  });

  it("IDを入れた後に別の相手の画面へ移されても、そこを開かず、パスワードを入れない", async () => {
    app = await startWithEdge(
      { limits: { loginWaitMs: 300 }, options: { assetHosts: ["127.0.0.3"] } },
      { registered: true },
    );
    app.mock.loginPage = () => `<form id="login"><input id="identifier"><button type="submit">次へ</button></form>
      <script>
        document.getElementById("login").addEventListener("submit", (event) => {
          event.preventDefault();
          location.href = "${app.mock.otherOrigin}/next";
        });
      </script>`;
    expect((await app.call("sirius_login")).envelope.status).toBe("in_progress");
    expect(app.mock.log.filter(({ host }) => host === "other")).toEqual([]);
    expect(app.mock.submissions).toEqual([]);
    expect((await app.data("sirius_status")).autoLogin).toBe("ready");
  });

  it("送信の途中で強制終了していたら、送り直さない", async () => {
    app = await startWithEdge({}, { registered: true });
    await app.secrets.set("auto_login_mark", "sending");
    await expectStopped(app);
    expect(app.mock.submissions).toEqual([]);
  });
});
