import type { SecretName } from "../auth/secrets.ts";
import { parseTotpSecret, TOTP_PERIOD_MS, totp } from "../auth/totp.ts";
import type { Services } from "../services.ts";
import type { Command } from "./run-cli.ts";
import { askNumbers, confirm, type Terminal } from "./terminal.ts";

const SAVED: readonly SecretName[] = ["auto_login_mark", "login_id", "password", "totp_secret"];
const MAX_TRIES = 3;

const RISK = `
自動ログインを登録すると、TUAT-ID、パスワード、アプリ認証の秘密鍵を、Windowsの資格情報マネージャーに保存します。

パスワードと認証コードの両方をこのPCだけで用意できるようになるので、Windowsのアカウントを乗っ取られると、統合認証を使うすべてのシステムに入られるおそれがあります。

保存した値は、あなたのアカウントで動くプログラムなら読み出せます。端末のコマンドを実行できるAIも、読み出すコマンドを実行すれば読めます。

送ったパスワードか認証コードで入れなかったときは、自動ログインを止めます。登録し直すまで、送り直しません。

秘密鍵は、統合認証でアプリ認証を登録するときの画面に出る英数字です。いま使っているアプリ認証の秘密鍵は後から見られないので、手元に控えがなければ、アプリ認証を解除して登録し直す必要があります。`;

export const autoLogin: Command = {
  summary: "自動ログインを登録する、または解除する",
  interactive: true,
  async run(services, terminal) {
    const state = await services.autoLogin.state();
    if (state !== "off") {
      terminal.print(
        state === "ready"
          ? "自動ログインを登録しています。"
          : "自動ログインは止まっています。前回の送信で、ログインできたことを確かめられませんでした。",
      );
      terminal.print("  1. 登録し直す\n  2. 解除する");
      const [choice] = await askNumbers(terminal, "番号（やめるならEnter）：", 2);
      if (choice === 2) return unregister(services, terminal);
      if (choice !== 1) {
        terminal.print("何も変えていません。");
        return 0;
      }
    }
    return register(services, terminal);
  },
};

async function register({ secrets }: Services, terminal: Terminal): Promise<number> {
  terminal.print(RISK);
  if (!(await confirm(terminal, "この危険を分かったうえで登録しますか。"))) {
    terminal.print("登録しませんでした。何も変えていません。");
    return 1;
  }
  terminal.print("\nパスワードと秘密鍵は、入力しても画面に出ません。");
  const id = await terminal.ask("TUAT-ID：");
  const password = await terminal.askSecret("パスワード：");
  const secretText = await terminal.askSecret("アプリ認証の秘密鍵：");
  const secret = parseTotpSecret(secretText);
  if (!id || !password || !secret) {
    terminal.print("空の項目があるか、秘密鍵の形が正しくありません。何も保存していません。");
    return 1;
  }
  terminal.print(
    "\nスマートフォンの認証アプリに出ている6桁のコードで、秘密鍵が正しいかを確かめます。大学には送りません。",
  );
  if (!(await matchesApp(terminal, secret))) {
    terminal.print("コードが合いません。秘密鍵が違うか、PCの時計がずれています。何も保存していません。");
    return 1;
  }
  // 途中で止まっても使われないように、使える印は最後に付ける。
  await secrets.delete("auto_login_mark");
  try {
    await secrets.set("login_id", id);
    await secrets.set("password", password);
    await secrets.set("totp_secret", secretText.replace(/[\s-]/g, ""));
    await secrets.set("auto_login_mark", "ready");
  } catch {
    for (const name of SAVED) await secrets.delete(name).catch(() => false);
    terminal.print("資格情報マネージャーに保存できませんでした。登録していません。");
    return 1;
  }
  terminal.print("登録しました。次にログインが必要になったときに使います。");
  return 0;
}

async function matchesApp(terminal: Terminal, secret: Buffer): Promise<boolean> {
  for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
    const code = (await terminal.ask("6桁のコード：")).normalize("NFKC").replace(/\s/g, "");
    const now = Date.now();
    // 入力している間にコードが替わることがあるので、前後の30秒も認める。
    if ([-1, 0, 1].some((step) => totp(secret, new Date(now + step * TOTP_PERIOD_MS)) === code)) return true;
    if (attempt < MAX_TRIES) terminal.print("コードが合いません。いま出ているコードを入力してください。");
  }
  return false;
}

async function unregister({ secrets }: Services, terminal: Terminal): Promise<number> {
  for (const name of SAVED) await secrets.delete(name);
  terminal.print("自動ログインを解除し、保存したTUAT-ID、パスワード、秘密鍵を消しました。");
  return 0;
}
