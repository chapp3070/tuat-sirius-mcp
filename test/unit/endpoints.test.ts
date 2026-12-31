import { describe, expect, it } from "vitest";
import { IDP_ORIGIN, LIMITS, LMS_ORIGIN, LOGIN_ASSET_HOSTS } from "../../src/constants.ts";
import { createEndpoints, parseSiteId, type SiteId } from "../../src/net/endpoints.ts";

const site = "2099_01_TEST01" as SiteId;
const placement = "00000000-0000-4000-8000-000000000001";
const e = createEndpoints(LMS_ORIGIN);

describe("呼び出してよいURLの一覧（SEC-01、SEC-02）", () => {
  it("作れるURLは、ここに書いたものだけである", () => {
    const urls = {
      session: e.session(),
      user: e.user(),
      sites: e.sites(),
      memberships: e.memberships(),
      assignments: e.assignments(),
      announcements: e.announcements(),
      calendar: e.calendar("2099-04-01", "2099-04-30"),
      sitePages: e.sitePages(site),
      listCurrent: e.assignmentList(site, placement, "current"),
      listAll: e.assignmentList(site, placement, "all"),
      listNext: e.assignmentList(site, placement, "next"),
      resources: e.resources(site),
      lessons: e.lessons(site),
      lesson: e.lesson("12"),
      file: e.file(site, `/access/content/group/${site}/a.pdf`),
    };
    // 作り口が増えたら、この試験を必ず見直す。
    expect(Object.keys(e).sort()).toEqual(
      [...new Set(Object.keys(urls).map((k) => (k.startsWith("list") ? "assignmentList" : k)))].sort(),
    );
    expect(Object.fromEntries(Object.entries(urls).map(([k, v]) => [k, v.href.replace(LMS_ORIGIN, "")]))).toEqual({
      session: "/direct/session/current.json",
      user: "/direct/user/current.json",
      sites: "/direct/site.json?_limit=200",
      memberships: "/direct/membership.json?_limit=200",
      assignments: "/direct/assignment/my.json",
      announcements: "/direct/announcement/user.json?n=200&d=365",
      calendar: "/direct/calendar/my.json?firstDate=2099-04-01&lastDate=2099-04-30",
      sitePages: `/direct/site/${site}/pages.json`,
      listCurrent: `/portal/site/${site}/tool/${placement}?panel=Main`,
      listAll: `/portal/site/${site}/tool/${placement}?panel=Main&sakai_action=doChange_pagesize&selectPageSize=200`,
      listNext: `/portal/site/${site}/tool/${placement}?panel=Main&sakai_action=doList_next`,
      resources: `/direct/content/site/${site}.json`,
      lessons: `/direct/lessons/site/${site}.json`,
      lesson: "/direct/lessons/lesson/12.json",
      file: `/access/content/group/${site}/a.pdf`,
    });
  });

  it("接続先はHTTPSの決めたホストだけである", () => {
    expect([LMS_ORIGIN, IDP_ORIGIN]).toEqual(["https://lms.sirius.tuat.ac.jp", "https://tuat.ex-tic.com"]);
    expect(LOGIN_ASSET_HOSTS).toEqual(["cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"]);
  });

  it.each(["", "a/b", "../x", "a%2fb", "a&b", "a?b", "~user", "あ", "a.b", "x".repeat(100)])(
    "科目のIDとして %j を受け付けない",
    (value) => expect(parseSiteId(value)).toBeNull(),
  );

  it.each([
    ["ほかの科目", "/access/content/group/2099_01_OTHER/a.pdf"],
    ["名前が前方一致する科目", `/access/content/group/${site}9/a.pdf`],
    ["外へ出る指定", `/access/content/group/${site}/../2099_01_OTHER/a.pdf`],
    ["符号化して外へ出る指定", `/access/content/group/${site}/%2e%2e/2099_01_OTHER/a.pdf`],
    ["符号化した区切り", `/access/content/group/${site}/..%2f2099_01_OTHER/a.pdf`],
    ["逆向きの区切り", `/access/content/group/${site}/..\\2099_01_OTHER\\a.pdf`],
    ["後ろに引数を付けた、外へ出る指定", `/access/content/group/${site}/..;/2099_01_OTHER/a.pdf`],
    ["引数の印を符号化した、外へ出る指定", `/access/content/group/${site}/..%3Bx/2099_01_OTHER/a.pdf`],
    ["点と引数の印を符号化した、外へ出る指定", `/access/content/group/${site}/%2e%2e%3b/2099_01_OTHER/a.pdf`],
    ["復号できない名前", `/access/content/group/${site}/%ff.pdf`],
    ["符号化した逆向きの区切り", `/access/content/group/${site}/%5c..%5ca.pdf`],
    ["別のホスト", `https://example.com/access/content/group/${site}/a.pdf`],
    ["HTTPのLMS", `http://lms.sirius.tuat.ac.jp/access/content/group/${site}/a.pdf`],
    ["ファイル以外の機能", `/portal/site/${site}`],
    ["利用者の領域", "/access/content/user/x/a.pdf"],
    ["フォルダー", `/access/content/group/${site}/sub/`],
    ["読めないURL", "https://"],
  ])("ファイルの場所として、%s を受け付けない", (_name, location) => {
    expect(() => e.file(site, location)).toThrow();
  });

  it("LMSが返したURLから、引数と既定のポートを落とす", () => {
    const url = e.file(site, `${LMS_ORIGIN}:443/access/content/attachment/${site}/x/%E3%81%82.pdf?panel=Main#top`);
    expect(url.href).toBe(`${LMS_ORIGIN}/access/content/attachment/${site}/x/%E3%81%82.pdf`);
  });

  it("識別子や日付の形が違えば、URLを作らない", () => {
    expect(() => e.assignmentList(site, "x&sakai_action=doSave", "current")).toThrow();
    expect(() => e.lesson("1/../2")).toThrow();
    expect(() => e.calendar("2099-04-01&x=1", "2099-04-30")).toThrow();
  });
});

it("本番の上限は要件の値である（LOAD-01、LOAD-02、LOAD-04、COM-03）", () => {
  expect(LIMITS.intervalMs).toBeGreaterThanOrEqual(1_000);
  expect(LIMITS).toMatchObject({ maxRequests: 40, callMs: 45_000, cacheMs: 300_000 });
  expect(LIMITS.loginWaitMs).toBeLessThan(LIMITS.callMs);
});
