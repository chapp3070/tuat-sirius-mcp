import type { Config } from "../config/config.ts";
import { makeTempDir } from "../config/files.ts";
import { AppError } from "../errors.ts";
import { type Call, pause } from "../net/call.ts";
import { type Gateway, type Lms, SESSION_COOKIE } from "../net/gateway.ts";
import type { AutoLogin } from "./auto-login.ts";
import type { BrowserHandle, BrowserLauncher } from "./browser.ts";
import type { Sessions } from "./session.ts";

export type LoginResult = "valid" | "waiting_for_user" | "cancelled" | "timed_out" | "auto_login_stopped";

export interface LoginOptions {
  lmsOrigin: string;
  idpOrigin: string;
  assetHosts: readonly string[];
  dataDir: string;
  launchBrowser: BrowserLauncher;
}

interface Window {
  /** 本人の操作が終わるか、窓が閉じるまで待つ。 */
  outcome: Promise<"done" | "cancelled" | "timed_out">;
  close(): Promise<void>;
}

/** 本人がログインを確かめる呼び出しに残しておく時間の割合。 */
const RESERVE_FOR_CHECK = 0.12;
const NAVIGATION_ABORTED = /ERR_ABORTED|has been closed/;

export const loginEntry = (lmsOrigin: string) => `${lmsOrigin}/sakai-login-tool/container`;

/** ログインを終えてLMSの画面に移ったか。 */
export function arrivedAtPortal(url: string, lmsOrigin: string): boolean {
  const target = URL.parse(url);
  return target?.origin === lmsOrigin && /^\/portal(?:\/|$)/.test(target.pathname);
}

export async function lmsCookies(browser: BrowserHandle, lmsOrigin: string): Promise<Map<string, string>> {
  const cookies = await browser.context.cookies(lmsOrigin);
  return new Map(cookies.map(({ name, value }) => [name, value]));
}

/** ログインに使うブラウザーを、呼び出しの残り時間の中で起動する。間に合わず、後から開いたものは閉じる。 */
export async function launchForLogin(options: LoginOptions, call: Call, visible: boolean): Promise<BrowserHandle> {
  const { lmsOrigin, idpOrigin, assetHosts, dataDir, launchBrowser } = options;
  const tempDir = await makeTempDir(dataDir);
  const launching = launchBrowser({
    pageHosts: [new URL(lmsOrigin).hostname, new URL(idpOrigin).hostname],
    assetHosts,
    visible,
    tempDir,
    timeoutMs: call.remainingMs(),
  });
  return call.within(launching, (late) => void late.close());
}

/** 本人がログインする画面を開き、終わったらセッションだけを受け取る（AUTH-01）。 */
export class Login {
  readonly #options: LoginOptions;
  readonly #gateway: Gateway;
  readonly #sessions: Sessions;
  readonly #auto: AutoLogin;
  #window: Window | null = null;
  #last: LoginResult | null = null;

  constructor(options: LoginOptions, gateway: Gateway, sessions: Sessions, auto: AutoLogin) {
    this.#options = options;
    this.#gateway = gateway;
    this.#sessions = sessions;
    this.#auto = auto;
  }

  /** 直近のログインの結果。sirius_status が、待っている間の様子を伝えるために使う。 */
  last(): LoginResult | null {
    return this.#last;
  }

  /**
   * 有効なセッションがあれば何もしない。なければ、登録されていれば自動ログインを1回だけ試し、ほかは画面を開いて待つ。
   * 時間内に終わらなければ `waiting_for_user` を返す。画面は残り、結果は次の呼び出しで確かめる。
   */
  async start(call: Call, config: Config): Promise<LoginResult> {
    this.#last = await this.#start(call, config);
    return this.#last;
  }

  async #start(call: Call, config: Config): Promise<LoginResult> {
    const opened = await this.#gateway.withTurn(call, async (lms): Promise<LoginResult | Window> => {
      if (await this.#sessions.isActive(lms, config)) return "valid";
      if (this.#window) return this.#window;
      const result = await this.#auto.run(lms, call);
      if (result === "stopped_now") return "auto_login_stopped";
      if (result === "done" && (await this.#sessions.isActive(lms, config))) return "valid";
      return this.#open(lms, call);
    });
    if (typeof opened === "string") return opened;

    // 本人の操作を待つ間は順番を放し、ほかの処理が大学に接続できるようにする。
    const waitMs = Math.min(call.limits.loginWaitMs, call.remainingMs() - call.limits.callMs * RESERVE_FOR_CHECK);
    const outcome = await Promise.race([opened.outcome, pause(waitMs, call.signal).then(() => null)]);
    if (outcome === null) return "waiting_for_user";
    if (outcome !== "done") return outcome;
    const valid = await this.#gateway.withTurn(call, (lms) => this.#sessions.isActive(lms, config));
    return valid ? "valid" : "cancelled";
  }

  async close(): Promise<void> {
    await this.#window?.close();
  }

  async #open(lms: Lms, call: Call): Promise<Window> {
    const { lmsOrigin } = this.#options;
    const browser = await launchForLogin(this.#options, call, true);
    let finish: (outcome: "done" | "cancelled" | "timed_out") => void = () => undefined;
    const outcome = new Promise<"done" | "cancelled" | "timed_out">((resolve) => {
      finish = resolve;
    });
    const timer = setTimeout(() => finish("timed_out"), call.limits.loginWindowMs);
    timer.unref();
    const window: Window = {
      outcome: outcome.then(async (result) => {
        clearTimeout(timer);
        this.#last = result === "done" ? "valid" : result;
        this.#window = null;
        await browser.close();
        return result;
      }),
      close: async () => {
        finish("cancelled");
        await window.outcome;
      },
    };
    this.#window = window;
    browser.onClosed(() => finish("cancelled"));
    browser.page.on("framenavigated", (frame) => {
      if (frame !== browser.page.mainFrame() || !arrivedAtPortal(frame.url(), lmsOrigin)) return;
      lmsCookies(browser, lmsOrigin).then(
        (cookies) => {
          if (!cookies.has(SESSION_COOKIE)) return;
          this.#sessions.offer(cookies);
          finish("done");
        },
        () => finish("cancelled"),
      );
    });
    try {
      await lms.browserStep(() => call.within(browser.page.goto(loginEntry(lmsOrigin), { waitUntil: "commit" })));
    } catch (error) {
      // 本人が窓を閉じたか、別の画面に移ったときは、窓の結果に任せる。例外の文にはURLなどが入るため、残さない。
      if (!NAVIGATION_ABORTED.test(String(error))) {
        await window.close();
        throw error instanceof AppError ? error : new AppError("lms_unreachable");
      }
    }
    return window;
  }
}
