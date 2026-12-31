/**
 * AIに渡す情報の種類（要件定義書6.6節）。
 * `sensitive` の種類は、許可する前に警告を出す。
 */
export const INFO_KINDS = {
  course_name: { label: "科目名", initial: true, sensitive: false },
  assignment_title: { label: "課題名", initial: true, sensitive: false },
  deadline: { label: "課題の締切と受付終了", initial: true, sensitive: false },
  submission_state: { label: "課題の提出状態", initial: true, sensitive: false },
  event: { label: "カレンダーの予定", initial: true, sensitive: false },
  announcement_title: { label: "お知らせの題名", initial: true, sensitive: false },
  teacher_name: { label: "教員名（お知らせを書いた人の名前）", initial: false, sensitive: false },
  own_name: { label: "本人の氏名", initial: false, sensitive: true },
  student_id: { label: "本人の学籍番号とTUAT-ID", initial: false, sensitive: true },
} as const;

export type InfoKind = keyof typeof INFO_KINDS;
export const INFO_KIND_NAMES = Object.keys(INFO_KINDS) as InfoKind[];

/** 科目ごとに許可する情報。 */
export const COURSE_KINDS = {
  body: "課題とお知らせの本文と添付ファイル",
  materials: "教材（「授業」と「授業資料」のファイルとページ）",
} as const;
export type CourseKind = keyof typeof COURSE_KINDS;

/** 応答の項目ごとに決める、渡してよい条件。`always` は識別子など、選別の要らないもの。 */
export type Rule = "always" | InfoKind | CourseKind;

export interface CoursePermission {
  body: boolean;
  materials: boolean;
}

export interface Policy {
  readonly kinds: Readonly<Record<InfoKind, boolean>>;
  readonly courses: Readonly<Record<string, CoursePermission>>;
}

export const INITIAL_KINDS = Object.fromEntries(
  INFO_KIND_NAMES.map((kind) => [kind, INFO_KINDS[kind].initial]),
) as Record<InfoKind, boolean>;

export interface Withheld {
  kind: Exclude<Rule, "always">;
  label: string;
  howToAllow: string;
}

const HOW_TO_ALLOW =
  "許可するかどうかは本人が決めます。本人が端末で `npx -y @chapp3070/tuat-sirius-mcp allow` を実行すると許可できます。";

export function isAllowed(rule: Rule, courseId: string | null, policy: Policy): boolean {
  if (rule === "always") return true;
  if (rule === "body" || rule === "materials") {
    return courseId !== null && Object.hasOwn(policy.courses, courseId) && policy.courses[courseId]?.[rule] === true;
  }
  return policy.kinds[rule];
}

export function withheld(kind: Exclude<Rule, "always">): Withheld {
  const label = kind === "body" || kind === "materials" ? COURSE_KINDS[kind] : INFO_KINDS[kind].label;
  return { kind, label, howToAllow: HOW_TO_ALLOW };
}

/**
 * 行ごとに、許可されていない項目を除く。値のある項目を除いたときだけ、その種類を控える（PRIV-03）。
 * `rules` にない項目は渡さない（LMS-11）。
 */
export function select<R extends object>(
  rows: readonly R[],
  rules: Readonly<Record<keyof R, Rule>>,
  policy: Policy,
): { rows: Partial<R>[]; withheld: Withheld[] } {
  const removed = new Set<Exclude<Rule, "always">>();
  const selected = rows.map((row) => {
    const courseId = "courseId" in row && typeof row.courseId === "string" ? row.courseId : null;
    const result: Partial<R> = {};
    for (const key of Object.keys(rules) as (keyof R)[]) {
      const rule = rules[key];
      const value = row[key];
      if (isAllowed(rule, courseId, policy)) result[key] = value;
      else if (rule !== "always" && value !== null && value !== undefined) removed.add(rule);
    }
    return result;
  });
  return { rows: selected, withheld: [...removed].map(withheld) };
}
