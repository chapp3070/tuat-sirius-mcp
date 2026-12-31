import { formatJst } from "../time.ts";
import type { LmsContext } from "./context.ts";
import type { Course } from "./courses.ts";
import type { Remembered } from "./memory.ts";
import { type ApiEvent, calendarShape } from "./shapes.ts";

export interface EventRow {
  courseId: string;
  courseName: string;
  title: string;
  startAt: string;
  /** 終わりの日時がない予定（締切など）では null。 */
  endAt: string | null;
  type: string;
}

/** LMSのカレンダーの予定を、日本時間の日付の範囲で読む（LMS-09）。 */
export function loadEvents(ctx: LmsContext, from: string, to: string): Promise<Remembered<ApiEvent[]>> {
  return ctx.memory.remember(`calendar:${from}:${to}`, ctx.session.epoch, ctx.lms.now, async () => {
    const { calendar_collection: events } = await ctx.lms.json(ctx.endpoints.calendar(from, to), calendarShape);
    return events.toSorted((a, b) => a.firstTime.time - b.firstTime.time);
  });
}

export function eventRow(course: Course, event: ApiEvent): EventRow {
  const start = event.firstTime.time;
  return {
    courseId: course.id,
    courseName: course.name,
    title: event.title,
    startAt: formatJst(start),
    endAt: event.duration > 0 ? formatJst(start + event.duration) : null,
    type: event.type,
  };
}
