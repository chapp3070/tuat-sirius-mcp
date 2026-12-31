import { describe, expect, it } from "vitest";
import { parseAssignmentList } from "../../src/lms/assignments-page.ts";
import type { SiteId } from "../../src/net/endpoints.ts";
import { formatJst } from "../../src/time.ts";
import { assignmentListPage, page } from "../mock/render.ts";
import { assignment, course, type MockAssignment, NOW, type StatusKind, uuid, world } from "../mock/world.ts";

const site = "2099_01_TEST01" as SiteId;
const at = Date.parse("2099-05-06T07:08:00+09:00");

function render(items: MockAssignment[], lang: "ja" | "en" = "ja", size = 200, tweak = {}): string {
  const view = { siteId: site, placement: uuid("p"), items, first: 0, size };
  return assignmentListPage(world([course(site, "x")], { lang }), view, tweak);
}

describe("課題一覧の画面の解析", () => {
  const expected: Record<StatusKind, [state: string, submitted: boolean]> = {
    not_started: ["not_started", false],
    in_progress: ["in_progress", false],
    honor_pledge: ["honor_pledge_accepted", false],
    submitted: ["submitted", true],
    submitted_late: ["submitted_late", true],
    resubmitted: ["resubmitted", true],
    returned: ["returned", false],
    commented: ["commented", false],
    graded: ["graded", false],
    resubmission_allowed: ["resubmission_allowed", false],
    changed_wording: ["unknown", false],
  };

  it.each(["ja", "en"] as const)("提出状態と日時を読む（%s、COMPAT-05）", (lang) => {
    const kinds = Object.keys(expected) as StatusKind[];
    const items = kinds.map((status) => assignment(`課題 ${status}`, { status, dueAt: at, submittedAt: at }));
    const { rows, first, last, total } = parseAssignmentList(render(items, lang), site);
    expect([first, last, total]).toEqual([1, kinds.length, kinds.length]);
    expect(Object.fromEntries(kinds.map((kind, i) => [kind, rows[i]?.state]))).toEqual(
      Object.fromEntries(kinds.map((kind) => [kind, expected[kind][0]])),
    );
    for (const [i, kind] of kinds.entries()) {
      expect(rows[i]?.submittedAt, kind).toBe(expected[kind][1] ? "2099-05-06T07:08+09:00" : null);
      expect(rows[i]?.due?.at).toBe(at);
      expect(rows[i]?.assignmentId).toBe(items[i]?.id);
      expect(rows[i]?.title).toBe(items[i]?.title);
    }
  });

  it("提出した後でも、提出の画面へのリンクがあれば、いま提出できると読む。未提出のリンクは手がかりにしない", () => {
    const items = [
      assignment("未提出"),
      assignment("提出済み", { status: "submitted" }),
      assignment("提出し直せる", { status: "submitted", canSubmit: true }),
      assignment("返却された", { status: "returned" }),
      assignment("返却されて、もう一度出せる", { status: "returned", canSubmit: true }),
      assignment("もう一度出せると表示された", { status: "resubmission_allowed" }),
      assignment("状態の文字が変わり、もう一度出せる", { status: "changed_wording", canSubmit: true }),
    ];
    const { rows } = parseAssignmentList(render(items), site);
    expect(rows.map((row) => row.canSubmit)).toEqual([false, false, true, false, true, true, true]);
    const html = render([assignment("誓約の前", { status: "in_progress" })]);
    const pledge = html.replaceAll("doView_submission", "doView_assignment_honorPledge");
    expect(parseAssignmentList(pledge, site).rows[0]?.canSubmit).toBe(true);
  });

  it.each([
    ["2099-01-01T00:00:00+09:00", "2099-01-01T00:00+09:00"],
    ["2099-12-31T12:00:00+09:00", "2099-12-31T12:00+09:00"],
    ["2099-12-31T23:59:00+09:00", "2099-12-31T23:59+09:00"],
  ])("午前と午後、年の境目の日時 %s", (when, text) => {
    for (const lang of ["ja", "en"] as const) {
      const [row] = parseAssignmentList(render([assignment("a", { dueAt: Date.parse(when) })], lang), site).rows;
      expect(formatJst(row?.due?.at ?? 0)).toBe(text);
    }
  });

  it("題名の記号をそのまま読み、同じ表が2回出ても1回だけ数える", () => {
    const items = [assignment("レポート1 <b>&amp;"), assignment("レポート10")];
    const { rows } = parseAssignmentList(render(items), site);
    expect(rows.map((row) => row.title)).toEqual(["レポート1 <b>&amp;", "レポート10"]);
  });

  it("締切が画面に出ていなければ null", () => {
    const [row] = parseAssignmentList(render([assignment("a", { dueHidden: true })]), site).rows;
    expect(row?.due).toBeNull();
  });

  it("1ページ目だけが出ているときの件数", () => {
    const items = Array.from({ length: 7 }, (_, i) => assignment(`課題${i}`));
    expect(parseAssignmentList(render(items, "ja", 5), site)).toMatchObject({ first: 1, last: 5, total: 7 });
  });

  it("課題がない画面は0件", () => {
    expect(parseAssignmentList(render([]), site)).toEqual({ rows: [], first: 0, last: 0, total: 0 });
  });

  it.each([
    ["表も「ない」の案内もない画面", page("ja", "<p>お待ちください</p>")],
    ["エラーの画面", render([]).replace("</div>", '</div><div class="sak-banner-error">x</div>')],
    ["本文の外にだけ案内がある画面", render([]).replace("portletBody", "x")],
    ["空の応答", ""],
    ["欄の見出しがない表", render([assignment("a")]).replace(/ headers="(?:status|dueDate)"/g, "")],
    ["件数の文がない画面", render([assignment("a")]).replace(/sakai-table-pagerLabel/g, "x")],
    ["件数の文に数字が足りない画面", render([assignment("a")]).replace(/1 件中/g, "")],
    ["リンクのない行", render([assignment("a")]).replace(/sakai_action=/g, "x=")],
    [
      "別の科目の課題",
      render([assignment("a")]).replaceAll(encodeURIComponent(`/a/${site}/`), "%2Fa%2F2099_01_OTHER%2F"),
    ],
  ])("%s は、0件とせずに想定外とする（OPS-02）", (_name, html) => {
    expect(() => parseAssignmentList(html, site)).toThrow("unexpected_format");
  });

  it("行が欠けた表では、件数の文と行の数が合わない", () => {
    const html = render([assignment("a"), assignment("b", { openAt: NOW })], "ja", 200, { total: 3 });
    const result = parseAssignmentList(html, site);
    expect(result.total).toBe(3);
    expect(result.rows).toHaveLength(2);
  });
});
