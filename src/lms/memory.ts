import { randomBytes } from "node:crypto";
import { AppError } from "../errors.ts";

/** LMSから読んだ時点。 */
export interface Stamp {
  /** 応答に書く、LMSの時計での日時。 */
  readonly fetchedAt: Date;
  /** 使い回すのをやめる時刻（performance.now()）。 */
  readonly expiresAt: number;
}

/** いくつかの控えから作った結果は、一番古いものに合わせる。 */
export const older = (a: Stamp, b: Stamp): Stamp => (a.expiresAt <= b.expiresAt ? a : b);

export interface Remembered<T> {
  value: T;
  stamp: Stamp;
}

interface Entry {
  epoch: number;
  expiresAt: number;
  value: unknown;
}

/**
 * 読んだ一覧を、決めた時間だけメモリーに置く（LOAD-04）。PCには書かない。
 * ログインし直すと番号（epoch）が変わり、前のログインで読んだものは使われなくなる。
 */
export class Memory {
  readonly #cacheMs: number;
  readonly #entries = new Map<string, Entry>();

  constructor(cacheMs: number) {
    this.#cacheMs = cacheMs;
  }

  /** これから読むものに付ける時点。読む前に作り、実際より新しく見せない。 */
  stamp(now: Date): Stamp {
    return { fetchedAt: now, expiresAt: performance.now() + this.#cacheMs };
  }

  get<T>(key: string, epoch: number): T | null {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (entry.epoch === epoch && performance.now() < entry.expiresAt) return entry.value as T;
    this.#entries.delete(key);
    return null;
  }

  /** `expiresAt` に無限大を渡すと、ログインし直すまで置く。 */
  set(key: string, epoch: number, value: unknown, expiresAt: number): void {
    for (const [name, entry] of this.#entries) {
      if (entry.epoch !== epoch || performance.now() >= entry.expiresAt) this.#entries.delete(name);
    }
    this.#entries.set(key, { epoch, expiresAt, value });
  }

  delete(key: string): void {
    this.#entries.delete(key);
  }

  async remember<T>(key: string, epoch: number, now: () => Date, read: () => Promise<T>): Promise<Remembered<T>> {
    const known = this.get<Remembered<T>>(key, epoch);
    if (known) return known;
    const stamp = this.stamp(now());
    const entry = { value: await read(), stamp };
    this.set(key, epoch, entry, stamp.expiresAt);
    return entry;
  }

  /** 推測されない短い名前。続きの値や教材のIDに使う。 */
  static newId(): string {
    return randomBytes(9).toString("base64url");
  }
}

/** 続きを取る値は「控えのID.位置」。同じ値で呼べば、同じ位置から返す（COM-03）。 */
export function parseCursor(cursor: string): { id: string; offset: number } {
  const match = /^([A-Za-z0-9_-]{12})\.(\d{1,7})$/.exec(cursor);
  if (!match?.[1]) throw new AppError("cursor_expired");
  return { id: match[1], offset: Number(match[2]) };
}
