import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { formatJst } from "../../src/time.ts";
import type { Fault } from "../mock/server.ts";
import {
  announcement,
  assignment,
  course,
  DAY,
  event,
  HOUR,
  type MockAssignment,
  type MockCourse,
  NOW,
  world,
} from "../mock/world.ts";
import { type Data, type Reply, startApp, type TestApp } from "../support/app.ts";
import { passTime } from "../support/clock.ts";
import { thisTerm } from "../support/everything.ts";

let app: TestApp;
afterEach(() => app?.close());

const MAX_BYTES = 30_000;
const MINUTE = 60_000;
const CACHE_MS = 5 * MINUTE;
const SESSION = "/direct/session/current.json";
const start = async (courses: MockCourse[], extra: Parameters<typeof startApp>[1] = {}) => {
  app = await startApp(world(courses), extra);
  app.signIn();
};
const size = (reply: Reply) => Buffer.byteLength(JSON.stringify(reply.envelope));
const items = (reply: Reply): Data[] => (reply.envelope.data as Data).items;
const titles = (reply: Reply) => items(reply).map((item) => item.title);

/**
 * 続きがなくなるまで読む。1回ごとの応答の大きさと、要求の数も確かめる。
 * 何も読めないうちに時間が切れたら、応答の案内のとおりに、同じ引数で呼び直す。
 */
async function readAll(name: string, args: Record<string, unknown> = {}): Promise<{ rows: Data[]; replies: Reply[] }> {
  const replies: Reply[] = [];
  let retries = 20;
  let cursor: string | undefined;
  for (;;) {
    const before = app.mock.requests().length;
    const reply = await app.call(name, { ...args, ...(cursor ? { cursor } : {}) });
    if (reply.envelope.error?.code === "timeout" && retries > 0) {
      retries -= 1;
      continue;
    }
    expect(reply.envelope.error, reply.raw).toBeNull();
    expect(size(reply)).toBeLessThan(MAX_BYTES);
    expect(app.mock.requests().length - before).toBeLessThanOrEqual(app.options.limits.maxRequests);
    replies.push(reply);
    cursor = reply.envelope.nextCursor ?? undefined;
    if (!cursor) return { rows: replies.flatMap(items), replies };
    expect(replies.length).toBeLessThan(200);
  }
}

