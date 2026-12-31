import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { osSecretStore, SECRET_NAMES } from "../../src/auth/secrets.ts";

it("本物の資格情報ストアで、保存、上書き、削除ができる（AUTH-03）", async () => {
  // 本人が登録した値に触れないように、試験だけの名前を使う。
  const store = osSecretStore(`tuat-sirius-mcp-test-${randomUUID()}`);
  try {
    for (const name of SECRET_NAMES) expect(await store.get(name)).toBeNull();
    await store.set("password", "あ".repeat(200));
    await store.set("password", "二度目の値");
    await store.set("login_id", "x999999z");
    expect(await store.get("password")).toBe("二度目の値");
    expect(await store.get("login_id")).toBe("x999999z");
  } finally {
    const removed = [];
    for (const name of SECRET_NAMES) if (await store.delete(name)) removed.push(name);
    expect(removed).toEqual(["login_id", "password"]);
  }
  expect(await store.get("password")).toBeNull();
});
