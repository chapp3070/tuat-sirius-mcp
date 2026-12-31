import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SessionFile } from "../../src/auth/session-file.ts";
import { type Config, saveConfig } from "../../src/config/config.ts";
import type { Limits } from "../../src/constants.ts";
import { INITIAL_KINDS } from "../../src/privacy/policy.ts";
import { MockServer } from "../mock/server.ts";
import type { World } from "../mock/world.ts";
import { tempDir } from "./app.ts";
import { fileSecrets } from "./file-secrets.ts";
import { FAST, pipeName } from "./limits.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
export const MAIN = path.join(root, "dist", "main.js");
const SERVE = path.join(root, "test", "support", "serve.ts");
/** 24.0.0などの古い版は、試験用の .ts を直接動かすと、標準エラー出力に警告を出す。 */
export const NO_WARNING = "--disable-warning=ExperimentalWarning";

/** 動かすのに要るものだけを渡し、手元の環境変数に結果が左右されないようにする。 */
export function cleanEnv(localAppData: string, extra: Record<string, string> = {}): Record<string, string> {
  const { SystemRoot = "C:\\Windows", TEMP = "", USERPROFILE = "" } = process.env;
  return { SystemRoot, TEMP, USERPROFILE, PATH: "", LOCALAPPDATA: localAppData, ...extra };
}

/** 標準入出力をつないだ子プロセス。 */
export class Child {
  readonly process: ChildProcess;
  stdout = "";
  stderr = "";
  readonly exited: Promise<number | null>;

  constructor(args: string[], env: Record<string, string>) {
    this.process = spawn(process.execPath, args, { env, stdio: "pipe", windowsHide: true });
    this.process.stdout?.on("data", (chunk) => {
      this.stdout += chunk;
    });
    this.process.stderr?.on("data", (chunk) => {
      this.stderr += chunk;
    });
    this.exited = new Promise((resolve) => this.process.once("close", resolve));
  }

  send(message: object): void {
    this.process.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  // biome-ignore lint/suspicious/noExplicitAny: 応答の中身は試験ごとに違う。
  messages(): any[] {
    return this.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  /** `id` の要求への応答を待つ。 */
  // biome-ignore lint/suspicious/noExplicitAny: 応答の中身は試験ごとに違う。
  async reply(id: number, timeoutMs = 15_000): Promise<any> {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const complete = this.stdout.slice(0, this.stdout.lastIndexOf("\n") + 1);
      for (const line of complete.split("\n").filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.id === id) return message;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`応答がありません：${id}\n${this.stderr}`);
  }

  /** 2025年の版の手順で、通信を始める。 */
  async initialize(protocolVersion = "2025-11-25"): Promise<string> {
    const clientInfo = { name: "test", version: "1" };
    this.send({ id: 0, method: "initialize", params: { protocolVersion, capabilities: {}, clientInfo } });
    const { result } = await this.reply(0);
    this.send({ method: "notifications/initialized" });
    return result.protocolVersion;
  }

  call(id: number, name: string, args: object = {}): void {
    this.send({ id, method: "tools/call", params: { name, arguments: args } });
  }

  end(): void {
    this.process.stdin?.end();
  }

  kill(): void {
    this.process.kill("SIGKILL");
  }
}

/** ログイン済みの模擬サーバーと、それにつなぐ子プロセスの用意。 */
export async function startWorld(
  world: World,
  { limits = {} as Partial<Limits>, config = {} as Partial<Config> } = {},
) {
  const mock = await MockServer.start(world);
  const base = await tempDir();
  const dataDir = path.join(base, "data");
  const materialsDir = path.join(base, "materials");
  await mkdir(dataDir);
  await mkdir(materialsDir);
  await saveConfig(dataDir, {
    version: 1,
    agreedAt: "2099-04-01T00:00:00.000Z",
    saveSession: true,
    materialsDir,
    kinds: { ...INITIAL_KINDS },
    courses: {},
    ...config,
  });
  const secretsFile = path.join(base, "secrets.json");
  const cookies = mock.login();
  await new SessionFile(dataDir, fileSecrets(secretsFile)).write(cookies);
  const options = {
    lmsOrigin: mock.lmsOrigin,
    idpOrigin: mock.idpOrigin,
    pipeName: pipeName(),
    dataDir,
    limits: { ...FAST, ...limits },
    secretsFile,
  };
  const children: Child[] = [];
  const argsFor = (...args: string[]) => [NO_WARNING, SERVE, JSON.stringify(options), ...args];
  return {
    mock,
    dataDir,
    materialsDir,
    secretsFile,
    cookies,
    argsFor,
    env: cleanEnv(base),
    start: (...args: string[]): Child => {
      const child = new Child(argsFor(...args), cleanEnv(base));
      children.push(child);
      return child;
    },
    close: async () => {
      for (const child of children) child.kill();
      await Promise.all(children.map((child) => child.exited));
      await mock.close();
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
export type ProcessWorld = Awaited<ReturnType<typeof startWorld>>;
