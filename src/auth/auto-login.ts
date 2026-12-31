import { AppError } from "../errors.ts";
import { type Call, pause } from "../net/call.ts";
import { type Lms, SESSION_COOKIE } from "../net/gateway.ts";
import { acquireLease, type Lease } from "../net/machine-lock.ts";
import type { BrowserHandle, Page } from "./browser.ts";
import { arrivedAtPortal, type LoginOptions, launchForLogin, lmsCookies, loginEntry } from "./login.ts";
import type { SecretStore } from "./secrets.ts";
import type { Sessions } from "./session.ts";
import { parseTotpSecret, TOTP_PERIOD_MS, totp } from "./totp.ts";

/**
 * - `done`：ログインできた
 * - `stopped_now`：送ったが、成功を確かめられなかった。本人が登録し直すまで使わない
 * - `not_used`：登録がない、止まっている、または画面が想定と違うため、何も送っていない
 */
export type AutoLoginResult = "done" | "stopped_now" | "not_used";
export type AutoLoginState = "off" | "ready" | "stopped";

/** 期限の近い認証コードは、届く前に切れるおそれがあるので使わない。 */
const MIN_CODE_LIFE_MS = 4_000;

/** 統合認証の画面の部品。文字は表示言語で変わるため、IDで探す。 */
const SELECTOR = {
  form: "form#login",
  id: "form#login #identifier",
  password: "form#login #password",
  submit: 'form#login button[type="submit"]',
  choosePassword: "#password-form-selector",
  chooseTotp: "#totp-form-selector",
  code: "form#totp-form input#totp",
  submitCode: 'form#totp-form button[type="submit"], form#totp-form input[type="submit"]',
  rejected: ".message.warning",
} as const;

/** 本人が登録したときだけ使う、自動ログイン（AUTH-03）。 */
export class AutoLogin {
  readonly #options: LoginOptions;
  readonly #secrets: SecretStore;
  readonly #sessions: Sessions;
  readonly #pipeName: string;
  readonly #stepMs: number;

  constructor(options: LoginOptions, secrets: SecretStore, sessions: Sessions, pipeName: string, stepMs: number) {
    this.#options = options;
    this.#secrets = secrets;
    this.#sessions = sessions;
    this.#pipeName = `${pipeName}-auto-login`;
    this.#stepMs = stepMs;
  }

  async state(): Promise<AutoLoginState> {
    const mark = await this.#secrets.get("auto_login_mark");
    if (mark === null) return "off";
    // 送信の途中で強制終了すると `sending` が残る。結果が分からないので、止まったものとして扱う。
    return mark === "ready" ? "ready" : "stopped";
  }

  /**
   * パスワードと認証コードを、それぞれ1回だけ送る（AUTH-04）。
   * 送る前なら、時間切れと取り消しで止まる。送った後は、成否が分からないまま残さないように、最後まで見届ける。
   */
  async run(lms: Lms, call: Call): Promise<AutoLoginResult> {
    if ((await this.state()) !== "ready") return "not_used";
    // 同じ認証コードを2つのプロセスが使うと、片方が拒否されて止まる。PC全体で1つだけ動かす。
    const lease = await acquireLease(this.#pipeName, 0, new AbortController().signal);
    if (!lease) throw new AppError("turn_busy");
    let codeExpiresInMs = 0;
    try {
      if ((await this.state()) !== "ready") return "not_used";
      const [id, password, secretText] = await Promise.all([
        this.#secrets.get("login_id"),
        this.#secrets.get("password"),
        this.#secrets.get("totp_secret"),
      ]);
      const secret = parseTotpSecret(secretText ?? "");
      if (!id || !password || !secret) return "not_used";
      const browser = await launchForLogin(this.#options, call, false);
      try {
        const clock = await this.#prepare(browser.page, lms, call, id, password);
        if (!clock) return "not_used";
        await this.#secrets.set("auto_login_mark", "sending");
        const cookies = await this.#send(browser, lms, secret, clock, (expiresInMs) => {
          codeExpiresInMs = expiresInMs;
        });
        if (!cookies) {
          await this.#secrets.set("auto_login_mark", "stopped");
          return "stopped_now";
        }
        this.#sessions.offer(cookies);
        await this.#secrets.set("auto_login_mark", "ready");
        return "done";
      } finally {
        await browser.close();
      }
    } finally {
      void releaseAfter(lease, codeExpiresInMs);
    }
  }

