import { NAME, PACKAGE_NAME, VERSION } from "../constants.ts";
import { ERROR_TEXT, toAppError } from "../errors.ts";
import type { Services } from "../services.ts";
import { autoLogin } from "./auto-login.ts";
import { doctor } from "./doctor.ts";
import { forget } from "./forget.ts";
import { allow, deny } from "./permissions.ts";
import { login, logout } from "./session.ts";
import { setup } from "./setup.ts";
import { InputClosed, type Terminal } from "./terminal.ts";

export interface Command {
  summary: string;
  /** 対話できる端末でだけ受け付けるか（CLI-02）。引数によって変わるものは関数で決める。 */
  interactive: boolean | ((args: readonly string[]) => boolean);
  /** 終了コードを返す。 */
  run(services: Services, terminal: Terminal, args: readonly string[]): Promise<number>;
}

export const COMMANDS: Readonly<Record<string, Command>> = {
  setup,
  login,
  logout,
  allow,
  deny,
  "auto-login": autoLogin,
  doctor,
  forget,
};

/** 本人が端末で使う設定コマンド（要件定義書6.9節）。 */
export async function runCli(services: Services, args: readonly string[], terminal: Terminal): Promise<number> {
  const [name = "help", ...rest] = args;
  if (name === "--version" || name === "-v") {
    terminal.print(VERSION);
    return 0;
  }
  if (name === "help" || name === "--help" || name === "-h") {
    printHelp(terminal);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    // 間違えて秘密の値を渡した場合に備えて、引数は表示しない。
    terminal.print("使えるコマンドではありません。\n");
    printHelp(terminal);
    return 2;
  }
  const interactive = typeof command.interactive === "function" ? command.interactive(rest) : command.interactive;
  if (interactive && !terminal.interactive) {
    terminal.print(
      `${name} は、本人が操作する端末でだけ使えます。コマンドプロンプトなどを自分で開いて実行してください。何も変えていません。`,
    );
    return 1;
  }
  try {
    return await command.run(services, terminal, rest);
  } catch (error) {
    if (error instanceof InputClosed) terminal.print("\n途中でやめました。何も変えていません。");
    else terminal.print(ERROR_TEXT[toAppError(error).code].message);
    return 1;
  }
}

function printHelp(terminal: Terminal): void {
  terminal.print(`${NAME} ${VERSION}
東京農工大学のSIRIUS-LMSをAIから使うための、非公式のツールです。

使い方：npx -y ${PACKAGE_NAME} <コマンド>
`);
  for (const [name, { summary }] of Object.entries(COMMANDS)) terminal.print(`  ${name.padEnd(12)}${summary}`);
  terminal.print("\nコマンドを付けないと、AIクライアントと通信するMCPサーバーとして動きます。");
}
