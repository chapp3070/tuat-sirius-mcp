import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InputClosed, systemTerminal, type Terminal } from "../../src/cli/terminal.ts";

// ほかの試験は台本の端末を使う。ここでは、本番で使う部品に、キーを1つずつ打ち込む。

let input: PassThrough;
let terminal: Terminal;
let screen: string;
beforeEach(() => {
  input = new PassThrough();
  const output = new PassThrough();
  screen = "";
  output.on("data", (chunk) => {
    screen += stripVTControlCharacters(String(chunk));
  });
  terminal = systemTerminal(input, output);
});
afterEach(() => {
  // 閉じた後もキー入力を受け取る相手が残ると、次の質問の入力を画面に出してしまう。
  expect(input.listenerCount("keypress")).toBe(0);
});

/** 質問が出てから、答えを打つ。 */
async function type(answer: Promise<string>, keys: string): Promise<string> {
  await new Promise(setImmediate);
  for (const key of keys) input.write(key);
  return answer;
}

describe("端末を扱う部品（CLI-01、AUTH-03）", () => {
  it("何度尋ねても、打った文字は1回だけ出る", async () => {
    expect(await type(terminal.ask("質問1："), "abc\r")).toBe("abc");
    expect(await type(terminal.ask("質問2："), " はい \r")).toBe("はい");
    expect(await type(terminal.ask("質問3："), "12\b3\r")).toBe("13");
    expect(screen.replaceAll("\r", "")).toBe("質問1：abc\n質問2： はい \n質問3：12質問3：13\n");
  });

  it("秘密の入力は、前に別の質問をしていても画面に出ない", async () => {
    await type(terminal.ask("TUAT-ID："), "id\r");
    const before = screen;
    expect(await type(terminal.askSecret("パスワード："), "Secret#1\r")).toBe("Secret#1");
    expect(await type(terminal.askSecret("秘密鍵："), "ABCD 2345\r")).toBe("ABCD 2345");
    expect(screen.slice(before.length)).toBe("パスワード：\n秘密鍵：\n");
  });

  it("Ctrl+C か Ctrl+D で、入力をやめられる", async () => {
    await type(terminal.ask("質問1："), "y\r");
    await expect(type(terminal.ask("質問2："), "ab\x03")).rejects.toBeInstanceOf(InputClosed);
    await expect(type(terminal.askSecret("パスワード："), "\x04")).rejects.toBeInstanceOf(InputClosed);
  });

  it("入力が閉じたら、待ち続けない", async () => {
    const answer = terminal.ask("質問：");
    input.end();
    await expect(answer).rejects.toBeInstanceOf(InputClosed);
  });
});
