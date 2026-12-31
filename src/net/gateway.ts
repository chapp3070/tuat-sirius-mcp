import type * as z from "zod/v4";
import { AppError } from "../errors.ts";
import { type Call, pause } from "./call.ts";
import type { LmsUrl } from "./endpoints.ts";
import { acquireLease } from "./machine-lock.ts";

/** セッションを表すCookie。これが別の値に替わったら、ログインが切れたおそれがある。 */
export const SESSION_COOKIE = "SAKAI2SESSIONID";

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
/** 順番を待つのに時間を使い切ると、取れても何も読めない。最後のこの割合は読む時間に残す。 */
const RESERVE_FOR_READING = 0.25;

/** ファイルを区切って受け取る側。 */
export interface ChunkSink {
  /** 応答の頭を見て、本文を受け取るかを決める。`start` は本文が始まる位置、`version` は中身の差し替えを見分ける値。 */
  begin(head: { start: number; total: number | null; version: string | null }): Promise<boolean>;
  write(part: Uint8Array): Promise<void>;
}

/** 大学への要求を送る口。`Gateway.withTurn` の中でだけ手に入る。 */
export interface Lms {
  json<T>(url: LmsUrl, shape: z.ZodType<T>): Promise<T>;
  /** `redirectTo` を渡したときだけ、その場所への転送を1回追う。 */
  html(url: LmsUrl, redirectTo?: LmsUrl): Promise<string>;
  /**
   * ファイルを `from` の位置から1区切り分だけ読む。
   * 範囲の指定を無視して全体を返すサーバーなら、`start` が0になり、読み終えたときに true を返す。
   */
  chunk(url: LmsUrl, from: number, sink: ChunkSink): Promise<boolean>;
  /**
   * ブラウザーで画面を開く、または送信する操作に、要求の間隔と件数を当てる。
   * `committed` なら間隔だけを空け、時間切れや取り消しでは止めない。途中でやめると結果が分からなくなる送信に使う。
   */
  browserStep<T>(step: () => Promise<T>, committed?: boolean): Promise<T>;
  /** LMSの応答に付いた時刻をもとにした今の時刻。まだ応答がなければPCの時計を使う。 */
  now(): Date;
  /** PCの時計がLMSよりどれだけ進んでいるか。 */
  clockSkewMs(): number;
  /** 受け取ったCookieで、セッションが別のものに替わったか。 */
  sessionReplaced(): boolean;
}

export interface GatewayOptions {
  lmsOrigin: string;
  idpOrigin: string;
  pipeName: string;
  userAgent: string;
}

/**
 * 大学のサーバーへの、ただ1つの出口。
 * 送れるのは endpoints.ts が作ったURLへのGETだけで、同時に1件とし、間隔を空ける（LOAD-01）。
 */
export class Gateway {
  readonly options: GatewayOptions;
  #cookies = new Map<string, string>();
  #serverClock: { epochMs: number; at: number } | null = null;

  constructor(options: GatewayOptions) {
    this.options = options;
  }

  get cookies(): ReadonlyMap<string, string> {
    return this.#cookies;
  }

  useCookies(cookies: ReadonlyMap<string, string>): void {
    this.#cookies = new Map(cookies);
  }

