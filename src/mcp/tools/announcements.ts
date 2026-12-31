import * as z from "zod/v4";
import {
  type AnnouncementRow,
  announcementRow,
  announcementsLeftOut,
  findAnnouncement,
  loadAnnouncements,
} from "../../lms/announcements.ts";
import { type Course, findCourse, pickCourses } from "../../lms/courses.ts";
import { htmlToText } from "../../lms/html.ts";
import { type AttachmentRow, attachmentRows } from "../../lms/materials.ts";
import { fixedSource, readList } from "../../lms/scan.ts";
import { ANNOUNCEMENT_DAYS } from "../../net/endpoints.ts";
import { isAllowed } from "../../privacy/policy.ts";
import { defineTool, type Field, field } from "../tool.ts";
import { attachments, body, course as courseFields, input, READ } from "./common.ts";

const fields = {
  ...courseFields,
  announcementId: field("always", z.string()),
  title: field("announcement_title", z.string()),
  postedAt: field("always", z.string(), "掲載日時（日本時間）"),
  postedBy: field("teacher_name", z.string().nullable(), "書いた人"),
  hasAttachments: field("always", z.boolean()),
} satisfies Record<keyof AnnouncementRow, Field>;

export const listAnnouncements = defineTool({
  name: "lms_list_announcements",
  title: "お知らせの一覧",
  description: `お知らせの題名と掲載日時を、新しい順に返す。さかのぼるのは${ANNOUNCEMENT_DAYS}日前まで。本文は lms_get_announcement で読む。`,
  input: z.strictObject({
    courseId: input.courseId.optional().describe("科目を1つに絞るときの courseId"),
    term: input.term,
    cursor: input.cursor,
  }),
  fields,
  list: true,
  hints: READ,
  async run({ lms }, { courseId, term, cursor }) {
    return lms(async (ctx) => {
      const page = await readList(ctx, {
        list: "announcements",
        courseId,
        key: term,
        cursor,
        open: async () => {
          const { courses, ...picked } = await pickCourses(ctx, { courseId, term });
          const { value, stamp } = await loadAnnouncements(ctx);
          const byId = new Map<string, Course>(courses.map((course) => [course.id, course]));
          const rows = value.items.flatMap((item) => {
            const course = byId.get(item.siteId);
            return course ? [announcementRow(course, item)] : [];
          });
          if (value.oldest !== null) {
            const course = courseId === undefined ? undefined : courses[0];
            const { missing, warnings } = announcementsLeftOut(value.oldest, { course, term, now: ctx.lms.now() });
            picked.missing.push(...missing);
            picked.warnings.push(...warnings);
          }
          return { ...picked, source: fixedSource(rows, stamp) };
        },
      });
      return { ...page, sourceUrl: `${ctx.origin}/portal` };
    });
  },
});

interface AnnouncementDetail extends AnnouncementRow {
  body: string | null;
  attachments: AttachmentRow[];
}

export const getAnnouncement = defineTool({
  name: "lms_get_announcement",
  title: "お知らせの本文",
  description: "お知らせ1件の題名、掲載日時、本文、添付ファイルを返す。本文と添付は、本人が許可した科目でだけ返す。",
  input: z.strictObject({
    courseId: input.courseId,
    announcementId: z.string().min(1).max(99).describe("lms_list_announcements の応答にある announcementId"),
    cursor: input.cursor,
  }),
  fields: { ...fields, body, attachments },
  list: false,
  longText: "body",
  hints: READ,
  async run({ config, lms }, { courseId, announcementId }) {
    return lms(async (ctx) => {
      const course = await findCourse(ctx, courseId);
      const { item, fetchedAt } = await findAnnouncement(ctx, course, announcementId);
      const { text, warnings } = isAllowed("body", courseId, config)
        ? htmlToText(item.body)
        : { text: item.body, warnings: [] };
      const row: AnnouncementDetail = {
        ...announcementRow(course, item),
        body: text || null,
        attachments: attachmentRows(ctx, course, item.attachments),
      };
      return {
        rows: [row],
        fetchedAt,
        sourceUrl: `${ctx.origin}/portal/site/${course.id}`,
        warnings,
      };
    });
  },
});
