// 公開するファイルに、個人情報や、実在の科目の情報が混ざっていないかを調べる（要件定義書のPUB-03、AC12）。
// 見つけた文字は、CIの記録に残らないように表示しない。場所と種類だけを出す。
import { execFileSync, execSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export interface Problem {
  where: string;
  kind: string;
}

interface Pattern {
  kind: string;
  regex: RegExp;
  /** 合成データや、公開してよいと決めた値。 */
  allowed?: RegExp;
}

const PATTERNS: readonly Pattern[] = [
  { kind: "学籍番号の形をした数字", regex: /(?<![\w+/=.-])\d{11}(?![\w+/=-])/g, allowed: /^9{11}$/ },
  { kind: "TUAT-IDの形をした文字", regex: /(?<![\w+/=-])[a-z]\d{6}[a-z](?![\w+/=-])/gi, allowed: /^x999999z$/i },
  { kind: "科目のIDの形をした文字", regex: /(?<!\d)20\d\d_\d\d_\w+/g, allowed: /^20(?:98|99)_/ },
  {
    kind: "LMSのIDの形をした文字",
    regex: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    allowed: /^[0-9a-f]{8}-0000-4000-8000-[0-9a-f]{12}$/i,
  },
  {
    kind: "メールアドレス",
    regex: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.(?:xn--[\w-]+|[a-z]{2,}(?!\w))/gi,
    // `xn--zckzah`（「テスト」）は、試験のために予約されていて、実在しない。
    allowed:
      /@(?:(?:[\w-]+\.)*(?:example\.(?:com|ac\.jp)|xn--zckzah)|users\.noreply\.github\.com)$|^noreply@(?:github|anthropic)\.com$/i,
  },
  { kind: "Cookieの値", regex: /(?:SAKAI2SESSIONID|_shibsession_[0-9a-f]{8,})["']?\s*[=:,]\s*["']?[0-9a-f_-]{16,}/gi },
  {
    kind: "秘密の値の形をした文字",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|sk-ant-)\w{16,}|\beyJ[\w-]{16,}\.\w/g,
  },
  { kind: "PCのユーザー名を含む場所", regex: /[a-z]:(?:\\+|\/)users(?:\\+|\/)(?![<%$])[\w.-]+/gi },
  {
    kind: "LMSから取得した画面",
    regex: /class=["'][^"']*Mrphs-|<meta name=["']_idp_authn_id|portal\.loggedIn\s*[=:]/g,
  },
];

/** 置いてよいファイルの種類。画像、教材、通信の記録などが紛れ込むのを防ぐ。 */
const FILE_TYPES = new Set([".ts", ".js", ".mjs", ".json", ".md", ".yml"]);
const FILE_NAMES = new Set(["LICENSE", ".gitignore", ".gitattributes"]);

const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s/g, "");

/** 1行の中に見つけた問題の種類。`words` は、手元の一覧に書いた、公開してはいけない語。 */
export function checkLine(line: string, words: readonly string[] = []): string[] {
  const kinds = PATTERNS.filter(({ regex, allowed }) =>
    [...line.matchAll(regex)].some(([found]) => !allowed?.test(found)),
  ).map(({ kind }) => kind);
  const folded = words.length > 0 ? fold(line) : "";
  if (words.some((word) => folded.includes(word))) kinds.push("手元の一覧にある語");
  return kinds;
}

export function checkText(where: string, text: string, words: readonly string[] = []): Problem[] {
  return text
    .split("\n")
    .flatMap((line, index) => checkLine(line, words).map((kind) => ({ where: `${where}:${index + 1}`, kind })));
}

export function checkFileName(name: string, words: readonly string[] = []): Problem[] {
  const base = path.posix.basename(name);
  const known = FILE_NAMES.has(base) || FILE_TYPES.has(path.posix.extname(base));
  const kinds = [...(known ? [] : ["想定していない種類のファイル"]), ...checkLine(name, words)];
  return kinds.map((kind) => ({ where: name, kind }));
}

export function checkAuthor(commit: string, name: string, email: string, words: readonly string[] = []): Problem[] {
  const known = /@users\.noreply\.github\.com$|^noreply@github\.com$/i.test(email);
  const kinds = [...(known ? [] : ["作者のメールアドレス"]), ...checkLine(name, words)];
  return kinds.map((kind) => ({ where: `コミット ${commit}`, kind }));
}

/** 氏名や科目名のように、形では見分けられない語の一覧。1行に1つずつ書く。公開できないので、Gitには入れない。 */
const WORDS_FILE = ".check-public-words.txt";
const PACKED = /^dist\/|^(?:README|PRIVACY|SECURITY)\.md$|^LICENSE$|^package\.json$/;

/** 公開し得る履歴。退避（stash）や、開発の道具が別の場所に残す控えは送られないので、調べない。 */
const PUBLISHABLE = ["--branches", "--tags", "--remotes"];

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 2 ** 30 });

