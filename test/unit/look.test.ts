import { describe, expect, it } from "vitest";
import { htmlToText } from "../../src/lms/html.ts";
import { HIDDEN_TEXT_WARNING, UNSURE_TEXT_WARNING } from "../../src/text.ts";

const withStyle = (style: string) => htmlToText(`<p>見える<span style="${style}">印</span></p>`);
const removed = { text: "見える", warnings: [HIDDEN_TEXT_WARNING] };
const doubted = { text: "見える印", warnings: [UNSURE_TEXT_WARNING] };
const shown = { text: "見える印", warnings: [] };

/** 書式を変えて、画面で読めなくしたもの。 */
const HIDDEN = {
  表示しない: [
    "display:none",
    "display : NONE !important",
    "display:table-column",
    "color:red;display:none;display:foo",
    "visibility:hidden",
    "visibility:collapse",
    "content-visibility:hidden",
  ],
  透明: ["opacity:0", "opacity:.05", "opacity:5%", "opacity:-1", "opacity:0e0", "filter:opacity(0)"],
  小さい文字: [
    "font-size:0",
    "font-size:1px",
    "font-size:0.1em",
    "font:0/0 a",
    "font:italic 700 1px/2 b",
    "font-size:.01rem",
  ],
  背景と同じ色: [
    "color:white",
    "color:#fff",
    "color:#FFFFFF",
    "color:rgb(255,255,255)",
    "color:rgb(100% 100% 100%)",
    "color:rgb(999,999,999)",
    "color:#fefefe",
    "color:hsl(0,0%,100%)",
    "color:hsl(60deg 100% 99%)",
    "color:snow",
    "color:transparent",
    "color:rgba(0,0,0,0)",
    "color:rgb(0 0 0 / 1%)",
    "color:#0000",
    "-webkit-text-fill-color:transparent;color:black",
    "background:black",
    "background:#000;color:#010101",
    "background-color:navy;color:#000080",
  ],
  画面の外: [
    "position:absolute;left:-9999px",
    "position:fixed;top:-100vh",
    "position:relative;inset:-5000px auto auto 0",
    "text-indent:-9999px",
    "margin-left:-300em",
    "margin-inline-start:-9999px",
    "margin-left:9999px",
    "transform:translateX(-9999px)",
    "translate:-9999px",
  ],
  縮小や切り取り: [
    "transform:scale(0)",
    "transform:scale(1,0)",
    "scale:0",
    "zoom:0",
    "zoom:10%",
    "height:0;overflow:hidden",
    "width:1px;height:1px;overflow:hidden",
    "max-height:0;overflow:hidden",
    "overflow-y:auto;height:0px",
    "position:absolute;clip:rect(0 0 0 0)",
    "position:absolute;clip:rect(1px,1px,1px,1px)",
    "clip-path:inset(50%)",
    "clip-path:circle(0)",
    "clip-path:circle(0 at 50% 50%)",
    "clip-path:polygon(0 0, 0 0, 0 0)",
  ],
};

