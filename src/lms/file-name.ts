import path from "node:path";

/** 見た目と違う順に文字を並べる記号や、見えない文字。拡張子を偽るのに使われることがある。 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{DI}\p{Zl}\p{Zp}]/gu;
const MAX_LENGTH = 120;
const MAX_EXTENSION = 20;

/** Windowsが機器を指すのに使う名前。拡張子が付いていても、ファイルの名前にできない。 */
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM\d|LPT\d|CONIN\$|CONOUT\$|CLOCK\$)$/;
/** そのフォルダーで動かしたAIクライアントや開発の道具、Windowsが、置いてあるだけで読み込む名前。 */
const LOADED = new Set(
  [
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.md",
    "AGENTS.override.md",
    "GEMINI.md",
    "mcp.json",
    "mcp_config.json",
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "node_modules",
    "pnpm-workspace.yaml",
    "bunfig.toml",
    "deno.json",
    "deno.jsonc",
    "desktop.ini",
    "autorun.inf",
  ].map((name) => name.toUpperCase()),
);
/** 拡張子を省いて呼べる種類。そのフォルダーで動かしたコマンドの代わりに、同じ名前のこちらが動くことがある。 */
const RUNS = /\.(?:COM|EXE|BAT|CMD|VBS|VBE|JS|JSE|WSF|WSH|MSC|CPL)$/;
/** フォルダーを表示しただけで、エクスプローラーが中身を読む種類。アイコンなどを取りに、外へ接続することがある。 */
const SHOWN =
  /\.(?:URL|LNK|PIF|SCF|WEBSITE|THEME|THEMEPACK|DESKTHEMEPACK|LIBRARY-MS|SEARCH-MS|SEARCHCONNECTOR-MS|APPREF-MS|SETTINGCONTENT-MS)$/;

/** LMSの教材や科目の名前を、Windowsで安全に使えるファイル名に直す（SEC-05）。 */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(INVISIBLE, "")
    // PowerShellは、曲がった引用符も、まっすぐな引用符と同じに扱う。
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[<>:"\u201c-\u201f/\\|?*]/g, "_")
    // AIは、保存した場所をシェルの命令に書く。名前の中の記号が命令や変数として働かないように、全角にする。
    .replace(/[!$%&'();^`]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))
    // 点で始まる名前は、設定を置く場所として道具が読み込むことがある。
    .replace(/^[\s.]+/, "")
    // 末尾の点と空白は、Windowsが取り除いて別の名前にしてしまう。
    .replace(/[\s.]+$/, "");
  const extension = path.extname(cleaned);
  const stem = cleaned.slice(0, cleaned.length - extension.length);
  const short = cut(stem, MAX_LENGTH).trimEnd() || "名前なし";
  const result = (short + cut(extension, MAX_EXTENSION)).replace(/[\s.]+$/, "");
  return (isSpecial(result) ? "_" : "") + result + (SHOWN.test(plain(result)) ? "_" : "");
}

const cut = (text: string, length: number) => [...text].slice(0, length).join("");
const plain = (name: string) => name.normalize("NFKC").toUpperCase();

/** そのままの名前で置くと、Windowsやほかの道具が、ただのファイルではないものとして扱うか。 */
function isSpecial(name: string): boolean {
  const upper = plain(name);
  // 横線で始まる名前は、命令の後に書くと、オプションとして読まれる。
  if (/^[\p{Pd}\u2212]/u.test(name)) return true;
  return DEVICE.test((upper.split(".")[0] ?? "").trimEnd()) || LOADED.has(upper) || RUNS.test(upper);
}

/** 同じ名前のファイルを上書きしないための、番号付きの名前。 */
export function numberedName(name: string, number: number): string {
  if (number <= 1) return name;
  const extension = path.extname(name);
  return `${name.slice(0, name.length - extension.length)} (${number})${extension}`;
}

/** `target` が `folder` の中にあるか。両方とも、リンクをたどった後の絶対パスで渡す。 */
export function isInside(folder: string, target: string): boolean {
  const relative = path.relative(folder, target);
  return relative !== "" && relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
}