  /** PC全体の順番を1つ取り、その間だけ要求を送れるようにする。 */
  async withTurn<T>(call: Call, use: (lms: Lms) => Promise<T>): Promise<T> {
    const waitMs = call.remainingMs() - call.limits.callMs * RESERVE_FOR_READING;
    const lease = await acquireLease(this.options.pipeName, Math.max(0, waitMs), call.signal);
    if (!lease) throw new AppError(call.signal.aborted ? "cancelled" : "turn_busy");
    try {
      return await use(this.#turn(call, lease.acquiredAt));
    } finally {
      await lease.release();
    }
  }

  #now(): number {
    if (!this.#serverClock) return Date.now();
    return this.#serverClock.epochMs + (performance.now() - this.#serverClock.at);
  }

  #turn(call: Call, acquiredAt: number): Lms {
    const { limits } = call;
    // 前の持ち主が要求の途中で強制終了されたかもしれないので、順番を取った直後も間隔を空ける。
    let lastEnd = acquiredAt;
    let queue: Promise<unknown> = Promise.resolve();
    let replaced = false;

    /**
     * 前の応答を受け取り終えてから、間隔を空けて次を始める。
     * 開始から数えると、接続の確立にかかった分だけ、サーバーに届く間隔が縮むことがある。
     */
    const paced = <T>(step: () => Promise<T>, committed = false): Promise<T> => {
      const run = async () => {
        const waitMs = lastEnd + limits.intervalMs - performance.now();
        if (committed) {
          await pause(waitMs);
        } else {
          await call.sleep(waitMs);
          call.countRequest();
        }
        try {
          return await step();
        } finally {
          lastEnd = performance.now();
        }
      };
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    };

    const send = async (url: LmsUrl, headers: Record<string, string>, signal: AbortSignal): Promise<Response> => {
      const response = await fetch(url, {
        headers: {
          "user-agent": this.options.userAgent,
          cookie: [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; "),
          ...headers,
        },
        redirect: "manual",
        signal,
      });
      if (this.#receive(response)) replaced = true;
      return response;
    };

    /**
     * 1件の要求を送り、`read` で応答を読み終えるところまでを行う。
     * 混雑を表す応答なら、示された時間だけ待って送り直す（LOAD-05）。
     */
    const request = async <T>(
      url: LmsUrl,
      headers: Record<string, string>,
      read: (response: Response) => Promise<T>,
    ): Promise<T> => {
      for (let attempt = 1; ; attempt += 1) {
        const result = await paced(async () => {
          const expired = AbortSignal.timeout(Math.max(1, Math.ceil(call.remainingMs())));
          let response: Response | null = null;
          try {
            response = await send(url, headers, AbortSignal.any([call.signal, expired]));
            if (response.status === 429 || response.status === 503) {
              return { waitMs: retryAfterMs(response, this.#now()) ?? limits.intervalMs * 2 ** attempt };
            }
            return { value: await read(response) };
          } catch (error) {
            if (error instanceof AppError) throw error;
            // 例外の文にはURLなどが入るので、捨てる。
            throw new AppError(call.signal.aborted ? "cancelled" : expired.aborted ? "timeout" : "lms_unreachable");
          } finally {
            // 読まなかった本文を捨てる。読み終えていれば何も起きない。
            if (response && !response.bodyUsed) await response.body?.cancel().catch(() => undefined);
          }
        });
        if ("value" in result) return result.value as T;
        const waitMs = result.waitMs ?? 0;
        if (attempt >= MAX_ATTEMPTS || waitMs >= call.remainingMs()) {
          throw new AppError("lms_busy", Math.max(1, Math.ceil(waitMs / 1000)));
        }
        await call.sleep(waitMs);
      }
    };

    return {
      json: (url, shape) =>
        request(url, { accept: "application/json" }, async (response) => {
          this.#rejectUnusable(response, url);
          const parsed = shape.safeParse(parseJson(await readText(response)));
          if (!parsed.success) throw new AppError("unexpected_format");
          return parsed.data;
        }),
      html: async (url, redirectTo) => {
        const accept = { accept: "text/html" };
        const body = await request(url, accept, async (response) => {
          const location = response.headers.get("location");
          if (redirectTo && location && URL.parse(location, url.href)?.href === redirectTo.href) return null;
          this.#rejectUnusable(response, url);
          return readText(response);
        });
        if (body !== null || !redirectTo) return body ?? "";
        return request(redirectTo, accept, async (response) => {
          this.#rejectUnusable(response, redirectTo);
          return readText(response);
        });
      },
      chunk: (url, from, sink) => {
        const range = `bytes=${from}-${from + limits.chunkBytes - 1}`;
        return request(url, { range, "accept-encoding": "identity" }, async (response) => {
          const version = response.headers.get("etag") ?? response.headers.get("last-modified");
          const [, first, size] =
            /^bytes (?:(\d+)-\d+|\*)\/(\d+)$/.exec(response.headers.get("content-range") ?? "") ?? [];
          if (response.status === 416 && size !== undefined) {
            // 0バイトのファイルや、ちょうど読み終えた位置を指定したとき。
            await sink.begin({ start: Number(size), total: Number(size), version });
            return false;
          }
          this.#rejectUnusable(response, url);
          const whole = response.status === 200;
          if (!whole && (Number(first) !== from || size === undefined)) throw new AppError("unexpected_format");
          if (!(await sink.begin({ start: whole ? 0 : from, total: whole ? null : Number(size), version })))
            return false;
          for await (const part of response.body ?? []) await sink.write(part);
          return whole;
        });
      },
      browserStep: (step, committed) => paced(step, committed),
      now: () => new Date(this.#now()),
      clockSkewMs: () => Date.now() - this.#now(),
      sessionReplaced: () => replaced,
    };
  }

  /** 応答の時刻とCookieを控える。セッションが別のものに替わったら true を返す。 */
  #receive(response: Response): boolean {
    const date = Date.parse(response.headers.get("date") ?? "");
    if (!Number.isNaN(date)) this.#serverClock = { epochMs: date, at: performance.now() };
    let replaced = false;
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^\s*([^=;\s]+)=([^;]*)/.exec(line) ?? [];
      if (!name || value === undefined) continue;
      if (name === SESSION_COOKIE && this.#cookies.has(name) && this.#cookies.get(name) !== value) {
        // 切れたセッションの代わりに発行された、ログインしていないセッション。手元の値は替えない。
        replaced = true;
        continue;
      }
      this.#cookies.set(name, value);
    }
    return replaced;
  }

  #rejectUnusable(response: Response, from: URL): void {
    if (response.status === 200 || response.status === 206) return;
    if (response.status >= 300 && response.status < 400) throw new AppError(this.#classifyRedirect(response, from));
    if (response.status === 401 || response.status === 403) throw new AppError("forbidden");
    if (response.status === 404) throw new AppError("not_found");
    throw new AppError(response.status >= 500 ? "lms_error" : "unexpected_format");
  }

  /** 転送先には接続しない。行き先から、何が起きたかだけを判断する（SEC-01）。 */
  #classifyRedirect(response: Response, from: URL): "login_required" | "consent_required" | "unexpected_format" {
    const to = URL.parse(response.headers.get("location") ?? "", from.href);
    if (to?.origin === new URL(this.options.idpOrigin).origin) return "login_required";
    if (to?.origin !== from.origin) return "unexpected_format";
    if (/^\/(?:sakai-login-tool|portal\/(?:login|relogin|xlogin))(?:\/|$)/.test(to.pathname)) return "login_required";
    if (/^\/access\/(?:require|accept)$/.test(to.pathname)) return "consent_required";
    return "unexpected_format";
  }
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // 例外の文には本文の先頭が入るので、捨てる。
    throw new AppError("unexpected_format");
  }
}

async function readText(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.byteLength;
    if (size > MAX_BODY_BYTES) throw new AppError("unexpected_format");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

function retryAfterMs(response: Response, now: number): number | null {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
