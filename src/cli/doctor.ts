import os from "node:os";
import path from "node:path";
import * as z from "zod/v4";
import type { AutoLoginState } from "../auth/auto-login.ts";
import { type Config, loadConfig } from "../config/config.ts";
import { exists, makeTempDir } from "../config/files.ts";
import { NAME, VERSION } from "../constants.ts";
import { ERROR_TEXT, toAppError } from "../errors.ts";
import { Call } from "../net/call.ts";
import { makePrivateDir } from "../platform/windows.ts";
import type { Command } from "./run-cli.ts";

const AUTO_LOGIN: Record<AutoLoginState, string> = {
  off: "登録していない",
  ready: "登録している",
  stopped: "止まっている（auto-login で登録し直すと使えます）",
};

/** 氏名、ID、科目名、課題名などを含めない（OPS-04）。読めなかった理由は、決まった文だけで書く。 */
export const doctor: Command = {
  summary: "動作環境と、LMSへの接続を調べる",
  interactive: false,
  async run(services, terminal) {
    let problems = 0;
    const show = (name: string, value: string, ok = true) => {
      if (!ok) problems += 1;
      terminal.print(`${ok ? "  " : "× "}${name}：${value}`);
    };
    const message = (error: unknown) => ERROR_TEXT[toAppError(error).code].message;

    terminal.print(`${NAME} ${VERSION} の診断\n`);
    show("Node.js", process.versions.node, Number(process.versions.node.split(".")[0]) >= 24);
    show("Windows", os.release());
    show("データの置き場所", describeDataDir(services.dataDir));

    let config: Config | null = null;
    try {
      config = await loadConfig(services.dataDir);
      show("設定", "済んでいる");
      show("教材の保存先", config.materialsDir === null ? "決めていない" : "決まっている");
      show("ログインの状態の保存", config.saveSession ? "する" : "しない");
    } catch (error) {
      show("設定", message(error), false);
    }

    try {
      show("自動ログイン", AUTO_LOGIN[await services.autoLogin.state()]);
      show("資格情報マネージャー", "使える");
    } catch {
      show("資格情報マネージャー", "使えない", false);
    }

    try {
      if (!(await exists(services.dataDir))) await makePrivateDir(services.dataDir);
      const tempDir = await makeTempDir(services.dataDir);
      const timeoutMs = services.limits.loginStepMs;
      const browser = await services.launchBrowser({
        pageHosts: [],
        assetHosts: [],
        visible: false,
        tempDir,
        timeoutMs,
      });
      await browser.close();
      show("ログインに使うブラウザー", "起動できる");
    } catch (error) {
      show("ログインに使うブラウザー", message(error), false);
    }

    try {
      const result = await services.gateway.withTurn(new Call(services.limits), async (lms) => {
        await lms.json(services.endpoints.session(), z.unknown());
        const skewMs = lms.clockSkewMs();
        return { skewMs, loggedIn: config !== null && (await services.sessions.isActive(lms, config)) };
      });
      show("LMSへの接続", "できる");
      const skew = Math.round(result.skewMs / 1000);
      show("LMSとの時計のずれ", `${skew}秒`, Math.abs(skew) <= 60);
      show("ログイン", result.loggedIn ? "している" : "していない");
    } catch (error) {
      show("LMSへの接続", message(error), false);
    }

    terminal.print(problems === 0 ? "\n問題は見つかりませんでした。" : `\n×の付いた項目が${problems}件あります。`);
    return problems === 0 ? 0 : 1;
  },
};

/** フォルダーの場所に入っているWindowsのユーザー名を出さない。 */
function describeDataDir(dir: string): string {
  const base = process.env.LOCALAPPDATA;
  const relative = base ? path.relative(base, dir) : "";
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? path.join("%LOCALAPPDATA%", relative)
    : "標準と違う場所";
}
