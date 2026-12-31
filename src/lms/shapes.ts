import * as z from "zod/v4";

// LMSのAPIの応答のうち、本ツールが使う項目だけを読む。ここに書いていない項目は、読んだ時点で捨てる（LMS-11）。

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const time = z
  .object({ epochSecond: z.number() })
  .nullish()
  .transform((value) => (value ? value.epochSecond * 1000 : null));

const attachment = z.object({
  name: text,
  url: z.string(),
  type: text,
  size: z
    .union([z.number(), z.string()])
    .nullish()
    .transform((value) => (value === null || value === undefined || value === "" ? null : Number(value)))
    .transform((value) => (value !== null && Number.isFinite(value) ? value : null)),
});
const attachments = z
  .array(attachment)
  .nullish()
  .transform((value) => value ?? []);
export type ApiAttachment = z.infer<typeof attachment>;

export const sitesShape = z.object({
  site_collection: z.array(z.object({ id: z.string(), title: text, type: text })),
});

export const membershipsShape = z.object({
  membership_collection: z.array(z.object({ locationReference: z.string(), memberRole: text })),
});

const apiAssignment = z.object({
  id: z.string(),
  context: z.string(),
  title: z.string(),
  instructions: text,
  dueTime: time,
  closeTime: time,
  submissionType: text,
  allowResubmission: z
    .boolean()
    .nullish()
    .transform((value) => value ?? null),
  attachments,
});
export const assignmentsShape = z.object({ assignment_collection: z.array(apiAssignment) });
export type ApiAssignment = z.infer<typeof apiAssignment>;

const apiAnnouncement = z.object({
  announcementId: z.string(),
  siteId: z.string(),
  title: z.string(),
  body: text,
  createdOn: z.number(),
  createdByDisplayName: text,
  attachments,
});
export const announcementsShape = z.object({ announcement_collection: z.array(apiAnnouncement) });
export type ApiAnnouncement = z.infer<typeof apiAnnouncement>;

const apiEvent = z.object({
  eventId: z.string(),
  siteId: z.string(),
  title: z.string(),
  type: text,
  duration: z
    .number()
    .nullish()
    .transform((value) => value ?? 0),
  firstTime: z.object({ time: z.number() }),
});
export const calendarShape = z.object({ calendar_collection: z.array(apiEvent) });
export type ApiEvent = z.infer<typeof apiEvent>;

export const pagesShape = z.array(
  z.object({
    tools: z
      .array(z.object({ toolId: text, placementId: z.string().nullish(), url: z.string().nullish() }))
      .nullish()
      .transform((value) => value ?? []),
  }),
);

const flag = z
  .boolean()
  .nullish()
  .transform((value) => value === true);
/** 教材は、画面に出ているものだけを扱う。 */
const shown = <T extends { hidden: boolean }>(items: T[]) => items.filter(({ hidden }) => !hidden);

const apiResource = z
  .object({
    title: text,
    url: z.string(),
    webLinkUrl: z.string().nullish(),
    type: text,
    size: z
      .number()
      .nullish()
      .transform((value) => value ?? null),
    container: text,
    hidden: flag,
    visible: z.boolean().nullish(),
    copyrightAlert: z.unknown().transform((value) => value === true || value === "true"),
  })
  .transform(({ visible, ...item }) => ({ ...item, hidden: item.hidden || visible === false }));
export const resourcesShape = z.object({ content_collection: z.array(apiResource).transform(shown) });

export const lessonsShape = z.object({
  lessons_collection: z
    .array(z.object({ id: z.union([z.number(), z.string()]).transform(String), lessonTitle: text, hidden: flag }))
    .transform(shown),
});

/** 「授業」のページ。`type` は1がファイル、2がページ、5が文章で、ほかは扱わない。 */
export interface ApiLesson {
  id: string;
  type: number;
  name: string;
  html: string;
  url: string;
  contentType: string;
  hidden: boolean;
  contentsList: ApiLesson[];
}
export const lessonShape: z.ZodType<ApiLesson> = z.lazy(() =>
  z.object({
    id: z.union([z.number(), z.string()]).transform(String),
    type: z.number(),
    name: text,
    html: text,
    url: text,
    contentType: text,
    hidden: flag,
    contentsList: z
      .array(lessonShape)
      .nullish()
      .transform((value) => shown(value ?? [])),
  }),
);
