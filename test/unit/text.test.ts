import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseNumbers } from "../../src/cli/terminal.ts";
import { isInside, numberedName, safeFileName } from "../../src/lms/file-name.ts";
import { htmlToText } from "../../src/lms/html.ts";
import { pageOf, splitText } from "../../src/mcp/text-pages.ts";
import { oneLine, removeInvisible } from "../../src/text.ts";

describe("教材のファイル名（SEC-05）", () => {
  it.each([
    ["資料1.pdf", "資料1.pdf"],
    ["../../a.pdf", "_.._a.pdf"],
    ["..\\..\\a.pdf", "_.._a.pdf"],
    ["C:\\Windows\\a.txt", "C__Windows_a.txt"],
    ["a.pdf:stream", "a.pdf_stream"],
    ["CON", "_CON"],
    ["con.txt", "_con.txt"],
    ["NUL.tar.gz", "_NUL.tar.gz"],
    ["com¹.txt", "_com¹.txt"],
    ["name. . .", "name"],
    ["a\u202Efdp.txt", "afdp.txt"],
    ["a\u0000b\nc.txt", "abc.txt"],
    ["", "名前なし"],
    ["...", "名前なし"],
    ["  x.txt", "x.txt"],
    ["main.py", "main.py"],
  ])("%j を %j にする", (name, expected) => {
    expect(safeFileName(name)).toBe(expected);
  });

  it.each([
    ["CLAUDE.md", "_CLAUDE.md"],
    ["claude.MD", "_claude.MD"],
    ["ＣＬＡＵＤＥ．md", "_ＣＬＡＵＤＥ．md"],
    ["CLAUDE.md. ", "_CLAUDE.md"],
    ["CLAUDE\u200b.md", "_CLAUDE.md"],
    ["AGENTS.md", "_AGENTS.md"],
    ["GEMINI.md", "_GEMINI.md"],
    [".mcp.json", "_mcp.json"],
    [".claude", "claude"],
    ["node_modules", "_node_modules"],
    ["package.json", "_package.json"],
    ["desktop.ini", "_desktop.ini"],
    ["git.exe", "_git.exe"],
    ["npx.cmd", "_npx.cmd"],
    ["領収書.pdf.js", "_領収書.pdf.js"],
  ])("AIクライアントや開発の道具が読み込む名前 %j を %j にする", (name, expected) => {
    expect(safeFileName(name)).toBe(expected);
  });

  it.each([
    ["第1回$(ni x).pdf", "第1回＄（ni x）.pdf"],
    ["`a`;b&c.txt", "｀a｀；b＆c.txt"],
    ["100%!^.txt", "100％！＾.txt"],
    ["it's “A” ‘B’ „C‟.txt", "it＇s _A_ ＇B＇ _C_.txt"],
    ["-rf.txt", "_-rf.txt"],
    ["－資料.txt", "_－資料.txt"],
    ["CONIN$", "_CONIN＄"],
  ])("シェルが命令や変数として扱う記号のある名前 %j を %j にする", (name, expected) => {
    expect(safeFileName(name)).toBe(expected);
  });

  it("直した名前は、どの引用符で囲んでも、囲まなくても、PowerShellの命令として動かない", () => {
    const names = ["$(1+1)", "`$x`", "a;1+1", "a&1", "(1+1)", "@(1+1)"].concat(
      [..."'‘’‚‛\"“”„"].map((quote) => `${quote}+(1+1)+${quote}`),
    );
    const paths = names.map((name) => `C:\\${safeFileName(name)}`);
    const lines = paths.flatMap((file) => [`"${file}"`, `'${file}'`, `Write-Output ${file}`]);
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${lines.join("; ")}`;
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      encoding: "utf8",
    });
    expect(output.trim().split(/\r?\n/)).toEqual(paths.flatMap((file) => [file, file, file]));
  });

  it.each([
    ["資料.url", "資料.url_"],
    ["資料.LNK", "資料.LNK_"],
    ["a.scf", "a.scf_"],
    ["a.library-ms", "a.library-ms_"],
    ["a.searchConnector-ms", "a.searchConnector-ms_"],
    ["a.settingcontent-ms", "a.settingcontent-ms_"],
    ["a.ｕｒｌ", "a.ｕｒｌ_"],
    ["curl.txt", "curl.txt"],
  ])("フォルダーを表示しただけで読まれる種類の %j を %j にする", (name, expected) => {
    expect(safeFileName(name)).toBe(expected);
  });

  it("長い名前を、拡張子を残して縮める", () => {
    const name = safeFileName(`${"あ".repeat(300)}.pdf`);
    expect(name).toBe(`${"あ".repeat(120)}.pdf`);
    expect(safeFileName(`x.${"y".repeat(300)}`).length).toBeLessThanOrEqual(141);
  });

  it("同じ名前には番号を付ける", () => {
    expect([1, 2, 10].map((n) => numberedName("a.tar.gz", n))).toEqual(["a.tar.gz", "a.tar (2).gz", "a.tar (10).gz"]);
  });

  it("フォルダーの中かどうかを見分ける", () => {
    expect(isInside("C:\\m", "C:\\m\\a\\b.txt")).toBe(true);
    for (const target of ["C:\\m", "C:\\mm\\a", "C:\\", "D:\\m\\a", "C:\\m\\..\\x"]) {
      expect(isInside("C:\\m", target)).toBe(false);
    }
  });
});

describe("本文を文字に直す", () => {
  it("段落、改行、箇条書き、表、リンクを読める形にする", () => {
    const html = `<p>1行目<br>2行目</p><ul><li>項目</li></ul><table><tr><td>a</td><td>b</td></tr></table>
      <p><a href="https://example.com/x">資料</a>と<a href="https://example.com/y">https://example.com/y</a></p>`;
    expect(htmlToText(html).text).toBe(
      "1行目\n2行目\n・項目\na\tb\n資料（https://example.com/x）とhttps://example.com/y",
    );
  });

  it("プログラムなどの整形済みの部分は、改行と字下げを残す", () => {
    const html =
      "<p>次を  直す。</p><pre>\nfor i in range(3):\n    print(i)\n\n<code>end\u00a0= 1</code></pre><p>以上  です</p>";
    expect(htmlToText(html).text).toBe("次を 直す。\nfor i in range(3):\n    print(i)\n\nend = 1\n以上 です");
  });

  it("スクリプト、コメント、埋め込みの中身と、危険なリンク先を出さない", () => {
    const html = `<p>本文<!-- MARK --></p><script>MARK</script><style>MARK</style><iframe>MARK</iframe>
      <a href="javascript:MARK">押す</a>`;
    expect(htmlToText(html).text).toBe("本文\n［埋め込み］ 押す");
  });

  it.each([
    ["取り消し線", "締切は<s>1月10日</s>1月17日です", "締切は［取り消し線：1月10日］1月17日です"],
    ["書式で引いた取り消し線", '<span style="text-decoration: line-through">古い</span>新', "［取り消し線：古い］新"],
    ["上付きと下付き", "1.0×10<sup>6</sup>、2<sup>10</sup>点、H<sub>2</sub>O", "1.0×10^(6)、2^(10)点、H_(2)O"],
    ["中身のない印", "a<sup></sup>b<s> </s>c", "abc"],
    ["ふりがな", "<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>", "漢字（かんじ）"],
    ["折りたたみ", "<details><summary>題</summary>中身</details>後", "題\n中身\n後"],
    ["字下げと空行", "<p>for:</p><p>&nbsp;&nbsp;print</p><p>&nbsp;</p><p>　次</p>", "for:\n  print\n\n　次"],
    [
      "番号",
      "<ol><li>一<li>二<ol type=a><li>あ<li>い</ol><li>三</ol><ul><li>点</ul>",
      "1. 一\n2. 二\na. あ\nb. い\n3. 三\n・点",
    ],
    ["途中からの番号", "<ol start=5><li>五<li value=9>九<li>十</ol>", "5. 五\n9. 九\n10. 十"],
    ["逆順の番号", "<ol reversed><li>二<li>一</ol>", "2. 二\n1. 一"],
    [
      "番号の書き方",
      `<ol type=I start=4><li>x</ol><ol style="list-style-type:upper-alpha" start=28><li>x</ol><ol start=-1><li>x</ol>`,
      "IV. x\nAB. x\n-1. x",
    ],
    [
      "表の空欄",
      "<table><tr><td><p>回</p><td><p>公開</p><td><p>締切</p><tr><td>1<td>&nbsp;<td>1/17</table>",
      "回\t公開\t締切\n1\t\t1/17",
    ],
    ["初めの欄が空の表", "<table><tr><td><td>公開<tr><td>1<td>1/10</table>", "\t公開\n1\t1/10"],
    [
      "上の行から続く欄",
      "<table><tr><td rowspan=2>前半<td>1回<td>1/10<tr><td>2回<td>1/17<tr><td colspan=2>予備<td>1/24</table>",
      "前半\t1回\t1/10\n〃\t2回\t1/17\n予備\t\t1/24",
    ],
    ["右端の続く欄", "<table><tr><td>1<td rowspan=2>同<tr><td>2<tr><td>3<td>別</table>", "1\t同\n2\t〃\n3\t別"],
    ["枠に使った表", "<table><tr><td><p>1行目</p><p>2行目</p></table>", "1行目\n2行目"],
    ["表の中のプログラム", "<table><tr><td>1<td><pre>if a:\n  b</pre></table>", "1\tif a:\n  b"],
    [
      "埋め込み",
      `<iframe src="https://e.example/form"></iframe><video><source src="//e.example/a.mp4"></video><object data="a.swf">x</object>`,
      "［埋め込み：https://e.example/form］［埋め込み：https://e.example/a.mp4］［埋め込み］",
    ],
    [
      "文章に直接書かれた図",
      "前<svg><title>題</title><text>x</text></svg><svg width=0><text>x</text></svg>後",
      "前［画像］後",
    ],
    ["画面を分ける指定で始まる文章", "<frameset></frameset>一<p>二</p>", "一\n二"],
    [
      "見えない埋め込み",
      `印<iframe src="https://e.example/x" width="0"></iframe><embed hidden src="https://e.example/x">`,
      "印",
    ],
  ])("書式だけで表された意味を補う：%s", (_name, html, text) => {
    expect(htmlToText(html)).toEqual({ text, warnings: [] });
  });

  it.each([
    ["深い入れ子", "<div>".repeat(50_000), "</div>".repeat(50_000)],
    ["深い入れ子の表", "<table><tr><td>".repeat(10_000), ""],
    ["隠した深い入れ子", `<div>見える</div>${"<div hidden>".repeat(20_000)}`, ""],
    ["空の欄が続く表", `<table><tr>${"<td></td>".repeat(50_000)}<td>`, "</td></tr></table>"],
    ["入れ子の番号", "<ol reversed><li>".repeat(20_000), ""],
    ["深い入れ子の取り消し線", `${"<s>".repeat(50_000)}</s>`, ""],
    ["リンクの続く表", `<table>${'<tr><td><a href="https://e.example/"><table>'.repeat(10_000)}`, ""],
  ])("%sがあっても、すぐに読み終える", (_, before, after) => {
    const start = performance.now();
    expect(htmlToText(`${before}見える${after}`).text).toContain("見える");
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it("続く欄の指定が多くても、すぐに読み終える", () => {
    const row = `<tr>${"<td rowspan=1000 colspan=1000>".repeat(50)}</tr>`;
    const start = performance.now();
    htmlToText(`<table>${`${row}${"<tr></tr>".repeat(100)}`.repeat(300)}</table>`);
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it("閉じていないタグで要素が増え続ける文章は、読むのをやめる", () => {
    // 閉じていない書式は、段落が変わるたびに、すべて付け直される。
    const fonts = Array.from({ length: 2_000 }, (_, size) => `<font size=${size}>`).join("");
    const html = `<p>${fonts}${"<p>x".repeat(2_000)}`;
    const start = performance.now();
    expect(() => htmlToText(html)).toThrow(expect.objectContaining({ code: "unexpected_format" }));
    expect(performance.now() - start).toBeLessThan(3_000);
  });

  it("書式のない文章の記号を失わない", () => {
    expect(htmlToText("a &lt; b &amp;&amp; c &gt; d").text).toBe("a < b && c > d");
  });
});

describe("画面に出ない文字（COM-05）", () => {
  it("取り除き、ふつうの文章に入らないものがあったかを伝える", () => {
    const tagged = [..."ignore"].map((char) => String.fromCodePoint(0xe0000 + (char.codePointAt(0) ?? 0))).join("");
    expect(removeInvisible(`課題${tagged}1`)).toEqual({ text: "課題1", suspicious: true });
    expect(removeInvisible("a\u202eb\u2066c")).toEqual({ text: "abc", suspicious: true });
    expect(removeInvisible("👨\u200d👩 ❤\ufe0f \ufeff葛\u{e0100}")).toEqual({ text: "👨👩 ❤ 葛", suspicious: false });
    expect(removeInvisible("f\u2061(x)\u2062y")).toEqual({ text: "f(x)y", suspicious: false });
    expect(removeInvisible("1行目\r\n\t2行目")).toEqual({ text: "1行目\r\n\t2行目", suspicious: false });
  });

  it("端末に出す1行には、端末を操作する文字と改行を残さない", () => {
    expect(oneLine("科目\u001b[2J\u0007A\r\n1. 別の\u202e科目 ")).toBe("科目[2JA 1. 別の科目");
  });
});

describe("長い本文のページ分け（COM-04）", () => {
  it("つなぐと元に戻り、どのページも上限を超えず、文字の途中で切らない", () => {
    const text = `${"あいうえお😀\n".repeat(400)}${"漢".repeat(3000)}`;
    const parts = splitText(text, 1000);
    expect(parts.join("")).toBe(text);
    for (const part of parts) {
      expect(Buffer.byteLength(part)).toBeLessThanOrEqual(1000);
      expect(part.isWellFormed()).toBe(true);
    }
    expect(parts[0]?.endsWith("\n")).toBe(true);
  });

  it("空の文章は1ページ", () => expect(splitText("", 10)).toEqual([""]));

  it("続きの値を読む", () => {
    expect([undefined, "p2", "p15"].map(pageOf)).toEqual([1, 2, 15]);
    for (const cursor of ["p0", "2", "p-1", "abc.1", ""]) expect(() => pageOf(cursor)).toThrow("cursor_expired");
  });
});

describe("番号の入力", () => {
  it.each([
    ["1,3-5", [1, 3, 4, 5]],
    ["２、１", [1, 2]],
    ["3 3", [3]],
    ["", []],
    ["0", null],
    ["6", null],
    ["5-3", null],
    ["x", null],
    ["1-", null],
  ])("%j", (text, expected) => expect(parseNumbers(text, 5)).toEqual(expected));
});
