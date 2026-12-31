import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { AppError } from "../errors.ts";
import { pause } from "../net/call.ts";

export type { Page } from "playwright-core";

export interface BrowserRequest {
  /** 画面を開いてよいホスト。 */
  pageHosts: readonly string[];
  /** 画面の部品だけを読み込んでよいホスト。どちらにもない相手には、転送されても接続しない。 */
  assetHosts: readonly string[];
  /** 画面を表示するか。 */
  visible: boolean;
  /** 一時的なプロファイルを置くフォルダー。 */
  tempDir: string;
  /** 起動し終えるのを待つ時間。 */
  timeoutMs: number;
}

export interface BrowserHandle {
  readonly page: Page;
  readonly context: BrowserContext;
  /** 本人が窓を閉じた、またはブラウザーが終了したときに呼ばれる。 */
  onClosed(callback: () => void): void;
  /** 例外を投げない。 */
  close(): Promise<void>;
}

/**
 * 閉じ終わるのを待つ時間の上限。
 * 窓はすぐ消えるが、一時的なプロファイルの削除は、ブラウザーの子プロセスがファイルを放すまで長くかかることがある。
 * 残りは裏で続き、消し切れなくても、本ツールの終了時と次の起動時に消える。
 */
const CLOSE_MS = 2_000;

export type BrowserLauncher = (request: BrowserRequest) => Promise<BrowserHandle>;

/** PCにあるEdge、なければChromeを、専用の一時的なプロファイルで動かす（COMPAT-04）。 */
export const launchInstalledBrowser: BrowserLauncher = async (request) => {
  const deadline = performance.now() + request.timeoutMs;
  for (const channel of ["msedge", "chrome"]) {
    const browser = await launch(channel, request, deadline - performance.now()).catch(() => null);
    if (browser) {
      try {
        return await prepare(browser, request);
      } catch (error) {
        await browser.close().catch(() => undefined);
        throw error;
      }
    }
    if (performance.now() >= deadline) throw new AppError("timeout");
  }
  throw new AppError("browser_missing");
};

async function launch(channel: string, request: BrowserRequest, timeoutMs: number): Promise<Browser> {
  // Playwrightは一時フォルダーを環境変数から決める。起動の間だけ、本ツールのフォルダーに向ける。
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  Object.assign(process.env, { TEMP: request.tempDir, TMP: request.tempDir });
  try {
    return await chromium.launch({
      channel,
      headless: !request.visible,
      timeout: Math.max(1, timeoutMs),
      // 指定しないと、画面の処理をPCのほかの部分から切り離す保護を外して起動する。
      chromiumSandbox: true,
      args: [
        // 許可したホスト以外は名前を引けないようにする。転送やWebSocket、ブラウザー自身の通信にも効く（SEC-01）。
        `--host-resolver-rules=${["MAP * ~NOTFOUND", ...allowedHosts(request).map((host) => `EXCLUDE ${host}`)].join(" , ")}`,
        // プロキシを通すと、名前の解決がプロキシの側で行われ、上の制限が効かない。
        "--no-proxy-server",
        // WebRTCは名前を引かずにIPアドレスへ直接つなげるので、その経路を閉じる。
        "--webrtc-ip-handling-policy=disable_non_proxied_udp",
      ],
    });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const allowedHosts = ({ pageHosts, assetHosts }: BrowserRequest) => [...pageHosts, ...assetHosts];

async function prepare(browser: Browser, request: BrowserRequest): Promise<BrowserHandle> {
  const context = await browser.newContext({
    locale: "ja-JP",
    acceptDownloads: false,
    serviceWorkers: "block",
    ...(request.visible ? { viewport: null } : {}),
  });
  await context.route("**/*", (route) => {
    const { hostname } = new URL(route.request().url());
    const hosts = route.request().isNavigationRequest() ? request.pageHosts : allowedHosts(request);
    return hosts.includes(hostname) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  return {
    page,
    context,
    onClosed: (callback) => {
      page.once("close", callback);
      browser.once("disconnected", callback);
    },
    close: () => Promise.race([browser.close().catch(() => undefined), pause(CLOSE_MS)]),
  };
}
