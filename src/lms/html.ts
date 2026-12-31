import { HIDDEN_TEXT_WARNING, removeInvisible, UNSURE_TEXT_WARNING } from "../text.ts";
import { attribute, BLOCK, children, type Element, findAll, isElement, type Node, parseHtml, textOf } from "./dom.ts";
import { isShown, type Look, lookOf, PAGE_LOOK, readability } from "./look.ts";

/** ブラウザーが、中の文字をそのまま画面に出さない要素。 */
const SKIP = new Set(
  "script style noscript template head title noframes noembed datalist canvas rp annotation annotation-xml".split(" "),
);
/** 画像として出る要素。 */
const PICTURE = new Set(["img", "svg"]);
/** 別の画面や動画などを、本文の中に出す要素。 */
const EMBED = new Set(["iframe", "embed", "object", "video", "audio"]);

export interface PlainText {
  text: string;
  /** 画面に表示されない文字を省いたときや、画面で読めるか分からない文字があるときの警告。 */
  warnings: string[];
}

/** 番号を付けて数えている箇条書き。番号のないものは `type` が空になる。 */
interface List {
  type: string;
  next: number;
  step: number;
}

/** 表のうち、今の行にある欄の数、今の欄の位置、上の行から続いている欄の残りの行数。 */
interface Grid {
  cells: number;
  column: number;
  spans: number[];
}
/** 上の行から続く欄を追う、列の数と行の数の上限。 */
const MAX_COLUMNS = 50;
const MAX_ROWS = 100;

/**
 * LMSの本文を、書式のない文字に直す。取り消し線や番号など、書式だけで表されている意味は文字で補う。
 * 画面に表示されない文字は、本人が確かめられないので省く。
 */
