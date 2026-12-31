import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { AutoLogin } from "./auth/auto-login.ts";
import { launchInstalledBrowser } from "./auth/browser.ts";
import { Login } from "./auth/login.ts";
import { osSecretStore } from "./auth/secrets.ts";
import { Sessions } from "./auth/session.ts";
import { SessionFile } from "./auth/session-file.ts";
import { runCli } from "./cli/run-cli.ts";
import { systemTerminal } from "./cli/terminal.ts";
import { removeStaleTempDirs } from "./config/files.ts";
import { IDP_ORIGIN, LIMITS, LMS_ORIGIN, LOGIN_ASSET_HOSTS, NAME, PIPE_NAME, USER_AGENT } from "./constants.ts";
import { removeUnfinishedDownloads } from "./lms/download.ts";
import { Memory } from "./lms/memory.ts";
import { log } from "./log.ts";
import { createMcpServer } from "./mcp/server.ts";
import { pause } from "./net/call.ts";
import { createEndpoints } from "./net/endpoints.ts";
import { Gateway } from "./net/gateway.ts";
import { defaultDataDir, openExternal } from "./platform/windows.ts";
import type { AppOptions, Services } from "./services.ts";

/** 後片付けに使う時間の上限。クライアントによっては、標準入力を閉じてすぐに強制終了する。 */
const SHUTDOWN_MS = 3_000;
/** 後片付けの後も、通信などが残っていて終わらないときに、打ち切るまでの時間。 */
const LINGER_MS = 1_000;

/** 本番の値。設定ファイルや環境変数では、接続先を変えられない（SEC-01）。 */
function productionOptions(): AppOptions {
  return {
    lmsOrigin: LMS_ORIGIN,
    idpOrigin: IDP_ORIGIN,
    assetHosts: LOGIN_ASSET_HOSTS,
    pipeName: PIPE_NAME,
    userAgent: USER_AGENT,
    dataDir: defaultDataDir(NAME),
    limits: LIMITS,
    secrets: osSecretStore(NAME),
    launchBrowser: launchInstalledBrowser,
    openExternal,
  };
}

export function createServices(options: AppOptions): Services {
  const gateway = new Gateway(options);
  const endpoints = createEndpoints(options.lmsOrigin);
  const sessions = new Sessions(gateway, endpoints, new SessionFile(options.dataDir, options.secrets));
  const autoLogin = new AutoLogin(options, options.secrets, sessions, options.pipeName, options.limits.loginStepMs);
  return {
    ...options,
    gateway,
    endpoints,
    sessions,
    autoLogin,
    login: new Login(options, gateway, sessions, autoLogin),
    memory: new Memory(options.limits.cacheMs),
  };
}

/** 開いている画面と、途中のファイルを片付ける。 */
export async function shutdown(services: Services): Promise<void> {
  const cleanUp = Promise.allSettled([services.login.close(), removeUnfinishedDownloads()]).then(() =>
    removeStaleTempDirs(services.dataDir, true),
  );
  const done = new AbortController();
  await Promise.race([cleanUp, pause(SHUTDOWN_MS, done.signal)]);
  // 待ち時間のタイマーを残すと、プロセスが終わらない。
  done.abort();
}

/**
 * 残った処理がなくなるのを待って、プロセスを終える。
 * 通信の直後に process.exit を呼ぶと、24.20.0より前のNode.jsは、Windowsで異常終了する
 * （https://github.com/nodejs/node/issues/56645）。
 */
function finish(code: number): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), LINGER_MS).unref();
}

/** 標準入出力でMCPの通信をする。クライアントが標準入力を閉じたら終わる。 */
export function serve(services: Services): void {
  void removeStaleTempDirs(services.dataDir);
  serveStdio(() => createMcpServer(services), { onerror: () => log("mcp", "transport_error") });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void shutdown(services).finally(() => finish(0));
  };
  process.stdin.once("end", stop);
  process.stdin.once("close", stop);
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) process.once(signal, stop);
}

export async function main(args: readonly string[], options: AppOptions = productionOptions()): Promise<void> {
  const services = createServices(options);
  // 端末で引数を付けずに動かした人には、待ち続けずに使い方を出す。
  if (args.length === 0 && !process.stdin.isTTY) return serve(services);
  const code = await runCli(services, args, systemTerminal());
  await shutdown(services);
  finish(code);
}