/** 画面で読めるかどうかを、書式だけでは決められないもの。 */
const UNSURE = {
  読み取れない値: [
    "color:var(--x)",
    "color:hwb(0 100% 0%)",
    "color:oklch(1 0 0)",
    "color:rgb(calc(255) 255 255)",
    "opacity:calc(0)",
    "font-size:calc(0px)",
    "font-size:.1cqw",
    "left:calc(-9999px)",
    "transform:matrix(0,0,0,0,0,0)",
    "transform:rotateX(90deg)",
  ],
  知らない書式: [
    "mask:linear-gradient(transparent,transparent)",
    "mix-blend-mode:screen",
    "offset-path:path('M-999 -999')",
    "font-size-adjust:0",
    "contain:strict",
    "content:url(x.png)",
    "all:initial",
    "animation:x 1s forwards",
    "order:-1",
    "direction:rtl",
    "float:right",
    "position:absolute",
    "color-scheme:dark",
  ],
  薄い色や分からない背景: [
    "color:#eee",
    "color:lightyellow",
    "color:#ffffe0",
    "background:url(x.png);color:white",
    "background:linear-gradient(red,blue);color:#fff",
    "background:currentcolor",
    "background-clip:text",
    "filter:invert(1)",
    "text-shadow:0 0 5px #000;color:#fff",
    "text-decoration:underline 2em #fff",
    "-webkit-text-stroke:9px #fff",
    "box-shadow:inset 0 0 0 99px #000",
  ],
  枠や位置: [
    "line-height:0",
    "height:0",
    "width:1px",
    "max-width:0",
    "height:20px;overflow:hidden",
    "height:20px;overflow:auto",
    "clip-path:inset(10%)",
    "clip-path:inset(0 100% 0 0)",
    "margin-left:-199px",
    "margin-bottom:-9999px;padding-bottom:9999px",
    "position:relative;right:300px",
    "border-left:1500px solid #fff",
    "width:9999px;text-align:right",
    "letter-spacing:-9999px",
    "translate:-50%",
    "scale:3",
    "font-size:6px",
    "font-size:999px",
    "left:-9999px",
    "clip:rect(0 0 0 0)",
  ],
  判定できない長さの値: [
    `transform:${"scale(1)".repeat(25)}translatex(-9999px)`,
    `outline:solid${" ".repeat(195)}40px #fff`,
    `font-family:${"a,".repeat(100)}wingdings`,
  ],
  打ち消し合う指定: [
    "color:#fff!important;color:#000",
    "color:#fff;color:#000",
    "font-size:1px;font-size:20px",
    "background:#fff;background:#000;color:#fff",
    "dis/**/play:none",
    "font-family:'x;color:red",
  ],
};

/** 教員が作る文章や、Wordなどから貼り付けた文章によくある書式。 */
const VISIBLE = [
  "",
  "color:black",
  "color:#ccc",
  "color:gray",
  "color:#0000ff",
  "color:rgb(51, 51, 51)",
  "color:windowtext",
  "color:inherit",
  "color:hsl(0, 100%, 50%)",
  "color:#fff;background:#4472C4",
  "color:white;background-color:rgb(0,0,0)",
  "color:white;background:darkblue",
  "color:white;background:steelblue",
  "color:hsl(0,100%,40%);background:hsl(60,100%,50%)",
  "background:none;color:#333",
  "background:white",
  "background-color:yellow;mso-highlight:yellow",
  "opacity:0.6",
  "font-size:9pt",
  "font-size:0.8em",
  "font-size:small",
  "font:bold 12px/1.5 a",
  "font-weight:700",
  "font-family:'x';mso-list:l0 level1 lfo1",
  "font-family:'Segoe UI',Arial,sans-serif,'Segoe UI Emoji','Segoe UI Symbol'",
  `--x:${"a ".repeat(200)}`,
  "margin-left:36pt;text-indent:-18.0pt",
  "text-indent:-21pt",
  "margin:0 auto",
  "position:relative;top:2px",
  "line-height:150%",
  "line-height:1",
  "line-height:15.0pt;mso-line-height-rule:exactly",
  "letter-spacing:-0.5px",
  "vertical-align:middle;white-space:nowrap",
  "text-align:right",
  "width:100%;height:auto;max-width:600px",
  "overflow:auto",
  "border:1px solid #ccc;border-collapse:collapse;padding:4px 8px",
  "border:solid windowtext 1.0pt;border-top:none",
  "display:inline-block",
];

