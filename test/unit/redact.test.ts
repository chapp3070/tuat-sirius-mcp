import { describe, expect, it } from "vitest";
import { INITIAL_KINDS } from "../../src/privacy/policy.ts";
import { createRedactor } from "../../src/privacy/redact.ts";

const identity = { names: ["試験　太郎"], ids: ["99999999999", "x999999z"] };
const policy = { kinds: INITIAL_KINDS, courses: {} };
const redact = (value: string) => createRedactor(identity, policy).redact(value);

describe("本人の情報を伏せる（PRIV-05）", () => {
  it.each(["試験　太郎", "試験太郎", "試験 太郎", "太郎 試験", "太郎・試験", "太郎, 試験", "試\u3000験\n太郎"])(
    "氏名の書き方「%s」",
    (name) => {
      expect(redact(`提出者：${name}さん`)).toBe("提出者：［本人の氏名］さん");
    },
  );

  it.each([
    "99999999999",
    "９９９９９９９９９９９",
    "x999999z",
    "X999999Z",
    "ｘ９９９９９９ｚ",
    "999999",
    "199999999999",
  ])("番号の書き方「%s」", (id) => {
    expect(redact(`番号 ${id}。`)).toBe("番号 ［本人のID］。");
  });

  it.each(["taro.shiken@example.ac.jp", "a+b@mail.example.com", "ａ＠example．com"])("メールアドレス「%s」", (mail) => {
    expect(redact(`連絡先は${mail}です`)).toBe("連絡先は［メールアドレス］です");
  });

  it.each([
    "taro.shiken%40example.ac.jp",
    "taro.shiken%2540example.ac.jp",
    "taro.shiken@\u200bexample.ac.jp",
    "taro.shiken @ example.ac.jp",
    "taro.shiken@ example.com",
    "taro@xn--eckwd4c7c.xn--zckzah",
  ])("書き方を変えたメールアドレス「%s」", (mail) => {
    expect(redact(mail)).toBe("［メールアドレス］");
  });

  it("メールアドレスに続けて書かれた文字があっても伏せる", () => {
    expect(redact("taro@example.com042-000-0000")).toBe("［メールアドレス］042-000-0000");
  });

  it.each([
    "締切 1/15 @23.59",
    "y = X @ w.T",
    "y_hat = A @ B.reshape(3, 1)",
    ["import functools", "@functools.wraps(f)"].join("\n"),
    "npm install react@18.2.0",
    "https://cdn.example.com/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css",
    "https://www.example.com/maps/@35.69,139.52,17z",
    "Instagram @tuat.koho",
  ])("メールアドレスではない「@」は伏せない：%j", (text) => {
    expect(redact(text)).toBe(text);
  });

  it.each([
    "試験\u200b太郎",
    "試\u2060験　太\u00ad郎",
    "試験（太郎）",
    "試験／太郎",
    "試験_太郎",
    "試験-太郎",
    "太郎　―　試験",
    "試験（しけん）太郎（たろう）",
    "試（し）験（けん）太郎",
    "試験太郎（しけん　たろう）",
    "%E8%A9%A6%E9%A8%93%20%E5%A4%AA%E9%83%8E",
    "%25E8%25A9%25A6%25E9%25A8%2593%25E5%25A4%25AA%25E9%2583%258E",
  ])("書き方を変えた氏名「%s」", (name) => {
    expect(redact(name)).toMatch(/^［本人の氏名］）?$/);
  });

  it.each(["9999-9999-999", "99999 999999", "9999–9999−999", "9999\u200b9999999", "x-999999-z", "%39".repeat(11)])(
    "区切りや符号で書き方を変えた番号「%s」",
    (id) => {
      expect(redact(id)).toBe("［本人のID］");
    },
  );

  it("よくある異体字と、濁点を分けた文字を、同じ字として扱う", () => {
    const { redact: hide } = createRedactor({ names: ["髙﨑　ガク"], ids: [] }, policy);
    for (const name of ["高崎ガク", "髙崎 ｶﾞｸ", "高﨑カ\u3099ク"]) expect(hide(name), name).toBe("［本人の氏名］");
  });

  it.each([
    "瀬瀨",
    "慎愼",
    "渋澁",
    "会會",
    "寛寬",
    "譲讓",
    "将將",
    "郷鄕",
    "県縣",
    "衛衞",
    "厳嚴",
    "宝寶",
    "秋秌",
    "角⻆",
  ])("氏名の旧字と異体字を、同じ字として扱う：%s", (pair) => {
    const [now = "", old = ""] = [...pair];
    expect(createRedactor({ names: [`${old}川　太${old}`], ids: [] }, policy).redact(`${now}川太${now}`)).toBe(
      "［本人の氏名］",
    );
  });

  it("登録されている氏名に異体字を選ぶ見えない印があっても、印のない氏名を伏せる", () => {
    const { redact: hide } = createRedactor({ names: ["辻\u{e0100}　太郎"], ids: [] }, policy);
    for (const name of ["辻太郎", "辻\u{e0100}太郎"]) expect(hide(name)).toBe("［本人の氏名］");
  });

  it("姓と名が漢字1字ずつなら、ふつうの語に当たりやすい逆の順では伏せない", () => {
    const { redact: hide } = createRedactor({ names: ["林　森"], ids: [] }, policy);
    expect(hide("林森さんは森林科学を学ぶ")).toBe("［本人の氏名］さんは森林科学を学ぶ");
  });

  it("ローマ字の氏名は、語の順が違っても伏せ、別の単語の一部には当てない", () => {
    const { redact: hide } = createRedactor({ names: ["Shiken Ta"], ids: [] }, policy);
    for (const name of ["Shiken Ta", "TA SHIKEN", "Ta, Shiken", "ＳＨＩＫＥＮ　ＴＡ"]) {
      expect(hide(`氏名: ${name}。`), name).toBe("氏名: ［本人の氏名］。");
    }
    for (const text of ["shiken table", "delta shiken", "Shiken", "ta"]) expect(hide(text)).toBe(text);
  });

  it("文の区切りをまたいで、別の語とつなげない", () => {
    for (const text of ["これは試験。太郎という名の町", "試験、太郎山"]) expect(redact(text)).toBe(text);
  });

  it("URLの引数のうち、伏せるものがない部分は、符号化したまま残す", () => {
    const url = "https://example.com/a%20b?q=%E8%AC%9B%E7%BE%A9&x=%zz";
    expect(redact(`資料 ${url} を見る`)).toBe(`資料 ${url} を見る`);
  });

  it("1つのURLの中で、符号を重ねた数が違っても、両方を伏せる", () => {
    const code = encodeURIComponent;
    const inner = `https://b.example/?n=${code("試験太郎")}`;
    expect(redact(`https://a.example/?m=${code("taro@example.ac.jp")}&next=${code(inner)}`)).toBe(
      "https://a.example/?m=［メールアドレス］&next=https://b.example/?n=［本人の氏名］",
    );
  });

  it("画面に出ない文字を除いたことを、別に伝える", () => {
    const redactor = createRedactor(identity, policy);
    expect(redactor.redact({ title: "課題\u200b1" })).toEqual({ title: "課題1" });
    expect(redactor.hiddenTextRemoved).toBe(false);
    expect(redactor.redact(["課題\u{e0041}2"])).toEqual(["課題2"]);
    expect(redactor.hiddenTextRemoved).toBe(true);
  });

  it.each([
    ["@のない英数字", "a".repeat(1_000_000)],
    ["@の続く文字", "a@".repeat(500_000)],
    ["数字の続く文字", "9".repeat(1_000_000)],
    ["姓だけが続く文字", "試験 ".repeat(300_000)],
    ["空白と記号の続く文字", `試験${" -".repeat(400_000)}`],
    ["符号の続く文字", "%25".repeat(300_000)],
    ["濁点の続く文字", "\u3099".repeat(500_000)],
    ["読みがなのかっこの続く文字", "試（し".repeat(200_000)],
    ["空白とかっこの続く文字", `試験${" ".repeat(400_000)}（`],
    ["点の続くアドレス", `a@${"a.".repeat(400_000)}`],
    ["番号と区切りの続く文字", "9-".repeat(400_000)],
  ])("%sがあっても、すぐに調べ終える", (_name, text) => {
    const start = performance.now();
    redact(text);
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("関係のない文字は変えない", () => {
    for (const text of ["試験の範囲は太郎山の地図", "12345678", "2099-12-31", "99999", "第1回 ＡＢＣ ①㍿", "a@b", ""]) {
      expect(redact(text)).toBe(text);
    }
  });

  it("前後の文字を、元の書き方のまま残す", () => {
    expect(redact("㈱ＡＢＣ　試験太郎（９９９９９９９９９９９）\r\nﾊﾝｶｸ")).toBe(
      "㈱ＡＢＣ　［本人の氏名］（［本人のID］）\r\nﾊﾝｶｸ",
    );
  });

  it("入れ子の中の文字列も伏せ、文字列でない値は変えない", () => {
    const { redact: all } = createRedactor(identity, policy);
    expect(all({ a: ["試験太郎", 1, null, { b: "x999999z", c: true }] })).toEqual({
      a: ["［本人の氏名］", 1, null, { b: "［本人のID］", c: true }],
    });
  });

  it("本人が許可した種類は伏せず、伏せた種類を控える（PRIV-03）", () => {
    const kinds = { ...INITIAL_KINDS, own_name: true };
    const redactor = createRedactor(identity, { kinds, courses: {} });
    expect(redactor.redact("試験太郎 99999999999 a@example.com")).toBe("試験太郎 ［本人のID］ ［メールアドレス］");
    expect([...redactor.hidden]).toEqual(["student_id"]);
  });

  it("姓と名の間に記号のある文字列を、正規表現として扱わない", () => {
    const odd = createRedactor({ names: ["(.*) [a-z]+"], ids: [] }, policy);
    expect(odd.redact("abc (.*)[a-z]+ def")).toBe("abc ［本人の氏名］ def");
  });
});
