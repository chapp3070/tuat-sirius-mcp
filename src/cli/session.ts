import { type Config, loadConfig } from "../config/config.ts";
import { Call } from "../net/call.ts";
import type { Services } from "../services.ts";
import type { Command } from "./run-cli.ts";
import type { Terminal } from "./terminal.ts";

/** 本人がログインの画面を操作し終えるまで待てる呼び出し。 */
export function longCall({ limits }: Services): Call {
  return new Call({
    ...limits,
    callMs: limits.loginWindowMs + limits.callMs,
    loginWaitMs: limits.loginWindowMs,
  });
}

/** ログインしていなければ画面を開き、終わるまで待つ。ログインできたら true。 */
export async function signIn(services: Services, config: Config, terminal: Terminal): Promise<boolean> {
  terminal.print("LMSにログインしているかを確かめます。ログインの画面が開いたら、ログインしてください。");
  const result = await services.login.start(longCall(services), config);
  const reasons = {
    valid: null,
    waiting_for_user: "ログインが終わりませんでした。もう一度実行してください。",
    cancelled: "ログインが終わる前に、画面が閉じられました。",
    timed_out: "時間内にログインが終わらなかったため、画面を閉じました。",
    auto_login_stopped:
      "自動ログインに失敗したため、止めました。もう一度実行すると、ログインの画面が開きます。自動ログインを使い続けるには、auto-login で登録し直してください。",
  };
  const reason = reasons[result];
  if (reason) terminal.print(reason);
  return reason === null;
}

export const login: Command = {
  summary: "LMSにログインする（セッションを保存する設定のとき）",
  interactive: false,
  async run(services, terminal) {
    const config = await loadConfig(services.dataDir);
    if (!config.saveSession) {
      terminal.print(
        "セッションを保存しない設定なので、ここでログインしてもAIクライアントからは使えません。AIに「LMSにログインして」と頼んでください。",
      );
      return 1;
    }
    if (!(await signIn(services, config, terminal))) return 1;
    if (!services.sessions.isSaved()) {
      terminal.print(
        "ログインはできましたが、セッションをPCに保存できなかったため、AIクライアントからは使えません。doctor で、資格情報マネージャーを使えるかを確かめてください。",
      );
      return 1;
    }
    terminal.print("ログインできています。AIクライアントからも使えます。");
    return 0;
  },
};

export const logout: Command = {
  summary: "PCに保存したログインのセッションを消す",
  interactive: false,
  async run(services, terminal) {
    const removed = await services.sessions.clear();
    terminal.print(removed ? "保存したセッションを消しました。" : "保存したセッションはありません。");
    const config = await loadConfig(services.dataDir).catch(() => null);
    terminal.print(
      config?.saveSession
        ? "動いているAIクライアントでも、次に使うときからログインが必要になります。"
        : "セッションをPCに残さない設定なので、動いているAIクライアントのログインは残っています。終わらせるには、そのクライアントを終了してください。",
    );
    terminal.print("大学側のログアウトはしていません。ふだんのブラウザーでのログインにも影響はありません。");
    return 0;
  },
};
