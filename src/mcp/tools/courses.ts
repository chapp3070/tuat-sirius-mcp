import * as z from "zod/v4";
import { pickCourses } from "../../lms/courses.ts";
import { fixedSource, readList } from "../../lms/scan.ts";
import { isAllowed } from "../../privacy/policy.ts";
import { defineTool, field } from "../tool.ts";
import { course as courseFields, input, READ } from "./common.ts";

interface CourseRow {
  courseId: string;
  courseName: string;
  year: number | null;
  semester: 1 | 2 | null;
  isCourse: boolean;
  bodyAllowed: boolean;
  materialsAllowed: boolean;
  url: string;
}

export const listCourses = defineTool({
  name: "lms_list_courses",
  title: "科目の一覧",
  description:
    "本人が学生として登録されている科目を返す。ほかのツールで使う courseId はここで分かる。初めは今の学期だけを返す。",
  input: z.strictObject({ term: input.term, cursor: input.cursor }),
  fields: {
    ...courseFields,
    year: field("always", z.number().nullable(), "年度。分からなければ null"),
    semester: field("always", z.union([z.literal(1), z.literal(2)]).nullable(), "1 は前期、2 は後期"),
    isCourse: field("always", z.boolean(), "授業の科目なら true。学科の連絡用の場所などは false"),
    bodyAllowed: field("always", z.boolean(), "課題とお知らせの本文と添付をAIに渡すことを、本人が許可しているか"),
    materialsAllowed: field("always", z.boolean(), "教材をAIに渡すことを、本人が許可しているか"),
    url: field("always", z.string()),
  },
  list: true,
  hints: READ,
  async run({ config, lms }, { term, cursor }) {
    const permission = (courseId: string) => ({
      bodyAllowed: isAllowed("body", courseId, config),
      materialsAllowed: isAllowed("materials", courseId, config),
    });
    return lms(async (ctx) => {
      const page = await readList(ctx, {
        list: "courses",
        key: term,
        cursor,
        open: async () => {
          const { courses, ...picked } = await pickCourses(ctx, { term });
          const rows = courses.map(
            (course): CourseRow => ({
              courseId: course.id,
              courseName: course.name,
              year: course.year,
              semester: course.semester,
              isCourse: course.isCourse,
              ...permission(course.id),
              url: `${ctx.origin}/portal/site/${course.id}`,
            }),
          );
          return { ...picked, source: fixedSource(rows, picked.stamp) };
        },
      });
      return {
        ...page,
        // 許可は、控えを作った後に変わることがある。
        rows: page.rows.map((row) => ({ ...row, ...permission(row.courseId) })),
        sourceUrl: `${ctx.origin}/portal`,
      };
    });
  },
});
