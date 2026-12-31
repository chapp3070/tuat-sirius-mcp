import { randomBytes } from "node:crypto";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionFile } from "../../src/auth/session-file.ts";
import { CONFIG_FILE, type Config, loadConfig, saveConfig } from "../../src/config/config.ts";
import { makeTempDir, removeStaleTempDirs } from "../../src/config/files.ts";
import { INITIAL_KINDS } from "../../src/privacy/policy.ts";
import { memorySecrets, tempDir } from "../support/app.ts";

let dir: string;
beforeEach(async () => {
  dir = await tempDir();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const config: Config = {
  version: 1,
  agreedAt: "2099-04-01T00:00:00.000Z",
  saveSession: true,
  materialsDir: null,
  kinds: { ...INITIAL_KINDS },
  courses: { A: { name: "科目", body: true, materials: false } },
};

describe("設定ファイル", () => {
  it("書いた設定を読める。途中のファイルは残らない", async () => {
    await saveConfig(dir, config);
    expect(await loadConfig(dir)).toEqual(config);
    expect(await readdir(dir)).toEqual([CONFIG_FILE]);
  });

  it("ないときと、読めないときを区別する", async () => {
    await expect(loadConfig(dir)).rejects.toThrow("setup_required");
    const broken = [
      "",
      "{",
      "null",
      "{}",
      JSON.stringify({ ...config, version: 2 }),
      JSON.stringify({ ...config, extra: 1 }),
      JSON.stringify({ ...config, materialsDir: "relative" }),
      JSON.stringify({ ...config, kinds: { ...config.kinds, own_name: "yes" } }),
      JSON.stringify({ ...config, courses: { A: { name: "x", body: true } } }),
    ];
    for (const text of broken) {
      await writeFile(path.join(dir, CONFIG_FILE), text);
      await expect(loadConfig(dir), text).rejects.toThrow("config_broken");
    }
  });

  it("書かれていない種類は、渡さないものとして扱う", async () => {
    const { course_name: _, ...rest } = config.kinds;
    await writeFile(path.join(dir, CONFIG_FILE), JSON.stringify({ ...config, kinds: rest }));
    expect((await loadConfig(dir)).kinds.course_name).toBe(false);
  });
});

describe("保存したセッション（AUTH-06）", () => {
  const cookies = new Map([["SAKAI2SESSIONID", "MARK-COOKIE-VALUE"]]);

  it("暗号化して書き、同じ鍵で読める", async () => {
    const secrets = memorySecrets();
    const file = new SessionFile(dir, secrets);
    const stamp = await file.write(cookies);
    expect(await file.read()).toEqual({ cookies, stamp });
    const bytes = await readFile(path.join(dir, "session.bin"));
    expect(bytes.includes("MARK")).toBe(false);
    expect(bytes.includes("SAKAI")).toBe(false);
    expect(await file.write(cookies)).not.toBe(stamp);
    expect(await file.remove()).toBe(true);
    expect(await file.remove()).toBe(false);
    expect(await file.read()).toBeNull();
  });

  it("書き換えられたファイルや、別の鍵で書かれたファイルは読まない", async () => {
    const secrets = memorySecrets();
    const file = new SessionFile(dir, secrets);
    await file.write(cookies);
    const target = path.join(dir, "session.bin");
    const good = await readFile(target);
    for (const at of [0, 15, good.length - 1]) {
      const bad = Buffer.from(good);
      bad.writeUInt8(bad.readUInt8(at) ^ 1, at);
      await writeFile(target, bad);
      expect(await file.read()).toBeNull();
    }
    for (const short of [Buffer.alloc(0), good.subarray(0, 20)]) {
      await writeFile(target, short);
      expect(await file.read()).toBeNull();
    }
    await writeFile(target, good);
    expect(await file.read()).not.toBeNull();
    await secrets.set("session_key", randomBytes(32).toString("base64"));
    expect(await file.read()).toBeNull();
  });
});

it("強制終了で残った一時フォルダーだけを消す（COMPAT-04、OPS-01）", async () => {
  const own = await makeTempDir(dir);
  const root = path.dirname(own);
  await writeFile(path.join(own, "x"), "");
  // 動いているはずのないプロセスの番号と、関係のない名前。
  for (const name of ["4294967", "junk"]) await rm(path.join(root, name), { force: true });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.join(root, "4294967", "profile"), { recursive: true });
  await removeStaleTempDirs(dir);
  expect(await readdir(root)).toEqual([String(process.pid)]);
  await removeStaleTempDirs(dir, true);
  expect(await readdir(root)).toEqual([]);
});