  /** 送信の直前まで進め、認証コードの計算に使う時計を返す。画面が想定と違えば null を返す。 */
  async #prepare(page: Page, lms: Lms, call: Call, id: string, password: string): Promise<(() => Date) | null> {
    page.setDefaultTimeout(this.#stepMs);
    try {
      const entry = loginEntry(this.#options.lmsOrigin);
      const response = await lms.browserStep(() => call.within(page.goto(entry, { waitUntil: "domcontentloaded" })));
      if (!(await call.within(this.#fillIn(page, id, password)))) return null;
      // 送り始めたら止めないので、結果を見届ける時間が残っているときだけ送る。
      if (call.signal.aborted) throw new AppError("cancelled");
      if (call.remainingMs() < this.#stepMs) throw new AppError("timeout");
      return clockOf(response?.headers().date);
    } catch (error) {
      if (error instanceof AppError) throw error;
      // 例外の文には入力した値が入ることがあるので、残さない（AUTH-02）。
      return null;
    }
  }

  /** IDとパスワードを入れる。送信はしない。想定した画面でなければ false を返す。 */
  async #fillIn(page: Page, id: string, password: string): Promise<boolean> {
    if (!this.#isIdp(page) || (await page.locator(SELECTOR.form).count()) !== 1) return false;
    // 1回目の「次へ」は、IDを問い合わせるだけで、送信しない。応答が届くと、ID欄が消えてパスワードを入れる段階に移る。
    // パスワード欄は初めから画面の外にあるので、それが現れるのを待っても、移ったことは分からない。
    await page.locator(SELECTOR.id).fill(id);
    await page.locator(SELECTOR.submit).click();
    await page.locator(SELECTOR.id).waitFor({ state: "hidden" });
    // エラーの画面などに移ったときも、ID欄は消える。
    if (!this.#isIdp(page) || (await page.locator(SELECTOR.password).count()) !== 1) return false;
    // パスキーを登録している人には、先にパスキーの画面が出る。
    const choosePassword = page.locator(SELECTOR.choosePassword);
    if (await choosePassword.isVisible()) await choosePassword.click();
    await page.locator(SELECTOR.password).fill(password);
    // 送る前から警告が出ていると、送った後の拒否と見分けられない。
    return this.#isIdp(page) && !(await isShown(page, SELECTOR.rejected));
  }

  /** 送信して結果を見届ける。ログインできたと確かめられなければ null を返す。 */
  async #send(
    browser: BrowserHandle,
    lms: Lms,
    secret: Buffer,
    clock: () => Date,
    onCodeUsed: (expiresInMs: number) => void,
  ): Promise<Map<string, string> | null> {
    const { page } = browser;
    try {
      await lms.browserStep(() => page.locator(SELECTOR.submit).click({ noWaitAfter: true }), true);
      if ((await this.#waitFor(page, `${SELECTOR.chooseTotp}, ${SELECTOR.code}`)) === "expected") {
        // 方法を選ぶ部品は、出ないこともあるものとして扱う（使える方法が1つだけの人など）。
        const chooseTotp = page.locator(SELECTOR.chooseTotp);
        if (await chooseTotp.isVisible()) await chooseTotp.click();
        await page.locator(SELECTOR.code).waitFor({ state: "visible" });
        await untilFreshCode(clock());
        if (!this.#isIdp(page)) return null;
        const at = clock();
        await page.locator(SELECTOR.code).fill(totp(secret, at));
        onCodeUsed(TOTP_PERIOD_MS - (at.getTime() % TOTP_PERIOD_MS));
        await lms.browserStep(() => page.locator(SELECTOR.submitCode).first().click({ noWaitAfter: true }), true);
        await this.#waitFor(page, null);
      }
      if (!this.#arrived(page)) return null;
      const cookies = await lmsCookies(browser, this.#options.lmsOrigin);
      return cookies.has(SESSION_COOKIE) ? cookies : null;
    } catch {
      // 例外の文には入力した値が入ることがあるので、残さない（AUTH-02）。
      return null;
    }
  }

  /** LMSに移る、次の部品が現れる、拒否の表示が出る、のどれかまで待つ。 */
  async #waitFor(page: Page, expected: string | null): Promise<"arrived" | "expected" | "rejected"> {
    const deadline = performance.now() + this.#stepMs;
    while (performance.now() < deadline) {
      if (this.#arrived(page)) return "arrived";
      if (expected && (await isShown(page, expected))) return "expected";
      if (await isShown(page, SELECTOR.rejected)) return "rejected";
      await pause(100);
    }
    return "rejected";
  }

  #arrived(page: Page): boolean {
    return arrivedAtPortal(page.url(), this.#options.lmsOrigin);
  }

  #isIdp(page: Page): boolean {
    return URL.parse(page.url())?.origin === this.#options.idpOrigin;
  }
}

/** 当てはまる部品が、1つでも画面に出ているか。警告は、使っていない認証の方法の分も、隠れた形で画面に入っている。 */
function isShown(page: Page, selector: string): Promise<boolean> {
  return page
    .locator(selector)
    .filter({ visible: true })
    .count()
    .then(
      (count) => count > 0,
      // 画面を移っている途中。
      () => false,
    );
}

/** 使った認証コードの期限が切れるまで、ほかのプロセスに自動ログインをさせない。 */
async function releaseAfter(lease: Lease, waitMs: number): Promise<void> {
  if (waitMs > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, waitMs).unref();
    });
  }
  await lease.release();
}

/** 認証コードは統合認証の時計で照合されるので、その応答に付いた時刻をもとにする。なければPCの時計を使う。 */
function clockOf(date: string | undefined): () => Date {
  const offset = Date.parse(date ?? "") - Date.now();
  return () => new Date(Date.now() + (Number.isNaN(offset) ? 0 : offset));
}

async function untilFreshCode(now: Date): Promise<void> {
  const left = TOTP_PERIOD_MS - (now.getTime() % TOTP_PERIOD_MS);
  if (left < MIN_CODE_LIFE_MS) await pause(left + 200);
}
