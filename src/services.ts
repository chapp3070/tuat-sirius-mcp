import type { AutoLogin } from "./auth/auto-login.ts";
import type { BrowserLauncher } from "./auth/browser.ts";
import type { Login } from "./auth/login.ts";
import type { SecretStore } from "./auth/secrets.ts";
import type { Sessions } from "./auth/session.ts";
import type { Limits } from "./constants.ts";
import type { Memory } from "./lms/memory.ts";
import type { Endpoints } from "./net/endpoints.ts";
import type { Gateway } from "./net/gateway.ts";

/** 環境によって変わるもの。本番の値は app.ts で決まり、試験では模擬サーバーの値を渡す。 */
export interface AppOptions {
  lmsOrigin: string;
  idpOrigin: string;
  /** 統合認証のログイン画面が読み込む部品の接続先。 */
  assetHosts: readonly string[];
  pipeName: string;
  userAgent: string;
  dataDir: string;
  limits: Limits;
  secrets: SecretStore;
  launchBrowser: BrowserLauncher;
  openExternal(url: string): Promise<void>;
}

/** MCPツールと設定コマンドが共に使う部品。 */
export interface Services extends AppOptions {
  readonly endpoints: Endpoints;
  readonly gateway: Gateway;
  readonly sessions: Sessions;
  readonly autoLogin: AutoLogin;
  readonly login: Login;
  readonly memory: Memory;
}