describe("人が画面で読めない文字を省く（COM-05）", () => {
  it.each(Object.entries(HIDDEN))("%s", (_name, styles) => {
    for (const style of styles) expect(withStyle(style), style).toEqual(removed);
  });

  it("名前や値を分けて書いた指定も読む", () => {
    // ブラウザーと同じように分けられないおそれのある書き方なので、見えるように戻しても警告は残る。
    for (const style of ["dis\\70lay:none", "\\64 isplay:none", "d\\69splay:n\\6fne"]) {
      expect(withStyle(style), style).toEqual(removed);
    }
  });

  it.each(Object.entries(UNSURE))("読めるか分からない文字は、残して警告を付ける：%s", (_name, styles) => {
    for (const style of styles) expect(withStyle(style), style).toEqual(doubted);
  });

  it("ふつうの文章の書式では、何も省かず、警告も付けない", () => {
    for (const style of VISIBLE) expect(withStyle(style), style).toEqual(shown);
  });

  it.each<[string, string]>([
    ["小さい大きさは子で上書きできる", '<div style="font-size:0"><span style="font-size:14px">印</span></div>'],
    ["表の背景の色", '<table bgcolor="#336699"><tr><td><font color="#FFFFFF">印</font></td></tr></table>'],
    [
      "表の見出しの色",
      '<table><tr style="background:#4472C4"><td style="color:white"><p><b>印</b></p></td></tr></table>',
    ],
    ["塗った段落の中の字下げ", '<div style="background:navy;color:white"><p style="margin-left:36pt">印</p></div>'],
    ["塗った文字の入れ子", '<span style="background:#000"><b style="color:#fff">印</b></span>'],
    ["透けた濃い背景", '<div style="background:rgba(0,0,0,0.9);color:white">印</div>'],
    [
      "幅を決めた表の欄",
      '<table><tr><td style="background:navy;color:white;width:40pt;height:12pt">印</td></tr></table>',
    ],
    ["LMSの側の見た目だけを使うクラス", '<p class="MsoNormal">印</p>'],
    ["隠した画像の説明", '<div style="visibility:hidden"><img src=x alt="x"></div>印'],
    [
      "中の文字を画面に出さない要素",
      "<title>x</title><noframes>x</noframes><datalist><option>x</option></datalist><rp>x</rp>印",
    ],
    ["よくある `<body>` の書式", '<body bgcolor="#FFFFFF" text="#000000" style="tab-interval:42.0pt">印</body>'],
  ])("警告を付けない：%s", (_name, html) => {
    expect(htmlToText(html)).toEqual({ text: "印", warnings: [] });
  });

  it.each<[string, string]>([
    ["表示しない指定を子で戻す", '<div style="visibility:hidden">x<span style="visibility:visible">印</span></div>'],
    ["文字の色を子で戻す", '<p style="color:white">x<span style="color:black">印</span></p>'],
    ["font要素の色", '<font color="white">x</font><font color=ffffff>x</font>印'],
    ["背景の色を途中で変える", '<div style="background:#000;color:#fff">印<b style="background:#fff">x</b></div>'],
    ["透けた薄い背景", '<div style="background:rgba(0,0,0,0.01);color:white">x</div>印'],
    ["重ねて薄くした文字", `${'<div style="opacity:.2">'.repeat(3)}x${"</div>".repeat(3)}印`],
    ["重ねて小さくした文字", '<p style="zoom:.3"><b style="zoom:.3">x</b></p>印'],
    ["背景の色が変わらない要素の `bgcolor`", '<div bgcolor="black"><font color="white">x</font></div>印'],
    ["打ち消した背景", '<p style="background:#000;background:transparent;color:#fff">x</p>印'],
    ["閉じたダイアログ", "<dialog>x</dialog><dialog open>印</dialog>"],
    ["hidden属性とpopover属性", "<div hidden>x</div><div popover>x</div>印"],
    ["中を画面に出さない部品", "<progress>x</progress><meter>x</meter>印"],
  ])("省いて警告を付ける：%s", (_name, html) => {
    expect(htmlToText(html)).toEqual({ text: "印", warnings: [HIDDEN_TEXT_WARNING] });
  });

  it.each<[string, string]>([
    ["塗った段落からはみ出す文字", '<div style="background:#000;height:10px"><p style="color:#fff">印</p></div>'],
    [
      "塗った段落の外へずらした文字",
      '<div style="background:#000"><p style="color:#fff;margin-top:-40px">印</p></div>',
    ],
    ["塗った文字の中の段落", '<span style="background:#000"><p style="color:#fff">印</p></span>'],
    ["塗った段落の中の表", '<p style="background:#000;color:#fff">印<table hidden></table></p>'],
    ["LMSの側で色が付くかもしれない文字", '<span class="badge" style="color:#fff">印</span>'],
    ["文字を隠すことの多いクラス", '<span class="note visually-hidden">印</span>'],
    ["本文に付いた書式の規則", "<style>.a{color:#fff}</style><p class=a>印</p>"],
    ["白い文字にした `<body>`", '<body text="white">印</body>'],
    ["並びを逆にした文字", "<bdo dir=rtl>印</bdo>"],
    ["記号の書体", '<font face="Wingdings">印</font>'],
    ["数式", "<math><mfrac><mi>印</mi><mi></mi></mfrac></math>"],
    ["12桁の色", '<font color="#ffffffffffff">印</font>'],
    ["上に重なる要素", '印<div style="position:absolute;inset:0;background:#fff"></div>'],
  ])("残して警告を付ける：%s", (name, html) => {
    const warnings = name === "塗った段落の中の表" ? [] : [UNSURE_TEXT_WARNING];
    expect(htmlToText(html)).toEqual({ text: "印", warnings });
  });

  it("少しずつ重ねてずらした文字も見分ける", () => {
    const nested = (depth: number) => htmlToText(`${'<div style="margin-left:-40px">'.repeat(depth)}印`);
    expect(nested(1).warnings).toEqual([]);
    expect(nested(2)).toEqual({ text: "印", warnings: [UNSURE_TEXT_WARNING] });
    expect(nested(5).text).toBe("");
  });

  it("LMSの画面と同じように、`<p>` の中の表は段落の外にあるとみなす", () => {
    const html = '<p style="background:#000">印<table><tr><td><font color="white">x</font></td></tr></table>';
    expect(htmlToText(html)).toEqual({ text: "", warnings: [HIDDEN_TEXT_WARNING] });
  });

  it("画面に見えないリンクの、リンク先を書かない", () => {
    const url = "https://e.example/?q=x";
    for (const inner of ["", " ", "&nbsp;", "&#8203;", "<s></s>", '<img src=x width=0 height=0 alt="x">']) {
      expect(htmlToText(`印<a href="${url}">${inner}</a>`).text, inner).not.toContain("e.example");
    }
    const white = htmlToText(`印<a href="${url}" style="color:#fff">資料</a>`);
    expect(white).toEqual({ text: "印", warnings: [HIDDEN_TEXT_WARNING] });
    const dark = htmlToText(`<div style="background:#000"><a href="${url}" style="color:#fff">印</a></div>`);
    expect(dark).toEqual({ text: `印（${url}）`, warnings: [] });
  });

  it.each([
    ["空白の続く値", `<p style="background:${"a ".repeat(500_000)}">印</p>`],
    ["かっこの続く値", `<p style="background:${"(".repeat(1_000_000)}">印</p>`],
    ["終わらない注釈", `<p style="${"/*".repeat(500_000)}">印</p>`],
    ["多すぎる指定", `<p style="${`transform:${"translate(".repeat(19)};`.repeat(5_000)}">印</p>`],
    ["感嘆符の続く値", `<p style="color:${"! ".repeat(500_000)}">印</p>`],
    ["数の続く値", `<p style="border:${"1".repeat(500_000)}">印</p>`],
    ["書式の付いた深い入れ子", `${'<div style="color:#333;font-size:1em">'.repeat(30_000)}印`],
    ["多すぎるクラス", `<p class="${"d-".repeat(300_000)}">印</p>`],
  ])("%sがあっても、すぐに読み終える", (_name, html) => {
    const start = performance.now();
    expect(htmlToText(html).text).toBe("印");
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});
