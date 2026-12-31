import { readdir } from "node:fs/promises";
import path from "node:path";
import { expect } from "vitest";
import { createServices } from "../../src/app.ts";
import { type BrowserHandle, launchInstalledBrowser } from "../../src/auth/browser.ts";
import { loadConfig } from "../../src/config/config.ts";
import { Call } from "../../src/net/call.ts";
import { USER, world } from "../mock/world.ts";
import { memorySecrets, startApp, type TestApp } from "./app.ts";
import { fullCourse } from "./everything.ts";

export interface EdgeApp extends TestApp {
  /** 開いたブラウザー。画面には出さない。 */
  browsers: BrowserHandle[];
  secrets: ReturnType<typeof memorySecrets>;
  /** `index` 番目のブラウザーが開くまで待つ。 */
  window(index?: number): Promise<BrowserHandle>;
  /** 開いた画面で、本人の代わりに操作する。 */
  signInByHand(browser: BrowserHandle): Promise<void>;
  tempEntries(): Promise<string[]>;
}

/** 本物のEdgeでログインする試験の用意。 */
export async function startWithEdge(
  extra: Parameters<typeof startApp>[1] = {},
  { registered = false } = {},
): Promise<EdgeApp> {
  const browsers: BrowserHandle[] = [];
  const secrets = memorySecrets(
    registered
      ? {
          login_id: USER.loginId,
          password: USER.password,
          totp_secret: USER.totpSecret,
          auto_login_mark: "ready",
        }
      : {},
  );
  const app = await startApp(world([fullCourse()]), {
    ...extra,
    limits: { callMs: 15_000, loginWaitMs: 12_000, loginWindowMs: 30_000, ...extra.limits },
    options: {
      secrets,
      launchBrowser: async (request) => {
        const browser = await launchInstalledBrowser({ ...request, visible: false });
        browsers.push(browser);
        return browser;
      },
      ...extra.options,
    },
  });
  return {
    ...app,
    browsers,
    secrets,
    window: async (index = 0) => {
      await expect.poll(() => browsers.length, { timeout: 10_000, interval: 20 }).toBeGreaterThan(index);
      return browsers[index] as BrowserHandle;
    },
    signInByHand: async ({ page }) => {
      await page.locator("#identifier").fill(USER.loginId);
      await page.locator("#login button").click();
      await page.locator("#identifier").waitFor({ state: "hidden" });
      await page.locator("#password").fill(USER.password);
      await page.locator("#login button").click();
      await page.locator("#totp-form-selector").click();
      await page.locator("#totp").fill(app.mock.currentCode());
      await page.locator("#totp-form button").click();
    },
    tempEntries: () => readdir(path.join(app.dataDir, "tmp", String(process.pid))).catch(() => []),
  };
}

/** 自動ログインが止まっていて、起動し直しても、もう一度頼まれても、送り直さないことを確かめる。 */
export async function expectStopped(app: EdgeApp): Promise<void> {
  expect((await app.data("sirius_status")).autoLogin).toBe("stopped");
  const sent = [...app.mock.submissions];
  const restarted = createServices({
    ...app.options,
    pipeName: `${app.options.pipeName}-2`,
    limits: { ...app.options.limits, loginWaitMs: 200 },
  });
  // 送る代わりに、本人が操作する窓を開いて待つ。
  const result = await restarted.login.start(new Call(restarted.limits), await loadConfig(app.dataDir));
  expect(result).toBe("waiting_for_user");
  await restarted.login.close();
  expect(app.mock.submissions).toEqual(sent);
}

export const isOpen = (browser: BrowserHandle) => browser.context.browser()?.isConnected() === true;

/** 秘密の値と、それに似た目印。 */
export const SECRETS = [USER.password, USER.totpSecret, USER.loginId, "MARK-SHIB-COOKIE", ".mock"];
export function expectNoSecrets(text: string): void {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/(?<!\d)\d{6}(?!\d)/);
}
