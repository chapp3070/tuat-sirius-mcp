import { InputClosed, type Terminal } from "../../src/cli/terminal.ts";

/** 尋ねられた文に合う答えを、台本の順に返す端末。台本にない質問が来たら失敗させる。 */
export class ScriptedTerminal implements Terminal {
  readonly interactive: boolean;
  /** 画面に出た文字の全体。質問の文も入る。秘密の入力は入らない。 */
  text = "";
  readonly #script: [question: string | RegExp, answer: string | null | (() => string)][];

  constructor(script: [string | RegExp, string | null | (() => string)][], { interactive = true } = {}) {
    this.#script = [...script];
    this.interactive = interactive;
  }

  print(text = ""): void {
    this.text += `${text}\n`;
  }

  async ask(question: string): Promise<string> {
    return this.#answer(question, true);
  }

  async askSecret(question: string): Promise<string> {
    return this.#answer(question, false);
  }

  /** まだ聞かれていない質問の数。 */
  get left(): number {
    return this.#script.length;
  }

  #answer(question: string, echo: boolean): string {
    this.text += question;
    const [expected, answer] = this.#script.shift() ?? [];
    const matches = typeof expected === "string" ? question.includes(expected) : expected?.test(question);
    if (!matches || answer === undefined) throw new Error(`台本にない質問です：${question}`);
    // null は、本人が Ctrl+C でやめたことを表す。
    if (answer === null) throw new InputClosed();
    const value = typeof answer === "function" ? answer() : answer;
    this.text += echo ? `${value}\n` : "\n";
    return value;
  }
}
