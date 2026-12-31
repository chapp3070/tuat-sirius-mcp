import { AppError } from "../errors.ts";

/** 長い文章を、文字の途中で切らずに、決めたバイト数までに分ける。できるだけ改行の位置で切る。 */
export function splitText(text: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (Buffer.byteLength(rest) > maxBytes) {
    let end = 0;
    let bytes = 0;
    for (const char of rest) {
      bytes += Buffer.byteLength(char);
      if (bytes > maxBytes) break;
      end += char.length;
    }
    const line = rest.lastIndexOf("\n", end - 1) + 1;
    const cut = line > end / 2 ? line : end;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

/** 本文の続きの値は `p2` のような形で、2ページ目を表す。 */
export function pageOf(cursor: unknown): number {
  if (cursor === undefined) return 1;
  const page = Number(/^p(\d{1,4})$/.exec(String(cursor))?.[1]);
  if (!page) throw new AppError("cursor_expired");
  return page;
}
