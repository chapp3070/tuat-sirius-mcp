import { AsyncEntry } from "@napi-rs/keyring";

/**
 * 資格情報ストアに置く値の名前。
 * `auto_login_mark` は自動ログインの状態（ready、sending、stopped）、`session_key` はセッションのファイルを暗号化する鍵。
 */
export const SECRET_NAMES = ["login_id", "password", "totp_secret", "auto_login_mark", "session_key"] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export interface SecretStore {
  get(name: SecretName): Promise<string | null>;
  set(name: SecretName, value: string): Promise<void>;
  /** 消したら true、もともとなければ false。 */
  delete(name: SecretName): Promise<boolean>;
}

/** OSの資格情報ストア。Windowsでは資格情報マネージャー。 */
export function osSecretStore(service: string): SecretStore {
  const entry = (name: SecretName) => new AsyncEntry(service, name);
  return {
    get: (name) => entry(name).getPassword(),
    set: (name, value) => entry(name).setPassword(value),
    delete: (name) => entry(name).deleteCredential(),
  };
}