export function htmlToText(html: string): PlainText {
  const parts: string[] = [];
  const warnings = new Set<string>();
  /** 画面に出る文字や画像を書いた回数。 */
  let shown = 0;
  /** いくつの `pre` の中にいるか。中では、プログラムなどの改行と字下げを残す。 */
  let preformatted = 0;
  /** 表の欄の中にいるか。1つの行を1行に収めるために、中の改行を空白にする。 */
  let cells = 0;
  const lists: List[] = [];
  const grids: Grid[] = [];
  const last = () => parts.at(-1)?.at(-1) ?? "\n";
  const write = (text: string) => {
    if (text) parts.push(text);
  };
  const newline = () => {
    if (cells === 0 && last() !== "\n") write("\n");
    if (cells > 0 && !/\s/.test(last())) write(" ");
  };
  /** 上の行から続いている欄を埋めて、列の位置をそろえる。 */
  const fillSpanned = (grid: Grid) => {
    for (let left = grid.spans[grid.column]; left; left = grid.spans[grid.column]) {
      grid.spans[grid.column] = left - 1;
      grid.column += 1;
      write("〃\t");
    }
  };

  // 入れ子がどれだけ深くても動くように、再帰を使わず、これから読むものを積んでおく。
  const pending: ({ node: Node; look: Look } | (() => void))[] = [];
  const visit = (nodes: readonly Node[], look: Look) => {
    for (const node of nodes.toReversed()) pending.push({ node, look });
  };
  // LMSの画面では、本文は `<body>` の中に入る。先に開いておかないと、`<frameset>` で始まる本文がすべて消える。
  const document = parseHtml(`<body>${html}`);
  if (hasStyleSheet(document)) warnings.add(UNSURE_TEXT_WARNING);
  const [body] = findAll(document, "body");
  // `<body>` に付いた書式は、LMSの画面で効くかどうかが分からない。
  const bodyLook = body && lookOf(body, PAGE_LOOK);
  const plain = bodyLook && readability(bodyLook) === "readable";
  visit(body?.childNodes ?? [], plain ? PAGE_LOOK : { ...PAGE_LOOK, unsure: true });
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (typeof next === "function") {
      next();
      continue;
    }
    const { node, look: parentLook } = next;
    if (node.nodeName === "#text" && "value" in node) {
      const seen = readability(parentLook);
      if (seen !== "readable" && node.value.trim()) {
        warnings.add(seen === "hidden" ? HIDDEN_TEXT_WARNING : UNSURE_TEXT_WARNING);
      }
      if (seen === "hidden") continue;
      if (removeInvisible(node.value).text.trim()) shown += 1;
      const text = preformatted > 0 ? node.value : node.value.replace(/[ \t\n\v\f\r]+/g, " ");
      write((preformatted === 0 && /\s/.test(last()) ? text.replace(/^ /, "") : text).replaceAll("\u00a0", " "));
      continue;
    }
    if (!isElement(node)) continue;
    const element = node;
    const name = element.tagName;
    if (SKIP.has(name)) continue;
    const look = lookOf(element, parentLook);
    if (!look) {
      if (textOf(element).trim()) warnings.add(HIDDEN_TEXT_WARNING);
      continue;
    }
    if (look.covering) warnings.add(UNSURE_TEXT_WARNING);
    if (name === "br") {
      if (cells > 0 && preformatted === 0) newline();
      else write("\n");
      continue;
    }
    if (PICTURE.has(name) || EMBED.has(name)) {
      if (!isShown(look) || isTiny(element)) continue;
      const [label, detail] = EMBED.has(name) ? ["埋め込み", embedded(element)] : ["画像", attribute(element, "alt")];
      write(`［${label}${detail ? `：${detail}` : ""}］`);
      shown += 1;
      continue;
    }

    const cell = name === "td" || name === "th";
    const block = BLOCK.has(name) && !cell;
    if (block) newline();
    if (name === "pre") preformatted += 1;
    if (name === "ol" || name === "ul") lists.push(listOf(element));
    if (name === "li") write(marker(element, lists.at(-1)));
    if (name === "table") grids.push({ cells: 0, column: 0, spans: [] });
    const grid = grids.at(-1);
    if (name === "tr" && grid) {
      grid.cells = children(element, "td").length + children(element, "th").length;
      grid.column = 0;
    }
    // 欄が1つだけの行は、枠として使われていることが多いので、改行を残す。
    const flat = cell && grid !== undefined && grid.cells > 1;
    const columns = cell ? spanOf(element, "colspan", MAX_COLUMNS) : 0;
    if (cell && grid) {
      fillSpanned(grid);
      const rows = spanOf(element, "rowspan", MAX_ROWS);
      const end = grid.column + columns;
      for (; grid.column < end; grid.column += 1) {
        if (grid.column < MAX_COLUMNS) grid.spans[grid.column] = rows - 1;
      }
    }
    if (flat) cells += 1;
    const start = parts.length;
    const [open, close] = meaning(element);
    write(open);
    const before = shown;
    pending.push(() => {
      // 中に文字や画像がなければ、印やリンク先も書かない。画面に見えないリンクが、指示を運ぶことがある。
      if (shown > before) {
        write(close);
        if (name === "a") write(linkTarget(element, parts.slice(Math.max(start, parts.length - 100)).join("")));
      } else if (open) {
        parts.length = start;
      }
      if (name === "pre") preformatted -= 1;
      if (name === "ol" || name === "ul") lists.pop();
      if (flat) cells -= 1;
      if (cell) {
        while (parts.at(-1) === " ") parts.pop();
        write("\t".repeat(columns));
      }
      if (name === "tr" && grid) {
        fillSpanned(grid);
        grid.spans = grid.spans.map((left, i) => (i < grid.column ? left : Math.max(0, left - 1)));
      }
      if (name === "table") grids.pop();
      if (block) newline();
    });
    visit(element.childNodes, look);
  }
  const text = parts
    .join("")
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^[ \n]+/, "")
    .trimEnd();
  return { text, warnings: [...warnings] };
}

/** 本文に、書式の規則が付いているか。どの文字に効くかまでは調べない。 */
function hasStyleSheet(document: Parameters<typeof findAll>[0]): boolean {
  return (
    findAll(document, "style").some((element) => textOf(element).trim()) ||
    findAll(document, "link").some((element) => /stylesheet/i.test(attribute(element, "rel") ?? ""))
  );
}

