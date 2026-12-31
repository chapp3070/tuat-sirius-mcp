import { describe, expect, it } from "vitest";
import {
  COURSE_KINDS,
  INFO_KIND_NAMES,
  INFO_KINDS,
  INITIAL_KINDS,
  isAllowed,
  type Rule,
  select,
} from "../../src/privacy/policy.ts";

const policy = {
  kinds: { ...INITIAL_KINDS, course_name: false },
  courses: { A: { body: true, materials: false } },
};
const rules = { courseId: "always", name: "course_name", body: "body", by: "teacher_name" } satisfies Record<
  string,
  Rule
>;

describe("渡す情報の選別", () => {
  it("初期設定が、要件定義書6.6節の表と同じ（PRIV-01）", () => {
    expect(INITIAL_KINDS).toEqual({
      course_name: true,
      assignment_title: true,
      deadline: true,
      submission_state: true,
      event: true,
      announcement_title: true,
      teacher_name: false,
      own_name: false,
      student_id: false,
    });
    expect(INFO_KIND_NAMES.filter((kind) => INFO_KINDS[kind].sensitive)).toEqual(["own_name", "student_id"]);
    for (const kind of Object.keys(COURSE_KINDS) as (keyof typeof COURSE_KINDS)[]) {
      expect(isAllowed(kind, "A", { kinds: INITIAL_KINDS, courses: {} })).toBe(false);
    }
  });

  it("行ごとに選び、省いた種類を1回ずつ控える（PRIV-03）", () => {
    const rows = [
      { courseId: "A", name: "n", body: "a", by: null },
      { courseId: "B", name: "n", body: "b", by: null },
    ];
    const { rows: selected, withheld } = select(rows, rules, policy);
    expect(selected).toEqual([{ courseId: "A", body: "a" }, { courseId: "B" }]);
    expect(withheld.map(({ kind }) => kind)).toEqual(["course_name", "body"]);
    for (const item of withheld) expect(item.howToAllow).toContain("tuat-sirius-mcp allow");
  });

  it("一覧にない項目は渡さない（LMS-11）", () => {
    const row = { courseId: "A", name: "n", body: "a", by: null, secret: "MARK" };
    const { rows } = select([row as Omit<typeof row, "secret">], rules, policy);
    expect(JSON.stringify(rows)).not.toContain("MARK");
  });

  it("科目が分からない行や、オブジェクトがもともと持つ名前では、許可とみなさない", () => {
    expect(isAllowed("body", null, policy)).toBe(false);
    for (const id of ["__proto__", "constructor", "toString"]) expect(isAllowed("body", id, policy)).toBe(false);
  });
});
