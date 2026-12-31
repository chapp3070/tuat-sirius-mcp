import { describe, expect, it } from "vitest";
import { checkAuthor, checkFileName, checkLine, checkText } from "../../scripts/check-public.ts";

// 違反の見本をそのまま書くと、この試験のファイル自身が検査に掛かるので、つなげて作る。
const join = (...parts: string[]) => parts.join("");

describe("公開前の検査（PUB-03、AC12）", () => {
  it.each([
    ["学籍番号の形をした数字", join("番号は1234", "5678901です")],
    ["TUAT-IDの形をした文字", join("ID: s123", "456t")],
    ["科目のIDの形をした文字", join("/portal/site/2026_", "01_AB12")],
    ["LMSのIDの形をした文字", join("0f8fad5b-d9cb-", "469f-a165-70867728950e")],
    ["メールアドレス", join("someone@", "st.go.tuat.ac.jp")],
    ["メールアドレス", join("someone@", "xn--wgv71a.xn--wgv71a119e")],
    ["Cookieの値", join("SAKAI2SESSIONID=", "0123456789abcdef-0123")],
    ["Cookieの値", join('["SAKAI2SESSIONID", "', '0123456789abcdef-0123"]')],
    ["秘密の値の形をした文字", join("gh", "p_0123456789abcdefghij")],
    ["秘密の値の形をした文字", join("-----BEGIN RSA PRIVATE", " KEY-----")],
    ["PCのユーザー名を含む場所", join("C:\\Us", "ers\\someone\\a.txt")],
    ["PCのユーザー名を含む場所", join("C:\\\\Us", "ers\\\\someone\\\\a.txt")],
    ["LMSから取得した画面", join('<div class="Mrp', 'hs-container">')],
  ])("%s を見つける", (kind, text) => {
    expect(checkText("a.md", `1行目\n${text}`)).toContainEqual({ where: "a.md:2", kind });
  });

  it("手元の一覧にある語は、全角と半角、大文字と小文字、空白が違っても見つける", () => {
    expect(checkLine("ＡＢＣ 概論の課題", ["abc概論"])).toEqual(["手元の一覧にある語"]);
  });

  it("合成データの値や、よくある文字の並びは認める", () => {
    for (const text of [
      "99999999999",
      "x999999z",
      "2099_01_TEST01",
      "taro.shiken@example.ac.jp",
      "a+b@mail.example.com",
      "taro@xn--eckwd4c7c.xn--zckzah",
      "0a1b2c3d-0000-4000-8000-000000000001",
      "zod@4.6.7 と @types/node@24.19.5",
      '"integrity": "sha512-12345678901abcdefg=="',
      "1234567890123",
      "%LOCALAPPDATA%\\tuat-sirius-mcp",
    ]) {
      expect(checkLine(text), text).toEqual([]);
    }
  });

  it("見つけた文字そのものは、結果に含めない", () => {
    const text = join("番号は1234", "5678901です");
    expect(JSON.stringify(checkText("a.md", text))).not.toMatch(/\d{4}/);
  });

  it("想定していない種類のファイルや、個人情報の入った名前を見つける", () => {
    for (const name of ["a.har", "docs/screen.png", "cookies.txt", ".env", "session.bin"]) {
      expect(checkFileName(name), name).toHaveLength(1);
    }
    for (const name of ["src/a.ts", "LICENSE", ".github/workflows/ci.yml"]) expect(checkFileName(name)).toEqual([]);
    expect(checkFileName(join("2026_", "01_AB12.md"))).toHaveLength(1);
  });

  it("コミットの作者に、GitHubの代わりのアドレスだけを認める", () => {
    expect(checkAuthor("abc", "user", "1+user@users.noreply.github.com")).toEqual([]);
    expect(checkAuthor("abc", "user", "someone@example.com")).toHaveLength(1);
  });

  it("コミットの作者の名前にある、手元の一覧の語を見つける", () => {
    expect(checkAuthor("abc", "Taro Shiken", "noreply@github.com", ["taroshiken"])).toEqual([
      { where: "コミット abc", kind: "手元の一覧にある語" },
    ]);
  });
});
