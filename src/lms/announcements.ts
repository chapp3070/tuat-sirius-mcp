import { AppError } from "../errors.ts";
import { LIST_LIMIT } from "../net/endpoints.ts";
import { formatJst, termStart } from "../time.ts";
import type { LmsContext, Missing } from "./context.ts";
import { type Course, parseTerm } from "./courses.ts";
import type { Remembered } from "./memory.ts";
import { type ApiAnnouncement, announcementsShape } from "./shapes.ts";

export interface AnnouncementRow {
  courseId: string;
  courseName: string;
  announcementId: string;
  title: string;
  postedAt: string;
  postedBy: string | null;
  hasAttachments: boolean;
}

/** 全科目のお知らせを、過去1年分まで新しい順に読む。上限に達していれば、`oldest` に読めた一番古い日時を入れる。 */
export async function loadAnnouncements(
  ctx: LmsContext,
): Promise<Remembered<{ items: ApiAnnouncement[]; oldest: number | null }>> {
  return ctx.memory.remember("announcements", ctx.session.epoch, ctx.lms.now, async () => {
    const { announcement_collection } = await ctx.lms.json(ctx.endpoints.announcements(), announcementsShape);
    const items = announcement_collection.toSorted((a, b) => b.createdOn - a.createdOn);
    return { items, oldest: items.length >= LIST_LIMIT ? (items.at(-1)?.createdOn ?? null) : null };
  });
}

/** 上限のために読めなかった古いお知らせの伝え方。頼まれた学期の初めより前まで読めていれば、欠けとはしない。 */
export function announcementsLeftOut(
  oldest: number,
  asked: { course: Course | undefined; term: string; now: Date },
): { missing: Missing[]; warnings: string[] } {
  const { year, semester } = asked.course ?? parseTerm(asked.term, asked.now) ?? { year: null, semester: null };
  const complete = year !== null && semester !== null && oldest < termStart(year, semester);
  return {
    missing: complete ? [] : [{ courseId: null, reason: "limit" }],
    warnings: [
      `お知らせは、新しいものから${LIST_LIMIT}件まで読みました。${formatJst(oldest)} より前に掲載されたものは、一覧に入っていません。`,
    ],
  };
}

export function announcementRow(course: Course, item: ApiAnnouncement): AnnouncementRow {
  return {
    courseId: course.id,
    courseName: course.name,
    announcementId: item.announcementId,
    title: item.title,
    postedAt: formatJst(item.createdOn),
    postedBy: item.createdByDisplayName || null,
    hasAttachments: item.attachments.length > 0,
  };
}

export async function findAnnouncement(
  ctx: LmsContext,
  course: Course,
  id: string,
): Promise<{ item: ApiAnnouncement; fetchedAt: Date }> {
  const { value, stamp } = await loadAnnouncements(ctx);
  const item = value.items.find((candidate) => candidate.siteId === course.id && candidate.announcementId === id);
  if (!item) throw new AppError("not_found");
  return { item, fetchedAt: stamp.fetchedAt };
}