/** 書式だけで表されている意味を補う、前後の印。 */
function meaning({ tagName, attrs }: Element): [open: string, close: string] {
  const style = attrs.find(({ name }) => name === "style")?.value ?? "";
  if (/^(?:s|strike|del)$/.test(tagName) || /text-decoration[^;]*line-through/i.test(style)) {
    return ["［取り消し線：", "］"];
  }
  if (tagName === "sup" || /vertical-align\s*:\s*super/i.test(style)) return ["^(", ")"];
  if (tagName === "sub" || /vertical-align\s*:\s*sub/i.test(style)) return ["_(", ")"];
  return tagName === "rt" ? ["（", "）"] : ["", ""];
}

function linkTarget(element: Element, label: string): string {
  const href = attribute(element, "href")?.trim() ?? "";
  return /^(?:https?|mailto):/i.test(href) && !label.includes(href) ? `（${href}）` : "";
}

/** 埋め込まれたものの場所。 */
function embedded(element: Element): string | null {
  const [source] = findAll(element, "source");
  const url = [element, ...(source ? [source] : [])]
    .map((node) => attribute(node, element.tagName === "object" ? "data" : "src")?.trim())
    .find(Boolean);
  return url && /^(?:https?:)?\/\//i.test(url) ? url.replace(/^\/\//, "https://") : null;
}

function listOf(element: Element): List {
  const style = /list-style(?:-type)?\s*:([^;]*)/i.exec(attribute(element, "style") ?? "")?.[1]?.toLowerCase() ?? "";
  const named = /(lower|upper)-(alpha|latin|roman)/.exec(style);
  const letter = named?.[2] === "roman" ? "i" : "a";
  const type = named ? (named[1] === "upper" ? letter.toUpperCase() : letter) : (attribute(element, "type") ?? "1");
  const reversed = attribute(element, "reversed") !== undefined;
  const first = Number.parseInt(attribute(element, "start") ?? "", 10);
  return {
    type: element.tagName === "ul" || /disc|circle|square|none/.test(style) ? "" : type,
    next: Number.isNaN(first) ? (reversed ? children(element, "li").length : 1) : first,
    step: reversed ? -1 : 1,
  };
}

/** 箇条書きの行の頭に付ける印。 */
function marker(item: Element, list: List | undefined): string {
  if (!list?.type) return "・";
  const value = Number.parseInt(attribute(item, "value") ?? "", 10);
  const n = Number.isNaN(value) ? list.next : value;
  list.next = n + list.step;
  return `${numeral(n, list.type)}. `;
}

const ROMAN = Object.entries({
  m: 1000,
  cm: 900,
  d: 500,
  cd: 400,
  c: 100,
  xc: 90,
  l: 50,
  xl: 40,
  x: 10,
  ix: 9,
  v: 5,
  iv: 4,
  i: 1,
});

function numeral(n: number, type: string): string {
  if (n < 1 || n > 3_999 || !/^[ai]$/i.test(type)) return String(n);
  let text = "";
  if (type.toLowerCase() === "a") {
    for (let left = n; left > 0; left = Math.floor((left - 1) / 26)) {
      text = String.fromCharCode(97 + ((left - 1) % 26)) + text;
    }
  } else {
    let left = n;
    for (const [letters, value] of ROMAN) {
      text += letters.repeat(Math.floor(left / value));
      left %= value;
    }
  }
  return type === type.toLowerCase() ? text : text.toUpperCase();
}

const spanOf = (cell: Element, name: string, max: number) =>
  Math.min(max, Math.max(1, Number.parseInt(attribute(cell, name) ?? "", 10) || 1));

/** 見えないほど小さく出す画像などか。 */
function isTiny(element: Element): boolean {
  return ["width", "height"].some((side) => Number.parseFloat(attribute(element, side) ?? "") <= 1);
}
