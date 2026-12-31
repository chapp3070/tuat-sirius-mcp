import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

export interface Terminal {
  /** 標準入力と標準出力の両方が端末につながっているか。AIがコマンドを実行したときは、ふつう false になる。 */
  readonly interactive: boolean;
  print(text?: string): void;
  ask(question: string): Promise<string>;
  /** 入力した文字を画面に出さずに尋ねる。 */
  askSecret(question: string): Promise<string>;
}

/** 本人が Ctrl+C か Ctrl+D で入力をやめた。 */
export class InputClosed extends Error {}

export function systemTerminal(
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream & { isTTY?: boolean } = process.stdout,
): Terminal {
  const read = async (question: string, shown: NodeJS.WritableStream): Promise<string> => {
    const reader = createInterface({ input, output: shown, terminal: true, historySize: 0 });
    try {
      return await new Promise<string>((resolve, reject) => {
        reader.once("close", () => reject(new InputClosed()));
        reader.question(question).then(resolve, reject);
      });
    } finally {
      // Nodeは、キー入力を受け取るのをやめる処理を "close" に付けている。これを外して閉じると、
      // 前の質問の読み取り役が動き続け、次の秘密の入力まで画面に出す。
      reader.close();
    }
  };
  return {
    interactive: input.isTTY === true && output.isTTY === true,
    print: (text = "") => {
      output.write(`${text}\n`);
    },
    ask: async (question) => (await read(question, output)).trim(),
    askSecret: async (question) => {
      output.write(question);
      const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
      try {
        return (await read("", silent)).trim();
      } finally {
        output.write("\n");
      }
    },
  };
}

export async function confirm(terminal: Terminal, question: string): Promise<boolean> {
  return /^(?:y|yes|はい)$/i.test(await terminal.ask(`${question} [y/N] `));
}

/** 「1,3-5」のように書いた番号を読む。読めない書き方や、範囲の外の番号があれば null。 */
export function parseNumbers(text: string, max: number): number[] | null {
  const found = new Set<number>();
  for (const part of text
    .normalize("NFKC")
    .split(/[\s,、]+/)
    .filter(Boolean)) {
    const [, first, last = first] = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part) ?? [];
    const from = Number(first);
    const to = Number(last);
    if (!first || from < 1 || to > max || from > to) return null;
    for (let number = from; number <= to; number += 1) found.add(number);
  }
  return [...found].sort((a, b) => a - b);
}

/** 正しい番号が書かれるまで尋ねる。何も書かれなければ空の配列を返す。 */
export async function askNumbers(terminal: Terminal, question: string, max: number): Promise<number[]> {
  for (;;) {
    const numbers = parseNumbers(await terminal.ask(question), max);
    if (numbers) return numbers;
    terminal.print(`1から${max}までの番号を、「1,3」や「2-5」のように入力してください。`);
  }
}
