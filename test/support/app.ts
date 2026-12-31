import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { vi } from "vitest";
import { createServices, shutdown } from "../../src/app.ts";
import type { BrowserLauncher } from "../../src/auth/browser.ts";
import type { SecretStore } from "../../src/auth/secrets.ts";
import { type Config, saveConfig } from "../../src/config/config.ts";
import type { Limits } from "../../src/constants.ts";
import { AppError } from "../../src/errors.ts";
import type { Envelope } from "../../src/mcp/envelope.ts";
import { createMcpServer } from "../../src/mcp/server.ts";
import { INITIAL_KINDS } from "../../src/privacy/policy.ts";
import type { AppOptions, Services } from "../../src/services.ts";
import { MockServer } from "../mock/server.ts";
import type { World } from "../mock/world.ts";
import { FAST, pipeName } from "./limits.ts";

export function memorySecrets(initial: Record<string, string> = {}): SecretStore & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: async (name) => values.get(name) ?? null,
    set: async (name, value) => void values.set(name, value),
    delete: async (name) => values.delete(name),
  };
}

export const noBrowser: BrowserLauncher = async () => {
  throw new AppError("browser_missing");
};

export interface Reply {
  isError: boolean;
  envelope: Envelope;
  /** 応答の全体。目印の文字がどこかに出ていないかを調べるために使う。 */
  raw: string;
}

// biome-ignore lint/suspicious/noExplicitAny: 応答の中身はツールごとに違い、試験で1つずつ確かめる。
export type Data = any;

export interface TestApp {
  mock: MockServer;
  services: Services;
  options: AppOptions;
  client: Client;
  dataDir: string;
  materialsDir: string;
  /** ふだんのブラウザーで開くよう頼んだURL。 */
  opened: string[];
  /** 標準エラーに書かれたもの。 */
  stderr(): string;
  configure(change: Partial<Config>): Promise<void>;
  /** ログインの画面を通さずに、ログイン済みにする。 */
  signIn(): void;
  call(name: string, args?: Record<string, unknown>): Promise<Reply>;
  /** 失敗しないはずの呼び出し。`data` を返す。 */
  data(name: string, args?: Record<string, unknown>): Promise<Data>;
  close(): Promise<void>;
}

/** ユーザー名に日本語や空白が入ったPCでも動くことを確かめるため、フォルダーの名前にも入れる。 */
export async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "tuat-sirius-mcp 一時 (仮) "));
}

export async function startApp(
  world: World,
  extra: { limits?: Partial<Limits>; options?: Partial<AppOptions>; config?: Partial<Config> | null } = {},
): Promise<TestApp> {
  const mock = await MockServer.start(world);
  const base = await tempDir();
  const dataDir = path.join(base, "data");
  const materialsDir = path.join(base, "materials");
  await mkdir(dataDir);
  await mkdir(materialsDir);
  const opened: string[] = [];
  let stderr = "";
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += chunk;
    return true;
  });
  const options: AppOptions = {
    lmsOrigin: mock.lmsOrigin,
    idpOrigin: mock.idpOrigin,
    assetHosts: [],
    pipeName: pipeName(),
    userAgent: "tuat-sirius-mcp/test",
    dataDir,
    limits: { ...FAST, ...extra.limits },
    secrets: memorySecrets(),
    launchBrowser: noBrowser,
    openExternal: async (url) => void opened.push(url),
    ...extra.options,
  };
  const services = createServices(options);
  let config: Config = {
    version: 1,
    agreedAt: "2099-04-01T00:00:00.000Z",
    saveSession: false,
    materialsDir,
    kinds: { ...INITIAL_KINDS },
    courses: {},
  };
  const configure = async (change: Partial<Config>) => {
    config = { ...config, ...change };
    await saveConfig(dataDir, config);
  };
  if (extra.config !== null) await configure(extra.config ?? {});

  const client = new Client({ name: "test", version: randomUUID() });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(services).connect(serverSide);
  await client.connect(clientSide);
  // 出力の形式を先に読むと、クライアントが応答を形式に照らして確かめるようになる（TOOL-01）。
  await client.listTools();

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
    const result = await client.callTool({ name, arguments: args });
    const envelope = result.structuredContent as unknown as Envelope;
    const [text] = result.content as { type: string; text: string }[];
    if (envelope && text?.text !== JSON.stringify(envelope)) throw new Error("文字と構造化した結果が違います");
    return { isError: result.isError === true, envelope, raw: JSON.stringify(result) };
  };
  return {
    mock,
    services,
    options,
    client,
    dataDir,
    materialsDir,
    opened,
    stderr: () => stderr,
    configure,
    signIn: () => services.sessions.offer(mock.login()),
    call,
    data: async (name, args) => {
      const { envelope, raw } = await call(name, args);
      if (!envelope?.data) throw new Error(`${name} が失敗しました：${raw}`);
      return envelope.data;
    },
    close: async () => {
      await client.close();
      await shutdown(services);
      await mock.close();
      spy.mockRestore();
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
