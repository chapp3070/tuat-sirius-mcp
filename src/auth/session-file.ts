import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import * as z from "zod/v4";
import { exists, writeAtomic } from "../config/files.ts";
import type { SecretStore } from "./secrets.ts";

const ALGORITHM = "aes-256-gcm";
const CONTEXT = Buffer.from("tuat-sirius-mcp session 1");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const OPTIONS = { authTagLength: TAG_BYTES };
const cookieList = z.array(z.tuple([z.string(), z.string()]));

export const SESSION_FILE = "session.bin";

export interface SavedSession {
  cookies: Map<string, string>;
  /** 書くたびに変わる値。ほかのプロセスが書き直したことを見分ける。 */
  stamp: string;
}

/** ログインのセッションを暗号化してPCに残す（AUTH-06）。鍵はOSの資格情報ストアに置く。 */
export class SessionFile {
  readonly #path: string;
  readonly #secrets: SecretStore;

  constructor(dataDir: string, secrets: SecretStore) {
    this.#path = path.join(dataDir, SESSION_FILE);
    this.#secrets = secrets;
  }

  /** 読めないファイルや、書き換えられたファイルは、ないものとして扱う。 */
  async read(): Promise<SavedSession | null> {
    const data = await readFile(this.#path).catch(() => null);
    const key = data ? await this.#secrets.get("session_key") : null;
    if (!data || !key) return null;
    try {
      const iv = data.subarray(0, IV_BYTES);
      const decipher = createDecipheriv(ALGORITHM, Buffer.from(key, "base64"), iv, OPTIONS).setAAD(CONTEXT);
      decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      const plain = Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
      return { cookies: new Map(cookieList.parse(JSON.parse(plain.toString("utf8")))), stamp: iv.toString("hex") };
    } catch {
      return null;
    }
  }

  async write(cookies: ReadonlyMap<string, string>): Promise<string> {
    let key = await this.#secrets.get("session_key");
    if (!key) {
      key = randomBytes(32).toString("base64");
      await this.#secrets.set("session_key", key);
    }
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, Buffer.from(key, "base64"), iv, OPTIONS).setAAD(CONTEXT);
    const body = Buffer.concat([cipher.update(JSON.stringify([...cookies]), "utf8"), cipher.final()]);
    await writeAtomic(this.#path, Buffer.concat([iv, cipher.getAuthTag(), body]));
    return iv.toString("hex");
  }

  /** 消したら true。 */
  async remove(): Promise<boolean> {
    const found = await exists(this.#path);
    await rm(this.#path, { force: true });
    return found;
  }
}
