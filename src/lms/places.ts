import { isUuid } from "../net/endpoints.ts";
import type { LmsContext } from "./context.ts";
import type { Course } from "./courses.ts";
import type { Remembered } from "./memory.ts";
import { pagesShape } from "./shapes.ts";

/** 本人のブラウザーで開ける、科目の中の画面。 */
export const TOOL_IDS = {
  assignments: "sakai.assignment.grades",
  announcements: "sakai.announcements",
  lessons: "sakai.lessonbuildertool",
  resources: "sakai.resources",
  quizzes: "sakai.samigo",
  calendar: "sakai.schedule",
  grades: "sakai.gradebookng",
  messages: "sakai.messages",
} as const;
export type ToolName = keyof typeof TOOL_IDS;

export interface Place {
  placementId: string;
  /** 画面のURLのうち、ホストより後。 */
  path: string;
}

type Places = Partial<Record<ToolName, Place>>;

const placesKey = (course: Course) => `places:${course.id}`;

/**
 * 科目の中の画面の場所。その画面がない科目では null。
 * めったに変わらないので、見つけた場所はログインし直すまで使う。なかった画面は後から加わることがあるので、控えの期限が切れたら読み直す。
 */
export async function findPlace(ctx: LmsContext, course: Course, tool: ToolName): Promise<Place | null> {
  const known = ctx.memory.get<Remembered<Places>>(placesKey(course), ctx.session.epoch);
  const place = known?.value[tool];
  if (place || (known && performance.now() < known.stamp.expiresAt)) return place ?? null;
  const stamp = ctx.memory.stamp(ctx.lms.now());
  const value = await readPlaces(ctx, course);
  ctx.memory.set(placesKey(course), ctx.session.epoch, { value, stamp }, Number.POSITIVE_INFINITY);
  return value[tool] ?? null;
}

/** 覚えた場所の画面を読めなかったときに、次は場所から読み直すようにする。 */
export function forgetPlaces(ctx: LmsContext, course: Course): void {
  ctx.memory.delete(placesKey(course));
}

async function readPlaces(ctx: LmsContext, course: Course): Promise<Places> {
  const pages = await ctx.lms.json(ctx.endpoints.sitePages(course.id), pagesShape);
  const places: Places = {};
  for (const tool of pages.flatMap((page) => page.tools)) {
    const name = (Object.keys(TOOL_IDS) as ToolName[]).find((candidate) => TOOL_IDS[candidate] === tool.toolId);
    if (!name || places[name] || !tool.placementId || !isUuid(tool.placementId)) continue;
    const path = pagePath(course, tool.url ?? "") ?? `/portal/site/${course.id}`;
    places[name] = { placementId: tool.placementId, path };
  }
  return places;
}

/** LMSが返したURLから、その科目の中の画面の場所だけを取り出す。 */
function pagePath(course: Course, url: string): string | null {
  const path = URL.parse(url, "https://lms.invalid")?.pathname ?? "";
  const id = path.split("/").at(-1) ?? "";
  return path === `/portal/site/${course.id}/page/${id}` && isUuid(id) ? path : null;
}
