import { readFileSync, writeFileSync } from "node:fs";
import type { SecretStore } from "../../src/auth/secrets.ts";

/** 複数のプロセスで同じ値を使う試験のための、ファイルに置く資格情報ストアの代わり。 */
export function fileSecrets(file: string): SecretStore {
  const load = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  };
  const save = (values: Record<string, string>) => writeFileSync(file, JSON.stringify(values));
  return {
    get: async (name) => load()[name] ?? null,
    set: async (name, value) => save({ ...load(), [name]: value }),
    delete: async (name) => {
      const { [name]: old, ...rest } = load();
      save(rest);
      return old !== undefined;
    },
  };
}
