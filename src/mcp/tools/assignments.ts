import * as z from "zod/v4";
import { AppError } from "../../errors.ts";
import {
  type AssignmentRow,
  assignmentSource,
  isInRange,
  loadApiAssignments,
  readCourse,
  SUBMISSION_FORMATS,
  settle,
} from "../../lms/assignments.ts";
import { SUBMISSION_STATES } from "../../lms/assignments-page.ts";
import { findCourse, pickCourses } from "../../lms/courses.ts";
import { htmlToText } from "../../lms/html.ts";
import { type AttachmentRow, attachmentRows } from "../../lms/materials.ts";
import { readList } from "../../lms/scan.ts";
import { isAllowed } from "../../privacy/policy.ts";
import { defineTool, type Field, field } from "../tool.ts";
import { attachments, body, course as courseFields, input, READ } from "./common.ts";

const fields = {
  ...courseFields,
  assignmentId: field("always", z.string()),
  title: field("assignment_title", z.string()),
  dueAt: field("deadline", z.string().nullable(), "締切（日本時間）。画面に締切が出ていなければ null"),
  closeAt: field(
    "deadline",
    z.string().nullable(),
    "受付終了（日本時間）。締切より後なら、締切を過ぎても遅れて提出できる",
  ),
  phase: field(
    "deadline",
    z.enum(["open", "late_open", "closed", "unknown"]),
    "open は締切前、late_open は締切を過ぎたが受付中、closed は受付終了。unknown は、受付終了の後に本人だけ提出を認められた課題など、いつまで出せるか分からないもの。本人に画面で確かめてもらう",
  ),
  state: field(
    "submission_state",
    z.enum(SUBMISSION_STATES),
    "提出状態。提出済みと言えるのは submitted、submitted_late、resubmitted、resubmitted_late だけ。returned、commented、graded は、提出していない課題にも付くことがある。resubmission_allowed は、返却された課題をもう一度提出できる状態",
  ),
  stateText: field("submission_state", z.string(), "画面に出ている提出状態の文字"),
  submittedAt: field(
    "submission_state",
    z.string().nullable(),
    "画面に出ている提出日時（日本時間）。提出済みでも分からなければ null",
  ),
  format: field(
    "always",
    z.enum(SUBMISSION_FORMATS).nullable(),
    "提出形式。text は本文、attachments は添付、text_and_attachments は両方、single_attachment は添付1件。分からなければ null",
  ),
  resubmission: field("always", z.boolean().nullable(), "再提出できる設定か。分からなければ null"),
  url: field("always", z.string(), "その科目の課題一覧の画面"),
} satisfies Record<keyof AssignmentRow, Field>;

const ALL_RETURNED_WARNING =
  "締切をAIに渡さない設定なので、受付中の課題だけを選べません。指定された学期の課題を、受付が終わったものも含めて返しました。";

export const listAssignments = defineTool({
  name: "lms_list_assignments",
  title: "課題の一覧",
  description:
    "課題を締切の早い順に返す。初めは、全科目のうち受付が終わっていない課題だけを返す。受付終了の後に認められた再提出は、range を all にしないと見つからないことがある。提出状態は課題一覧の画面から読む。nextCursor があれば続きがある。",
  input: z.strictObject({
    range: z
      .enum(["open", "all"])
      .default("open")
      .describe("open は受付が終わっていない課題、all は終わった課題も含む"),
    courseId: input.courseId.optional().describe("科目を1つに絞るときの courseId"),
    term: input.term.describe("range が all のときの学期。current、all、または 2026-1（2026年度前期）の形"),
    cursor: input.cursor,
  }),
  fields,
  list: true,
  hints: READ,
  async run({ config, lms }, { range: asked, courseId, term, cursor }) {
    // 締切を渡さない設定なら、受付中かどうかで選んだり、締切の順に並べたりしない。締切が推し量れてしまう。
    const byDue = isAllowed("deadline", null, config);
    const range = byDue ? asked : "all";
    return lms(async (ctx) => {
      const page = await readList(ctx, {
        list: byDue ? "assignments" : "assignments-by-id",
        courseId,
        key: `${asked}:${term}`,
        cursor,
        open: async () => {
          // 受付中の課題は、どの学期の科目のものでも見落とさない。
          const { courses, ...picked } = await pickCourses(ctx, { courseId, term: range === "open" ? "all" : term });
          if (range !== asked) picked.warnings.push(ALL_RETURNED_WARNING);
          const api = await loadApiAssignments(ctx);
          const now = ctx.lms.now().getTime();
          const source = assignmentSource({ courses, api, range, now, readAll: courseId !== undefined, byDue });
          return { ...picked, source };
        },
      });
      const now = ctx.lms.now().getTime();
      const rows = page.rows.map((row) => settle(row, now)).filter(({ phase }) => isInRange(range, phase));
      return { ...page, rows, sourceUrl: `${ctx.origin}/portal` };
    });
  },
});

interface AssignmentDetail extends AssignmentRow {
  body: string | null;
  attachments: AttachmentRow[] | null;
}

export const getAssignment = defineTool({
  name: "lms_get_assignment",
  title: "課題の詳細",
  description:
    "課題1件の締切、提出状態、本文、添付ファイルを返す。本文と添付は、本人が許可した科目でだけ返す。課題の提出はできない。",
  input: z.strictObject({
    courseId: input.courseId,
    assignmentId: z.uuid().describe("lms_list_assignments の応答にある assignmentId"),
    cursor: input.cursor,
  }),
  fields: { ...fields, body, attachments },
  list: false,
  longText: "body",
  hints: READ,
  async run({ config, lms }, { courseId, assignmentId }) {
    return lms(async (ctx) => {
      const course = await findCourse(ctx, courseId);
      const api = await loadApiAssignments(ctx);
      const { rows, missing } = await readCourse(ctx, course, api);
      const found = rows.find(({ row }) => row.assignmentId === assignmentId.toLowerCase());
      // 画面を最後まで読めなかったときは、ないとは言えない。
      if (!found) throw new AppError(missing.length > 0 ? "unexpected_format" : "not_found");
      const html = found.api?.instructions ?? "";
      const { text, warnings } = isAllowed("body", courseId, config) ? htmlToText(html) : { text: html, warnings: [] };
      const row: AssignmentDetail = {
        ...settle(found.row, ctx.lms.now().getTime()),
        body: text || null,
        attachments: found.api ? attachmentRows(ctx, course, found.api.attachments) : null,
      };
      return {
        rows: [row],
        fetchedAt: api.stamp.fetchedAt,
        sourceUrl: found.row.url,
        missing: found.verified ? [] : [{ courseId, reason: "unmatched" }],
        warnings,
      };
    });
  },
});
