import * as z from "zod/v4";
import type { Config } from "../config/config.ts";
import { AppError } from "../errors.ts";
import type { Endpoints } from "../net/endpoints.ts";
import { type Gateway, type Lms, SESSION_COOKIE } from "../net/gateway.ts";
import type { Identity } from "../privacy/redact.ts";
import type { SessionFile } from "./session-file.ts";

const sessionShape = z.object({ userId: z.string().nullish(), userEid: z.string().nullish() });
const userShape = z.object({
  id: z.string(),
  eid: z.string().nullish(),
  displayId: z.string().nullish(),
  displayName: z.string().min(1),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  sortName: z.string().nullish(),
});

export interface ActiveSession {
  /** ログインごとに増える番号。前のログインで読んだ控えを、別の人のものと混ぜないために使う。 */
  readonly epoch: number;
  readonly identity: Identity;
}

interface Current {
  epoch: number;
  identity: Identity | null;
  /** 保存したファイルの印。まだ保存していなければ null。 */
  stamp: string | null;
}

/** 閲覧に使うログインのセッション。 */
export class Sessions {
  readonly #gateway: Gateway;
  readonly #endpoints: Endpoints;
  readonly #file: SessionFile;
  #current: Current | null = null;
  #epoch = 0;

  constructor(gateway: Gateway, endpoints: Endpoints, file: SessionFile) {
    this.#gateway = gateway;
    this.#endpoints = endpoints;
    this.#file = file;
  }

  /**
   * セッションが有効かをLMSに確かめる。大学を読むMCPツールは、呼ばれるたびにここを通る（AUTH-05）。
   * 伏せる対象の氏名と番号を読めないときは、何も返せないのでエラーにする（PRIV-05）。
   */
  async require(lms: Lms, config: Config): Promise<ActiveSession> {
    await this.#followFile(config);
    for (;;) {
      const current = this.#current;
      if (!current) throw new AppError("login_required");
      const found = await this.#ask(lms);
      // 確かめている間にログイン画面が終わり、新しいセッションに替わっていることがある。
      if (this.#current !== current) continue;
      if (!found) {
        await this.#discardExpired(config);
        continue;
      }
      try {
        return await this.#accept(current, found, lms, config);
      } catch (error) {
        // 確かめた直後に切れると、本人の情報を読めない。
        if (error instanceof AppError && error.code === "unexpected_format") await this.recheck(lms);
        throw error;
      }
    }
  }

  /** ログインしているかだけを確かめる。接続できないなどの失敗は、そのまま投げる。 */
  async isActive(lms: Lms, config: Config): Promise<boolean> {
    try {
      await this.require(lms, config);
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "login_required") return false;
      throw error;
    }
  }

  /** いま使っているセッションが、PCに保存してあるか。 */
  isSaved(): boolean {
    return this.#current !== null && this.#current.stamp !== null;
  }

  /** 途中で切れていないかを、もう一度確かめる。0件や想定外の応答を、そのまま信じないために使う。 */
  async recheck(lms: Lms): Promise<void> {
    const current = this.#current;
    if (await this.#ask(lms)) return;
    if (this.#current === current) this.#forget();
    throw new AppError("login_required");
  }

  /** ログイン画面で受け取ったCookieを使い始める。有効かどうかは次の `require` で確かめる。 */
  offer(cookies: ReadonlyMap<string, string>): void {
    this.#gateway.useCookies(cookies);
    this.#epoch += 1;
    this.#current = { epoch: this.#epoch, identity: null, stamp: null };
  }

  /** 手元と保存したファイルの両方を消す。大学側のログアウトは行わない（AUTH-07）。 */
  async clear(): Promise<boolean> {
    this.#forget();
    return this.#file.remove();
  }

  async #ask(lms: Lms): Promise<{ userId: string; userEid: string | null } | null> {
    if (!this.#gateway.cookies.has(SESSION_COOKIE)) return null;
    const { userId, userEid } = await lms.json(this.#endpoints.session(), sessionShape);
    return userId ? { userId, userEid: userEid ?? null } : null;
  }

  async #accept(
    current: Current,
    found: { userId: string; userEid: string | null },
    lms: Lms,
    config: Config,
  ): Promise<ActiveSession> {
    if (!current.identity) {
      const user = await lms.json(this.#endpoints.user(), userShape);
      if (user.id !== found.userId) throw new AppError("unexpected_format");
      const present = (values: (string | null | undefined)[]) => values.filter((value) => !!value) as string[];
      const { firstName, lastName } = user;
      current.identity = {
        names: present([
          user.displayName,
          user.sortName,
          firstName && lastName ? `${lastName} ${firstName}` : lastName,
        ]),
        ids: present([found.userEid, user.eid, user.displayId]),
      };
    }
    if (config.saveSession && current.stamp === null) {
      current.stamp = await this.#file.write(this.#gateway.cookies).catch(() => null);
    }
    return { epoch: current.epoch, identity: current.identity };
  }

  /** ほかのプロセスでのログインやログアウトを、保存したファイルから取り込む。 */
  async #followFile(config: Config): Promise<void> {
    if (!config.saveSession) return;
    const saved = await this.#file.read();
    if (!saved) {
      // 保存したはずのファイルがない。本人が logout か forget を使った。
      if (this.#current && this.#current.stamp !== null) this.#forget();
      return;
    }
    const unsavedLogin = this.#current !== null && this.#current.stamp === null;
    if (unsavedLogin || this.#current?.stamp === saved.stamp) return;
    this.offer(saved.cookies);
    if (this.#current) (this.#current as Current).stamp = saved.stamp;
  }

  /** 切れたセッションを捨てる。ほかのプロセスが新しいものを書いていれば、それに切り替える。 */
  async #discardExpired(config: Config): Promise<void> {
    const expired = this.#current?.stamp ?? null;
    this.#forget();
    if (!config.saveSession) return;
    const saved = await this.#file.read();
    if (saved && saved.stamp !== expired) await this.#followFile(config);
    else await this.#file.remove();
  }

  #forget(): void {
    this.#current = null;
    this.#gateway.useCookies(new Map());
  }
}
