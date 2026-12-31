import * as z from "zod/v4";
import { AppError } from "../../errors.ts";
import { type Course, pickCourses } from "../../lms/courses.ts";
import { type EventRow, eventRow, loadEvents } from "../../lms/events.ts";
import { fixedSource, readList } from "../../lms/scan.ts";
import { isAllowed } from "../../privacy/policy.ts";
import { addDays, dateJst, daysBetween } from "../../time.ts";
import { defineTool, type Field, field } from "../tool.ts";
import { course as courseFields, input, READ } from "./common.ts";

const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;
/** LMSが、課題の締切をカレンダーに入れるときの種類。 */
const DEADLINE = "Deadline";
/** 締切の予定があるかどうかも伝えないように、なくても同じ文を返す。 */
const DEADLINES_LEFT_OUT =
  "締切をAIに渡さない設定なので、締切の予定（種類が Deadline のもの）は、あっても一覧に入れません。";

export const listEvents = defineTool({
  name: "lms_list_events",
  title: "カレンダーの予定",
  description: `LMSのカレンダーにある予定の題名と日時を、早い順に返す。初めは今日から${DEFAULT_DAYS}日後までを返す。小テストの予定を一覧にする機能はないので、小テストについては sirius_open_in_browser で画面を開き、本人に確かめてもらう。学生として登録されていない科目の予定と、科目に属さない予定（個人の予定など）は返さない。`,
  input: z.strictObject({
    from: z.iso.date().optional().describe("初めの日。例：2026-04-01。付けなければ今日"),
    to: z.iso
      .date()
      .optional()
      .describe(`終わりの日。付けなければ初めの日から${DEFAULT_DAYS}日後。期間は${MAX_DAYS}日まで`),
    courseId: input.courseId.optional().describe("科目を1つに絞るときの courseId"),
    cursor: input.cursor,
  }),
  fields: {
    ...courseFields,
    title: field("event", z.string()),
    startAt: field("event", z.string(), "始まりの日時（日本時間）"),
    endAt: field("event", z.string().nullable(), "終わりの日時（日本時間）。締切などでは null"),
    type: field("event", z.string(), "LMSでの予定の種類。Deadline は締切"),
  } satisfies Record<keyof EventRow, Field>,
  list: true,
  hints: READ,
  async run({ config, lms }, { from, to, courseId, cursor }) {
    // 項目だけを省いても、期間を変えて件数を比べると、予定のある日が分かってしまう。
    if (!isAllowed("event", null, config)) throw new AppError("not_allowed");
    const deadlines = isAllowed("deadline", null, config);
    return lms(async (ctx) => {
      const start = from ?? dateJst(ctx.lms.now());
      const end = to ?? addDays(start, DEFAULT_DAYS);
      const days = daysBetween(start, end);
      if (days < 0 || days > MAX_DAYS) throw new AppError("invalid_period");
      const page = await readList(ctx, {
        list: deadlines ? "events" : "events-without-deadlines",
        courseId,
        key: `${start}:${end}`,
        cursor,
        open: async () => {
          const { courses, ...picked } = await pickCourses(ctx, { courseId, term: "all" });
          const { value, stamp } = await loadEvents(ctx, start, end);
          const byId = new Map<string, Course>(courses.map((course) => [course.id, course]));
          const rows = value.flatMap((event) => {
            const course = byId.get(event.siteId);
            return course && (deadlines || event.type !== DEADLINE) ? [eventRow(course, event)] : [];
          });
          if (!deadlines) picked.warnings.push(DEADLINES_LEFT_OUT);
          return { ...picked, source: fixedSource(rows, stamp) };
        },
      });
      return { ...page, sourceUrl: `${ctx.origin}/portal` };
    });
  },
});