/** 公開するファイル。まだGitに追加していないものと、npmにだけ入るもの（`dist`）を含む。 */
function checkFiles(words: readonly string[]): { count: number; problems: Problem[] } {
  const listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  const output = execSync("npm pack --dry-run --json --ignore-scripts", { encoding: "utf8" });
  // npm 11は配列、npm 12は名前をキーにしたオブジェクトで返す。
  const [pack] = Object.values(JSON.parse(output)) as { files: { path: string }[] }[];
  const packed = pack?.files.map((file) => file.path) ?? [];
  const problems = packed
    .filter((name) => !PACKED.test(name))
    .map((where) => ({ where, kind: "npmに入れると決めていないファイル" }));
  if (!packed.includes("dist/main.js")) problems.push({ where: "dist", kind: "先に npm run build が要る" });
  const names = [...new Set([...listed, ...packed])].filter((name) => existsSync(name));
  for (const name of names) {
    problems.push(...checkFileName(name, words), ...checkText(name, readFileSync(name, "utf8"), words));
  }
  return { count: names.length, problems };
}

/** 過去のコミット。消したファイルや書き換えた行も、履歴には残る。 */
function checkHistory(words: readonly string[]): { count: number; problems: Problem[] } {
  const commits = git("rev-list", ...PUBLISHABLE)
    .split("\n")
    .filter(Boolean);
  if (commits.length === 0) return { count: 0, problems: [] };
  const problems: Problem[] = [];
  for (const line of git("log", ...PUBLISHABLE, "--format=%h%x00%an%x00%ae%n%h%x00%cn%x00%ce")
    .split("\n")
    .filter(Boolean)) {
    const [commit = "", name = "", email = ""] = line.split("\0");
    problems.push(...checkAuthor(commit, name, email, words));
  }
  const names = git("log", ...PUBLISHABLE, "-m", "--format=", "--name-only", "-z")
    .split("\0")
    .filter(Boolean);
  for (const name of new Set(names)) problems.push(...checkFileName(name, words));
  const patch = git("log", ...PUBLISHABLE, "-m", "--format=commit %h%n%B", "-p", "-U0", "--no-color", "--no-ext-diff");
  let where = "";
  for (const line of patch.split("\n")) {
    const commit = /^commit ([0-9a-f]+)$/.exec(line)?.[1];
    if (commit) where = `コミット ${commit}`;
    // 差分の見出しにあるハッシュ値は調べない。行頭の + と - は、値の一部と間違えないように除く。
    else if (!/^(?:index|diff|@@) /.test(line)) {
      problems.push(...checkLine(line.replace(/^[+-]/, ""), words).map((kind) => ({ where, kind })));
    }
  }
  return { count: commits.length, problems };
}

function readWords(): { words: string[]; problems: Problem[] } {
  const words = existsSync(WORDS_FILE) ? readFileSync(WORDS_FILE, "utf8").split("\n").map(fold).filter(Boolean) : [];
  // CIには一覧を置けない。手元では、一覧を作り忘れたまま「問題なし」と読み違えないように、失敗にする。
  const forgotten = words.length === 0 && !process.env.CI;
  return { words, problems: forgotten ? [{ where: WORDS_FILE, kind: "公開してはいけない語の一覧がない" }] : [] };
}

function main(): void {
  const { words, problems } = readWords();
  const files = checkFiles(words);
  const history = checkHistory(words);
  const all = [...problems, ...files.problems, ...history.problems];
  const found = new Set(all.map(({ where, kind }) => `${where}　${kind}`));
  for (const line of found) console.error(line);
  console.log(
    `ファイル${files.count}個、コミット${history.count}件、手元の一覧の語${words.length}個で調べました。問題は${found.size}件です。`,
  );
  process.exitCode = found.size > 0 ? 1 : 0;
}

// import.meta.main は、24.2.0より前のNode.jsにない。使うと、何も調べないまま成功したことになる。
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) main();
