import { describe, expect, it } from "vitest";
import { parseTotpSecret, totp } from "../../src/auth/totp.ts";
import { type Course, inTerm, termOf } from "../../src/lms/courses.ts";
import type { SiteId } from "../../src/net/endpoints.ts";
import { addDays, currentTerm, dateJst, daysBetween, formatJst } from "../../src/time.ts";
import { referenceTotp } from "../mock/server.ts";

describe("日時（LMS-04）", () => {
  it("日本時間で、年から分までと時差を書く", () => {
    expect(formatJst(new Date("2099-12-31T14:59:59Z"))).toBe("2099-12-31T23:59+09:00");
    expect(dateJst(new Date("2099-12-31T15:00:00Z"))).toBe("2100-01-01");
  });

  it("日付の計算", () => {
    expect(addDays("2099-12-31", 30)).toBe("2100-01-30");
    expect(daysBetween("2099-02-27", "2099-03-01")).toBe(2);
    expect(daysBetween("2099-03-01", "2099-02-27")).toBe(-2);
  });
});

describe("年度と学期（LMS-01）", () => {
  it.each([
    ["2099-03-31T23:59:59+09:00", 2098, 2],
    ["2099-04-01T00:00:00+09:00", 2099, 1],
    ["2099-09-30T23:59:59+09:00", 2099, 1],
    ["2099-10-01T00:00:00+09:00", 2099, 2],
    ["2099-12-31T23:59:59+09:00", 2099, 2],
    ["2100-01-01T00:00:00+09:00", 2099, 2],
  ])("%s は%i年度の学期%i", (when, year, semester) => {
    expect(currentTerm(new Date(when))).toEqual({ year, semester });
  });

  it("科目のIDから読む。形が違えば null", () => {
    expect(termOf("2099_01_TEST01")).toEqual({ year: 2099, semester: 1 });
    expect(termOf("2099_02_TEST01")).toEqual({ year: 2099, semester: 2 });
    expect(termOf("2099_09_TEST01")).toEqual({ year: 2099, semester: null });
    expect(termOf("0a1b2c3d-0000-4000-8000-000000000000")).toEqual({ year: null, semester: null });
  });

  it("学期が分からない科目は省かない", () => {
    const course = (id: string): Course => ({ id: id as SiteId, name: "", isCourse: true, ...termOf(id) });
    const now = new Date("2099-05-01T00:00:00+09:00");
    const ids = ["2099_01_A", "2099_02_B", "2098_01_C", "2099_09_D", "project"];
    const pick = (term: string) => ids.filter((id) => inTerm(course(id), term, now));
    expect(pick("current")).toEqual(["2099_01_A", "2099_09_D", "project"]);
    expect(pick("2099-2")).toEqual(["2099_02_B", "2099_09_D", "project"]);
    expect(pick("all")).toEqual(ids);
  });
});

describe("認証コード", () => {
  // RFC 6238の付録Bの値を、6桁に縮めたもの。
  const secret = parseTotpSecret("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ") as Buffer;
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20_000_000_000, "353130"],
  ])("%i秒の値", (seconds, code) => {
    expect(totp(secret, new Date(seconds * 1000))).toBe(code);
    expect(referenceTotp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", Math.floor(seconds / 30))).toBe(code);
  });

  it("秘密鍵の書き方の違いを受け付け、違う形は受け付けない", () => {
    expect(parseTotpSecret("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq==")).toEqual(secret);
    for (const text of ["", "short", "GEZDGNBVGY3TQOJ1", "https://example.com/abcdefgh", "あ".repeat(20)]) {
      expect(parseTotpSecret(text)).toBeNull();
    }
  });
});
