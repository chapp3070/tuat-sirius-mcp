import { afterEach, describe, expect, it } from "vitest";
import { TOOL_IDS } from "../../src/lms/places.ts";
import { course, uuid, world } from "../mock/world.ts";
import { type Data, startApp, type TestApp } from "../support/app.ts";

const SITE = "2099_01_TEST01";
const NAME = "sirius_open_in_browser";
let app: TestApp;
afterEach(() => app?.close());

const start = async (extra = {}) => {
  app = await startApp(world([course(SITE, "試験の科目", extra)]));
  app.signIn();
};
const open = async (args: Record<string, unknown>) => (await app.data(NAME, args)) as Data;

describe("LMSの画面を本人のブラウザーで開く（LMS-10）", () => {
  it("科目の中の画面を、種類ごとに開く", async () => {
    await start();
    expect(Object.keys(TOOL_IDS)).toHaveLength(8);
    for (const [screen, toolId] of Object.entries(TOOL_IDS)) {
      const url = `${app.mock.lmsOrigin}/portal/site/${SITE}/page/${uuid(`page:${SITE}:${toolId}`)}`;
      expect(await open({ screen, courseId: SITE }), screen).toEqual({ opened: true, url });
      expect(app.opened.at(-1)).toBe(url);
    }
    const url = `${app.mock.lmsOrigin}/portal/site/${SITE}`;
    expect(await open({ screen: "course", courseId: SITE })).toEqual({ opened: true, url });
  });

  it("LMSの最初の画面は、ログインしていなくても、LMSに接続せずに開く", async () => {
    app = await startApp(world([]));
    expect(await open({ screen: "home" })).toEqual({ opened: true, url: `${app.mock.lmsOrigin}/portal` });
    expect(app.mock.requests()).toEqual([]);
  });

  it("開いた画面の中身は返さない", async () => {
    await start();
    const { envelope } = await app.call(NAME, { screen: "grades", courseId: SITE });
    expect(Object.keys(envelope.data as Data)).toEqual(["opened", "url"]);
    expect(app.mock.requests().some(({ path }) => path.startsWith("/portal"))).toBe(false);
  });

  it.each([
    [{ screen: "assignments" }, "not_found"],
    [{ screen: "course", courseId: "2099_01_OTHER" }, "not_found"],
    [{ screen: "assignments", courseId: SITE }, "no_screen"],
  ])("科目を指定していない、受講していない、その画面がない場合は開かない：%j", async (args, code) => {
    await start({ noAssignmentTool: true });
    expect((await app.call(NAME, args)).envelope.error?.code).toBe(code);
    expect(app.opened).toEqual([]);
  });

  it.each([
    { screen: "https://example.com/" },
    { screen: "home", url: "https://example.com/" },
    { screen: "course", courseId: "https://example.com/" },
    { screen: "course", courseId: "../../access" },
    { screen: "course", courseId: `${SITE}&calc` },
    { screen: "course", courseId: `${SITE}" & calc` },
    { screen: "course", courseId: `${SITE}\n` },
  ])("URLや記号を含む入力 %j は、何も送らずに断る", async (args) => {
    await start();
    expect((await app.call(NAME, args)).isError).toBe(true);
    expect(app.opened).toEqual([]);
    expect(app.mock.requests()).toEqual([]);
  });

  it.each([
    "https://example.com/portal/site/x",
    "javascript:alert(1)",
    `/portal/site/2099_01_OTHER/page/${uuid("p")}`,
    `/portal/site/${SITE}/page/..`,
    `/portal/logout`,
  ])("LMSが科目の外のURL「%s」を返しても、科目の最初の画面を開く", async (url) => {
    await start();
    app.mock.fail(/\/pages\.json$/, {
      kind: "transform",
      body: (body) => JSON.stringify(JSON.parse(body, (key, value) => (key === "url" ? url : value))),
    });
    await open({ screen: "grades", courseId: SITE });
    expect(app.opened).toEqual([`${app.mock.lmsOrigin}/portal/site/${SITE}`]);
  });
});