describe("課題の一覧", () => {
  const manyCourses = () =>
    Array.from({ length: 60 }, (_, c) => {
      const id = `2099_01_C${String(c).padStart(2, "0")}`;
      // 科目の中と科目の間で、締切の順をばらばらにする。
      return course(id, `科目${c}`, {
        assignments: Array.from({ length: 3 }, (_, a) =>
          assignment(`課題${c}-${a}`, { dueAt: NOW + ((c * 37 + a * 53) % 97) * HOUR + HOUR, closeAt: NOW + 30 * DAY }),
        ),
      });
    });

  it("60科目を続きの値でつなぐと、欠けも重なりもなく、締切の順になる（LMS-02、COM-03、LOAD-02）", async () => {
    await start(manyCourses());
    const { rows, replies } = await readAll("lms_list_assignments");
    expect(replies.length).toBeGreaterThan(2);
    expect(replies.slice(0, -1).every(({ envelope }) => envelope.status === "partial")).toBe(true);
    expect(replies.at(-1)?.envelope).toMatchObject({ status: "ok", missing: [] });
    expect(new Set(rows.map((row) => row.assignmentId)).size).toBe(180);
    expect(rows).toHaveLength(180);
    const dues = rows.map((row) => row.dueAt);
    expect(dues).toEqual([...dues].sort());
    // 続きがあるとき、読めなかった理由も分かる。
    expect(replies[0]?.envelope.missing).toEqual([{ courseId: null, reason: "timeout" }]);
  });

  it("時間が足りなくても、読めたところまで返して続けられる", async () => {
    await start(manyCourses().slice(0, 12), { limits: { callMs: 250 } });
    app.mock.fail(/\/portal\/site\//, { kind: "delay", ms: 40 });
    const { rows, replies } = await readAll("lms_list_assignments");
    expect(replies.length).toBeGreaterThan(2);
    expect(new Set(rows.map((row) => row.assignmentId)).size).toBe(36);
    expect(rows).toHaveLength(36);
  });

  it("続きの値を付けずに呼び直しても、読み終えた科目は読み直さない", async () => {
    await start(manyCourses().slice(0, 30), { limits: { maxRequests: 15 } });
    const first = await app.call("lms_list_assignments");
    expect(first.envelope.status).toBe("partial");
    let last = first;
    for (let i = 0; i < 20 && last.envelope.missing.length > 0; i += 1) last = await app.call("lms_list_assignments");
    expect(items(last).slice(0, items(first).length)).toEqual(items(first));
    const screens = app.mock.requests(/^\/portal\/site\//).map(({ path }) => path);
    expect(screens).toHaveLength(30);
    expect(new Set(screens).size).toBe(30);
  });

  it("要求の数を使い切る前に止まり、ログインを確かめ直してから0件と答える（AUTH-05、LOAD-02）", async () => {
    const courseId = thisTerm("A");
    const courses = [course(courseId, "科目A")];
    await start(courses);
    const empty = await app.call("lms_list_assignments", { courseId });
    expect(empty.envelope).toMatchObject({ status: "ok", data: { items: [] } });
    const needed = app.mock.requests().length;
    expect(app.mock.requests().at(-1)?.path).toBe(SESSION);
    await app.close();

    await start(courses, { limits: { maxRequests: needed - 1 } });
    const { rows, replies } = await readAll("lms_list_assignments", { courseId });
    expect(replies.map(({ envelope }) => envelope.status)).toEqual(["partial", "ok"]);
    expect(rows).toEqual([]);
  });

  it("ほかの一覧の続きの値は使えない", async () => {
    await start(manyCourses().slice(0, 30));
    const cursor = (await app.call("lms_list_assignments")).envelope.nextCursor;
    expect(cursor).not.toBeNull();
    for (const name of ["lms_list_courses", "lms_list_announcements", "lms_list_events"]) {
      expect((await app.call(name, { cursor })).envelope.error?.code, name).toBe("cursor_expired");
    }
  });

  it("同じ続きの値なら、同じ結果を返す。使えない値は cursor_expired", async () => {
    await start(manyCourses().slice(0, 30));
    const first = await app.call("lms_list_assignments");
    const cursor = first.envelope.nextCursor;
    const second = await app.call("lms_list_assignments", { cursor });
    const again = await app.call("lms_list_assignments", { cursor });
    expect(items(again)).toEqual(items(second).slice(0, items(again).length));
    for (const bad of ["x", "abcdefghijkl.0", `${cursor}9999`, "p2"]) {
      expect((await app.call("lms_list_assignments", { cursor: bad })).envelope.error?.code).toBe("cursor_expired");
    }
  });

  const one = (items: MockAssignment[]) => [course(thisTerm("A"), "科目A", { assignments: items })];

  it("画面に出ている課題だけを、提出状態と一緒に返す（LMS-03）", async () => {
    await start(
      one([
        assignment("レポート1", { status: "submitted", submittedAt: NOW - HOUR }),
        assignment("レポート10", { status: "submitted_late", submittedAt: NOW - HOUR, dueAt: NOW + 2 * DAY }),
        assignment("レポート11", { onScreen: false }),
        assignment("採点された課題", { status: "graded", dueAt: NOW + 4 * DAY }),
      ]),
    );
    const reply = await app.call("lms_list_assignments");
    expect(reply.envelope).toMatchObject({ status: "ok", missing: [] });
    expect(items(reply).map((row) => [row.title, row.state])).toEqual([
      ["レポート10", "submitted_late"],
      ["レポート1", "submitted"],
      ["採点された課題", "graded"],
    ]);
    expect(items(reply)[1]).toMatchObject({
      submittedAt: formatJst(NOW - HOUR),
      format: "text_and_attachments",
      resubmission: false,
      stateText: expect.stringContaining("提出日時"),
    });
    expect(reply.raw).not.toContain("レポート11");
  });

  it("1科目に201件あっても、2ページ目まで読む", async () => {
    await start(one(Array.from({ length: 201 }, (_, i) => assignment(`課題${i}`, { dueAt: NOW + DAY + i * 60_000 }))));
    const { rows } = await readAll("lms_list_assignments");
    expect(new Set(rows.map((row) => row.title)).size).toBe(201);
    expect(rows.at(-1)?.title).toBe("課題200");
  });

  it("課題のない科目を指定したら、画面を確かめてから0件と答える", async () => {
    await start(one([]));
    const { envelope } = await app.call("lms_list_assignments", { courseId: thisTerm("A") });
    expect(envelope).toMatchObject({ status: "ok", data: { items: [] }, missing: [] });
    expect(app.mock.requests(/^\/portal\/site\//)).toHaveLength(1);
  });

  it.each([-9, 1])(
    "画面の日時が日本時間と%i時間ずれていたら、APIの締切を返し、本人に確かめてもらうよう伝える（LMS-04）",
    async (hours) => {
      const dueAt = NOW + HOUR / 2;
      await start(
        one([
          assignment("締切が近い", { dueAt, status: "submitted", submittedAt: NOW - HOUR }),
          assignment("締切が遠い", { dueAt: NOW + 3 * DAY }),
        ]),
      );
      app.mock.fail(/^\/portal\/site\//, { kind: "list", shiftMs: hours * HOUR });
      const reply = await app.call("lms_list_assignments");
      expect(reply.envelope).toMatchObject({
        status: "partial",
        missing: [{ courseId: thisTerm("A"), reason: "unmatched" }],
      });
      expect(items(reply)).toMatchObject([
        // 画面の締切を信じると締切後になるときは、どちらとも決めない。
        { title: "締切が近い", dueAt: formatJst(dueAt), phase: hours < 0 ? "unknown" : "open", submittedAt: null },
        { title: "締切が遠い", dueAt: formatJst(NOW + 3 * DAY), phase: "open", submittedAt: null },
      ]);
      const { courseId, assignmentId } = items(reply)[1];
      expect((await app.call("lms_get_assignment", { courseId, assignmentId })).envelope).toMatchObject({
        status: "partial",
        missing: [{ courseId, reason: "unmatched" }],
      });
    },
  );

  it("APIと結び付かない課題は、締切を過ぎていても、受付が終わったとは言わない", async () => {
    const past = assignment("締切を過ぎた", { dueAt: NOW - HOUR, closeAt: NOW + DAY });
    await start(one([past, assignment("締切の前")]));
    app.mock.fail("/direct/assignment/my.json", {
      kind: "transform",
      body: (body) => body.replaceAll("締切を過ぎた", "前の題名"),
    });
    const reply = await app.call("lms_list_assignments");
    expect(reply.envelope.missing).toEqual([{ courseId: thisTerm("A"), reason: "unmatched" }]);
    expect(items(reply)).toMatchObject([
      { title: "締切を過ぎた", phase: "unknown", closeAt: null, format: null, resubmission: null },
      { title: "締切の前", phase: "open" },
    ]);
  });

  it("課題の画面がない科目があれば、欠けとはせずに知らせる。後から画面が加われば読む", async () => {
    const target = course(thisTerm("A"), "科目A", { assignments: [assignment("a")], noAssignmentTool: true });
    await start([target]);
    const { envelope } = await app.call("lms_list_assignments");
    expect(envelope).toMatchObject({ status: "ok", data: { items: [] }, missing: [] });
    expect(envelope.warnings).toEqual([
      expect.stringContaining(`課題の画面がない科目があります（courseId: ${target.id}）`),
    ]);
    // 案内のとおりに、科目の画面を開ける。
    const detail = { courseId: target.id, assignmentId: assignment("a").id };
    expect((await app.call("lms_get_assignment", detail)).envelope.error).toMatchObject({
      code: "no_screen",
      nextStep: expect.stringContaining("course"),
    });
    const opened = await app.call("sirius_open_in_browser", { screen: "course", courseId: target.id });
    expect(opened.envelope.status).toBe("ok");
    expect(app.mock.requests(/\/pages\.json$/)).toHaveLength(1);
    target.noAssignmentTool = false;
    passTime(CACHE_MS);
    const reply = await app.call("lms_list_assignments");
    expect(reply.envelope.status).toBe("ok");
    expect(titles(reply)).toEqual(["a"]);
  });

  it("見つけた画面の場所は覚えておき、その画面を読めなくなったら調べ直す", async () => {
    await start(one([assignment("a")]));
    const pages = /\/pages\.json$/;
    await app.call("lms_list_assignments");
    passTime(CACHE_MS);
    expect(titles(await app.call("lms_list_assignments"))).toEqual(["a"]);
    expect(app.mock.requests(pages)).toHaveLength(1);
    passTime(CACHE_MS);
    app.mock.fail(/^\/portal\/site\//, { kind: "status", status: 404 }, { times: 1 });
    expect((await app.call("lms_list_assignments")).envelope.missing).toHaveLength(1);
    expect(titles(await app.call("lms_list_assignments"))).toEqual(["a"]);
    expect(app.mock.requests(pages)).toHaveLength(2);
  });

  it("件数が合わなければ、欠けがあることを伝える（LMS-03）", async () => {
    await start(one([assignment("a"), assignment("b")]));
    app.mock.fail(/\/portal\/site\//, { kind: "list", total: 3 });
    const { envelope } = await app.call("lms_list_assignments");
    expect(envelope).toMatchObject({
      status: "partial",
      missing: [{ courseId: thisTerm("A"), reason: "count_mismatch" }],
    });
  });

  it.each<[string, Fault, string]>([
    ["画面の作りが変わった", { kind: "list", noHeaders: true }, "unexpected_format"],
    ["JSONの代わりにHTMLが返る", { kind: "html" }, "unexpected_format"],
    ["LMSのエラー", { kind: "status", status: 500 }, "server_error"],
    ["表示を認めない", { kind: "status", status: 403 }, "forbidden"],
  ])("1科目だけ読めなくても、ほかの科目を返し、呼び直すと読み直す：%s", async (_name, fault, reason) => {
    const [a, b] = [thisTerm("A"), thisTerm("B")];
    await start([
      course(a, "科目A", { assignments: [assignment("a")] }),
      course(b, "科目B", { assignments: [assignment("b")] }),
    ]);
    app.mock.fail(new RegExp(`^/portal/site/${a}/`), fault);
    const reply = await app.call("lms_list_assignments");
    expect(reply.envelope).toMatchObject({ status: "partial", missing: [{ courseId: a, reason }], nextCursor: null });
    expect(titles(reply)).toEqual(["b"]);
    expect(reply.raw).not.toContain("MARK-ERROR-BODY");
    app.mock.clearFaults();
    const retried = await app.call("lms_list_assignments");
    expect(retried.envelope).toMatchObject({ status: "ok", missing: [] });
    expect(titles(retried).sort()).toEqual(["a", "b"]);
  });

  it("初めは受付中の課題だけを、過去の学期の科目も含めて返す。all は終わったものも含む", async () => {
    await start([
      course("2098_01_OLD", "前の年度の科目", { assignments: [assignment("まだ受付中")] }),
      course(thisTerm("A"), "今の科目", {
        assignments: [
          assignment("締切を過ぎたが受付中", { dueAt: NOW - HOUR }),
          assignment("受付終了", { dueAt: NOW - 2 * DAY, closeAt: NOW - DAY }),
        ],
      }),
    ]);
    const open = await app.call("lms_list_assignments");
    expect(items(open).map((row) => [row.title, row.phase])).toEqual([
      ["締切を過ぎたが受付中", "late_open"],
      ["まだ受付中", "open"],
    ]);
    const current = await app.call("lms_list_assignments", { range: "all" });
    expect(titles(current)).toEqual(["受付終了", "締切を過ぎたが受付中"]);
    const everything = await app.call("lms_list_assignments", { range: "all", term: "all" });
    expect(titles(everything)).toHaveLength(3);
    const old = await app.call("lms_list_assignments", { range: "all", term: "2098-1" });
    expect(titles(old)).toEqual(["まだ受付中"]);
  });

  it("受付が終わった後でも、本人が提出できる課題は、受付終了とは言わずに最後に並べる", async () => {
    const past = { submittedAt: NOW - 5 * DAY, dueAt: NOW - 3 * DAY, closeAt: NOW - 2 * DAY };
    await start(
      one([
        assignment("締切が先の課題", { dueAt: NOW + 2 * DAY }),
        assignment("提出して終わった課題", { ...past, status: "submitted" }),
        assignment("返却されて終わった課題", { ...past, status: "returned" }),
        assignment("出さずに終わった課題", { ...past, status: "not_started" }),
        assignment("返却されて、もう一度出せる課題", { ...past, status: "returned", canSubmit: true }),
        assignment("もう一度出せると表示された課題", { ...past, status: "resubmission_allowed" }),
        assignment("締切の前", { status: "submitted", submittedAt: NOW - HOUR, canSubmit: true }),
      ]),
    );
    const again = [
      { title: "もう一度出せると表示された課題", phase: "unknown", state: "resubmission_allowed" },
      { title: "返却されて、もう一度出せる課題", phase: "unknown", state: "returned" },
    ];
    const byTitle = (rows: Data[]) => [...rows].sort((a, b) => (a.title < b.title ? -1 : 1));
    const open = items(await app.call("lms_list_assignments"));
    expect(open.slice(0, 2)).toMatchObject([
      { title: "締切が先の課題", phase: "open" },
      { title: "締切の前", phase: "open" },
    ]);
    expect(byTitle(open.slice(2))).toMatchObject(byTitle(again));
    // 決められている受付終了は、そのまま返す。
    expect(open[2]).toMatchObject({ dueAt: formatJst(past.dueAt), closeAt: formatJst(past.closeAt) });
    const all = items(await app.call("lms_list_assignments", { range: "all" }));
    expect(all).toHaveLength(7);
    expect(all.filter(({ phase }) => phase === "closed")).toHaveLength(3);
    expect(byTitle(all.slice(5))).toMatchObject(byTitle(again));
  });

  it("受付が終わった課題しかない科目でも、科目を指定すれば、本人が提出できる課題を見つける", async () => {
    const again = assignment("返却された課題", {
      status: "returned",
      dueAt: NOW - DAY,
      closeAt: NOW - DAY,
      canSubmit: true,
    });
    await start(one([again]));
    expect(items(await app.call("lms_list_assignments", { courseId: thisTerm("A") }))).toMatchObject([
      { title: "返却された課題", phase: "unknown" },
    ]);
  });

  it("締切や受付終了をまたいだら、控えから返すときも、受付中かどうかを決め直す（COM-07）", async () => {
    const at = Date.now() + 2 * MINUTE;
    const soon = assignment("もうすぐ受付終了", { dueAt: at, closeAt: at });
    // 提出し直せる課題でも、画面を読んだ後に受付が終わったなら、終わったと言える。
    const sent = assignment("提出し直せた課題", { dueAt: at, closeAt: at, status: "submitted", canSubmit: true });
    await start(one([soon, sent, assignment("もうすぐ締切", { dueAt: at, closeAt: at + HOUR })]));
    const phases = async (args: Record<string, unknown> = {}) =>
      Object.fromEntries(items(await app.call("lms_list_assignments", args)).map((row) => [row.title, row.phase]));
    expect(await phases()).toEqual({ もうすぐ受付終了: "open", 提出し直せた課題: "open", もうすぐ締切: "open" });
    app.mock.dateOffsetMs = 4 * MINUTE;
    passTime(4 * MINUTE);
    expect(await phases()).toEqual({ もうすぐ締切: "late_open" });
    expect(await phases({ range: "all" })).toEqual({
      もうすぐ受付終了: "closed",
      提出し直せた課題: "closed",
      もうすぐ締切: "late_open",
    });
    const detail = await app.call("lms_get_assignment", { courseId: thisTerm("A"), assignmentId: soon.id });
    expect(detail.envelope.data).toMatchObject({ phase: "closed" });
    expect(app.mock.requests(/^\/portal\/site\//)).toHaveLength(1);
  });

  it("続きの値で読んでも、5分より前に読んだ内容は返さない（LOAD-04）", async () => {
    const list = Array.from({ length: 6 }, (_, i) => assignment(`課題${i}`, { dueAt: NOW + (i + 1) * DAY }));
    await start(one(list), { limits: { pageBytes: 1_200 } });
    await app.call("lms_list_assignments", { courseId: thisTerm("A") });
    for (const item of list) Object.assign(item, { status: "submitted", submittedAt: NOW });
    passTime(CACHE_MS - MINUTE);
    const first = await app.call("lms_list_assignments");
    const { nextCursor } = first.envelope;
    expect(items(first)[0]).toMatchObject({ state: "not_started" });
    expect((await app.call("lms_list_assignments", { cursor: nextCursor })).envelope.status).toBe("partial");
    passTime(MINUTE);
    const late = await app.call("lms_list_assignments", { cursor: nextCursor });
    expect(late.envelope.error?.code).toBe("cursor_expired");
    const { rows } = await readAll("lms_list_assignments");
    expect(rows.map((row) => row.state)).toEqual(list.map(() => "submitted"));
  });

  it("続きの値と一緒に別の科目を指定されたら、続きを返さない", async () => {
    const [a, b] = [thisTerm("A"), thisTerm("B")];
    const many = (name: string) => Array.from({ length: 6 }, (_, i) => assignment(`${name}${i}`));
    await start([course(a, "科目A", { assignments: many("a") }), course(b, "科目B", { assignments: many("b") })], {
      limits: { pageBytes: 1_200 },
    });
    const { nextCursor: cursor } = (await app.call("lms_list_assignments", { courseId: a })).envelope;
    expect(cursor).not.toBeNull();
    const other = await app.call("lms_list_assignments", { courseId: b, cursor });
    expect(other.envelope.error?.code).toBe("cursor_expired");
    for (const args of [{ cursor }, { courseId: a, cursor }]) {
      const rows = items(await app.call("lms_list_assignments", args));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(({ courseId }) => courseId === a)).toBe(true);
    }
  });

  it("締切と受付終了を別の項目で、日本時間で返す（LMS-04）", async () => {
    const dueAt = Date.parse("2099-12-31T14:59:00Z");
    await start(one([assignment("a", { dueAt, closeAt: dueAt + HOUR }), assignment("b", { dueHidden: true })]));
    const reply = await app.call("lms_list_assignments");
    expect(items(reply)).toMatchObject([
      { title: "a", dueAt: "2099-12-31T23:59+09:00", closeAt: "2100-01-01T00:59+09:00" },
      { title: "b", dueAt: null },
    ]);
  });

  it("受付が終わったかはLMSの時計で判定し、PCの時計が1分より大きくずれていれば知らせる", async () => {
    await start(
      one([
        assignment("LMSでは終わった", { dueAt: NOW + 5 * 60_000, closeAt: NOW + 5 * 60_000 }),
        assignment("受付中", { dueAt: NOW + 20 * 60_000 }),
      ]),
    );
    app.mock.dateOffsetMs = 10 * 60_000;
    const reply = await app.call("lms_list_assignments");
    expect(titles(reply)).toEqual(["受付中"]);
    expect(reply.envelope.warnings).toEqual([expect.stringMatching(/約10分遅れて/)]);
    app.mock.dateOffsetMs = -30_000;
    app.signIn();
    expect((await app.call("lms_list_assignments")).envelope.warnings).toEqual([]);
  });

  it("英語の画面でも同じ結果になる（COMPAT-05）", async () => {
    const courses = one([assignment("a", { status: "submitted", submittedAt: NOW - HOUR }), assignment("b")]);
    await start(courses);
    const ja = items(await app.call("lms_list_assignments"));
    app.mock.world = world(courses, { lang: "en" });
    app.signIn();
    const en = items(await app.call("lms_list_assignments"));
    const plain = (rows: Data[]) => rows.map(({ stateText: _, ...row }) => row);
    expect(plain(en)).toEqual(plain(ja));
  });
});

describe("ほかの一覧", () => {
  it("科目を学期で絞る（LMS-01）", async () => {
    await start([
      course(thisTerm("A"), "今の科目"),
      course("2098_01_OLD", "前の科目"),
      course("0a1b2c3d-0000-4000-8000-000000000000", "学科の連絡", { type: "project", role: "access" }),
    ]);
    const current = items(await app.call("lms_list_courses"));
    expect(current.map((row) => [row.courseName, row.isCourse])).toEqual([
      ["今の科目", true],
      ["学科の連絡", false],
    ]);
    expect(items(await app.call("lms_list_courses", { term: "all" }))).toHaveLength(3);
    expect(items(await app.call("lms_list_courses", { term: "2098-1" }))).toMatchObject([
      { courseId: "2098_01_OLD", year: 2098, semester: 1 },
      { year: null, semester: null },
    ]);
  });

  it("お知らせを新しい順に並べ、上限に達していれば欠けを伝える（COM-04）", async () => {
    const many = Array.from({ length: 210 }, (_, i) =>
      announcement(`お知らせ${i} ${"長い題名".repeat(20)}`, { createdOn: NOW - i * HOUR }),
    );
    await start([course(thisTerm("A"), "科目A", { announcements: many })]);
    const { rows, replies } = await readAll("lms_list_announcements", { term: "all" });
    expect(rows).toHaveLength(200);
    expect(replies.length).toBeGreaterThan(1);
    expect(replies.at(-1)?.envelope).toMatchObject({
      status: "partial",
      missing: [{ courseId: null, reason: "limit" }],
      warnings: [expect.stringContaining(`${formatJst(NOW - 199 * HOUR)} より前`)],
    });
    const posted = rows.map((row) => row.postedAt);
    expect(posted).toEqual([...posted].sort().reverse());
  });

  it("お知らせが上限に達していても、頼まれた学期の初めより前まで読めていれば、欠けとはしない", async () => {
    const months = (count: number, first: number) =>
      Array.from({ length: count }, (_, i) => announcement(`${first + i}`, { createdOn: NOW - (first + i) * DAY }));
    // 今の学期の5件と、それより古い200件。学期の長さは、読めた一番古い日までの199日より短い。
    const now = thisTerm("A");
    const lastYear = Number(now.slice(0, 4)) - 1;
    const [old, odd] = [`${lastYear}_01_OLD`, "0a1b2c3d-0000-4000-8000-000000000000"];
    await start([
      course(now, "今の科目", { announcements: months(5, 0) }),
      course(old, "前の科目", { announcements: months(200, 5) }),
      course(odd, "学期の分からない科目"),
    ]);
    const limit = [{ courseId: null, reason: "limit" }];
    const note = [expect.stringContaining(`${formatJst(NOW - 199 * DAY)} より前`)];
    const read = async (args: Record<string, unknown>) =>
      (await readAll("lms_list_announcements", args)).replies.at(-1)?.envelope;
    for (const args of [{}, { courseId: now }]) {
      expect(await read(args), JSON.stringify(args)).toMatchObject({ status: "ok", missing: [], warnings: note });
    }
    for (const args of [{ term: "all" }, { term: `${lastYear}-1` }, { courseId: old }, { courseId: odd }]) {
      expect(await read(args), JSON.stringify(args)).toMatchObject({ missing: limit, warnings: note });
    }
  });

  it("学生以外の役割の科目を省いたら、科目の数だけを伝える（AUTH-08）", async () => {
    const own = course(thisTerm("A"), "科目A", { events: [event("a")] });
    const other = course(thisTerm("B"), "教える側の科目", {
      role: "Teaching Assistant",
      events: [event("b"), event("c")],
    });
    await start([own, other]);
    const excluded = expect.stringMatching(/^学生以外の役割.*1件省きました。$/);
    // 省いた予定の数は伝えない。期間を変えて尋ねると、予定のある日が分かってしまう。
    for (const name of ["lms_list_courses", "lms_list_assignments", "lms_list_announcements", "lms_list_events"]) {
      expect((await app.call(name)).envelope.warnings, name).toEqual([excluded]);
    }
    expect(titles(await app.call("lms_list_events"))).toEqual(["a"]);
    expect((await app.call("lms_list_events", { courseId: own.id })).envelope.warnings).toEqual([]);
  });

  it("予定の期間を確かめ、決めた項目だけを返す（LMS-09）", async () => {
    await start([
      course(thisTerm("A"), "科目A", {
        events: [
          event("後", { at: NOW + 2 * DAY, type: "Deadline" }),
          event("先", { durationMs: HOUR, type: "Exam", creator: "MARK" }),
        ],
      }),
    ]);
    const reply = await app.call("lms_list_events", { from: "2099-04-01", to: "2099-04-30" });
    expect(items(reply)).toMatchObject([
      { title: "先", type: "Exam", startAt: formatJst(NOW + DAY), endAt: formatJst(NOW + DAY + HOUR) },
      { title: "後", type: "Deadline", endAt: null },
    ]);
    expect(reply.raw).not.toContain("MARK");
    const [{ query } = { query: new URLSearchParams() }] = app.mock.requests("/direct/calendar/my.json");
    expect([query.get("firstDate"), query.get("lastDate")]).toEqual(["2099-04-01", "2099-04-30"]);
    for (const period of [
      { from: "2099-04-02", to: "2099-04-01" },
      { from: "2099-04-01", to: "2100-04-03" },
    ]) {
      expect((await app.call("lms_list_events", period)).envelope.error?.code).toBe("invalid_period");
    }
  });

  it("長い本文は、文字を欠かさずに分けて返す（COM-04）", async () => {
    const id = thisTerm("A");
    const text = Array.from({ length: 1200 }, (_, i) => `${i}行目の本文です。改行をはさんで続きます。`).join("\n");
    const long = announcement("長いお知らせ", { body: text.replaceAll("\n", "<br>") });
    await start([course(id, "科目A", { announcements: [long] })], {
      config: { courses: { [id]: { name: "科目A", body: true, materials: false } } },
    });
    let body = "";
    let cursor: string | null = null;
    let pages = 0;
    do {
      const args = { courseId: id, announcementId: long.id, ...(cursor ? { cursor } : {}) };
      const reply = await app.call("lms_get_announcement", args);
      expect(size(reply)).toBeLessThan(MAX_BYTES);
      expect(reply.envelope.status).toBe(reply.envelope.nextCursor ? "partial" : "ok");
      body += (reply.envelope.data as Data).body;
      cursor = reply.envelope.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBeGreaterThan(2);
    expect(body).toBe(text);
    const beyond = { courseId: id, announcementId: long.id, cursor: "p99" };
    expect((await app.call("lms_get_announcement", beyond)).envelope.error?.code).toBe("cursor_expired");
  });
});

describe("大学のサーバーへの負荷", () => {
  const courses = () => [
    course(thisTerm("A"), "科目A", { assignments: [assignment("a")], announcements: [announcement("n")] }),
  ];

  it("呼ばれていない間は何も送らず、5分以内の2回目はログインの確認だけを送る（LOAD-03、LOAD-04）", async () => {
    await start(courses());
    expect(app.options.limits.cacheMs).toBe(CACHE_MS);
    const first = await app.call("lms_list_assignments");
    const count = app.mock.requests().length;
    passTime(CACHE_MS - 60_000);
    const second = await app.call("lms_list_assignments");
    expect(
      app.mock
        .requests()
        .slice(count)
        .map(({ path }) => path),
    ).toEqual([SESSION]);
    expect(second.envelope.data).toEqual(first.envelope.data);
    expect(second.envelope.fetchedAt).toBe(first.envelope.fetchedAt);
    passTime(60_000);
    await sleep(200);
    expect(app.mock.requests()).toHaveLength(count + 1);
    await app.call("lms_list_assignments");
    expect(app.mock.requests().length).toBeGreaterThan(count + 2);
  });

  it("科目ごとの控えも、APIを読んでから5分より長く使い回さない（LOAD-04）", async () => {
    const [a, b] = ["A", "B"].map((name) => course(thisTerm(name), name, { assignments: [assignment(name)] }));
    const [homework] = a?.assignments ?? [];
    if (!a || !b || !homework) throw new Error("課題がありません");
    await start([a, b]);
    const closeAt = async (of: MockCourse) => {
      const args = { courseId: of.id, assignmentId: of.assignments[0]?.id };
      return (await app.data("lms_get_assignment", args)).closeAt;
    };
    await closeAt(b);
    const old = homework.closeAt;
    homework.closeAt = old + DAY;
    passTime(CACHE_MS - MINUTE);
    expect(await closeAt(a)).toBe(formatJst(old));
    passTime(MINUTE);
    expect(await closeAt(a)).toBe(formatJst(old + DAY));
  });

  it("控えから作った一覧は、元の控えの期限より長く使い回さない（LOAD-04）", async () => {
    await start(courses());
    await app.call("lms_list_courses");
    passTime(CACHE_MS - 60_000);
    await app.call("lms_list_assignments");
    expect(app.mock.requests("/direct/site.json")).toHaveLength(1);
    passTime(60_000);
    await app.call("lms_list_assignments");
    expect(app.mock.requests("/direct/site.json")).toHaveLength(2);
  });

  it("混雑の応答なら待って送り直し、3回で諦める（LOAD-05）", async () => {
    await start(courses());
    app.mock.fail(SESSION, { kind: "status", status: 503 }, { times: 2 });
    expect((await app.call("lms_list_courses")).envelope.status).toBe("ok");
    expect(app.mock.requests(SESSION)).toHaveLength(3);
    app.mock.clearFaults();
    app.mock.fail(SESSION, { kind: "status", status: 429, retryAfter: "120" });
    const { envelope, isError } = await app.call("lms_list_courses");
    expect(isError).toBe(true);
    expect(envelope).toMatchObject({
      status: "error",
      data: null,
      error: { code: "lms_busy", retryable: true, retryAfterSeconds: 120 },
    });
    expect(app.mock.requests(SESSION)).toHaveLength(4);
  });

  it("要求には、決めた名乗りだけを付ける（LOAD-06）", async () => {
    await start(courses());
    await app.call("lms_list_assignments");
    expect(new Set(app.mock.requests().map(({ userAgent }) => userAgent))).toEqual(new Set([app.options.userAgent]));
    expect(new Set(app.mock.requests().map(({ method }) => method))).toEqual(new Set(["GET"]));
  });

  it("取り消されたら、続きの要求を送らない", async () => {
    await start(courses());
    app.mock.fail("/direct/site.json", { kind: "delay", ms: 300 });
    const abort = new AbortController();
    const pending = app.client
      .callTool({ name: "lms_list_assignments", arguments: {} }, { signal: abort.signal })
      .catch((error) => error);
    await expect.poll(() => app.mock.requests("/direct/site.json").length, { interval: 10 }).toBe(1);
    abort.abort();
    expect(await pending).toBeInstanceOf(Error);
    await sleep(400);
    expect(app.mock.requests().at(-1)?.path).toBe("/direct/site.json");
  });
});
