import { AppError } from "../errors.ts";
import { formatJst } from "../time.ts";
import { parseAssignmentList, type ScreenRow, type SubmissionState } from "./assignments-page.ts";
import type { LmsContext, Missing } from "./context.ts";
import type { Course } from "./courses.ts";
import type { Remembered } from "./memory.ts";
import { findPlace, forgetPlaces } from "./places.ts";
import { type Batch, missingReason, type Source } from "./scan.ts";
import { type ApiAssignment, assignmentsShape } from "./shapes.ts";

export const SUBMISSION_FORMATS = [
  "text",
  "attachments",
  "text_and_attachments",
  "single_attachment",
  "other",
] as const;
export type SubmissionFormat = (typeof SUBMISSION_FORMATS)[number];

const FORMATS: Record<string, SubmissionFormat> = {
  TEXT_ONLY_ASSIGNMENT_SUBMISSION: "text",
  ATTACHMENT_ONLY_ASSIGNMENT_SUBMISSION: "attachments",
  TEXT_AND_ATTACHMENT_ASSIGNMENT_SUBMISSION: "text_and_attachments",
  SINGLE_ATTACHMENT_SUBMISSION: "single_attachment",
};

export type Phase = "open" | "late_open" | "closed" | "unknown";

export interface AssignmentRow {
  courseId: string;
  courseName: string;
  assignmentId: string;
  title: string;
  /** 締切。画面に締切が出ていなければ null。 */
  dueAt: string | null;
  /** 受付終了。締切より後なら、締切を過ぎても遅れて提出できる。 */
  closeAt: string | null;
  /** `open` は締切前、`late_open` は締切を過ぎたが受付中、`closed` は受付終了。 */
  phase: Phase;
  state: SubmissionState;
  stateText: string;
  submittedAt: string | null;
  format: SubmissionFormat | null;
  resubmission: boolean | null;
  url: string;
}

/** 受付中かどうかは時刻とともに変わる。控えには決め方を置き、返すときに決める（COM-07）。 */
export type LiveAssignmentRow = Omit<AssignmentRow, "phase"> & { phaseAt(now: number): Phase };

export function settle({ phaseAt, ...row }: LiveAssignmentRow, now: number): AssignmentRow {
  return { ...row, phase: phaseAt(now) };
}

export type AssignmentRange = "open" | "all";
/** 一覧に入れる課題か。`open` では、受付が終わったものを除く。 */
export const isInRange = (range: AssignmentRange, phase: Phase) => range === "all" || phase !== "closed";

export function loadApiAssignments(ctx: LmsContext): Promise<Remembered<ApiAssignment[]>> {
  return ctx.memory.remember("assignments", ctx.session.epoch, ctx.lms.now, async () => {
    const { assignment_collection } = await ctx.lms.json(ctx.endpoints.assignments(), assignmentsShape);
    return assignment_collection;
  });
}

/** 課題が受付中か。受付終了の設定がなければ、締切で判定する。 */
function phaseOf(due: number | null, close: number | null, now: number): Phase {
  const end = close ?? due;
  if (end === null) return "unknown";
  if (now >= end) return "closed";
  return due !== null && now >= due ? "late_open" : "open";
}

/**
 * 課題を締切の順に読む（LMS-02）。
 * 締切の早い課題がある科目から1科目ずつ画面を読み、まだ読んでいない科目の課題が間に入り得ない行だけを返す。
 */
export function assignmentSource(options: {
  courses: readonly Course[];
  api: Remembered<ApiAssignment[]>;
  range: AssignmentRange;
  now: number;
  /** 科目を指定して頼まれたときは、APIに課題がなくても画面を確かめる。 */
  readAll: boolean;
  /** false なら、締切が並び方から分からないように、科目とIDの順に返す。 */
  byDue: boolean;
}): Source<LiveAssignmentRow> {
  const { courses, api, range, now, readAll, byDue } = options;
  const queue = courses
    .map((course) => {
      const dues = api.value
        .filter((a) => a.context === course.id && isInRange(range, phaseOf(a.dueTime, a.closeTime, now)))
        .map((a) => a.dueTime ?? Number.POSITIVE_INFINITY);
      const none = readAll ? Number.POSITIVE_INFINITY : null;
      return { course, earliest: dues.length > 0 ? Math.min(...dues) : none };
    })
    .filter((entry): entry is typeof entry & { earliest: number } => entry.earliest !== null);
  if (byDue) queue.sort((a, b) => a.earliest - b.earliest);
  let waiting: CourseAssignment[] = [];

  return {
    async next(ctx): Promise<Batch<LiveAssignmentRow>> {
      const missing: Missing[] = [];
      const warnings: string[] = [];
      const [head] = queue;
      if (head) {
        try {
          const result = await readCourse(ctx, head.course, api);
          missing.push(...result.missing);
          const readAt = ctx.lms.now().getTime();
          waiting.push(...result.rows.filter(({ row }) => isInRange(range, row.phaseAt(readAt))));
        } catch (error) {
          if (error instanceof AppError && error.code === "no_screen") warnings.push(noScreenWarning(head.course));
          else missing.push({ courseId: head.course.id, reason: missingReason(error) });
        }
        queue.shift();
      }
      const boundary = queue[0]?.earliest ?? null;
      const ready = waiting.filter(({ due }) => !byDue || boundary === null || due < boundary);
      waiting = waiting.filter((entry) => !ready.includes(entry));
      ready.sort((a, b) => (byDue && a.due - b.due) || byId(a.row, b.row));
      return { rows: ready.map(({ row }) => row), missing, warnings, stamp: api.stamp, done: queue.length === 0 };
    },
  };
}

/** 画面がない科目は、読めなかったのではなく、画面に出ている課題がない。本人が別の場所で確かめられるように知らせる。 */
function noScreenWarning(course: Course): string {
  return `課題の画面がない科目があります（courseId: ${course.id}）。この科目の課題は、一覧に入っていません。科目の画面は、sirius_open_in_browser の screen を course にすると開けます。`;
}

function byId(a: LiveAssignmentRow, b: LiveAssignmentRow): number {
  return a.courseId.localeCompare(b.courseId) || a.assignmentId.localeCompare(b.assignmentId);
}

export interface CourseAssignment {
  row: LiveAssignmentRow;
  /** 並べる順を決める締切。画面に出ていない課題と、いつまで提出できるか分からない課題は、最後に並べるので無限大。 */
  due: number;
  /** 画面の行と同じ課題だと確かめたAPIの項目。 */
  api: ApiAssignment | null;
  /** 画面に出ている内容が、APIの内容と合っているか。違えば、締切と提出状態を本人に確かめてもらう。 */
  verified: boolean;
}

interface CourseResult {
  rows: CourseAssignment[];
  missing: Missing[];
}

/** 1科目分の課題一覧の画面を最後まで読み、APIの項目と結び付ける。欠けのない結果は、しばらく使い回す。 */
export async function readCourse(
  ctx: LmsContext,
  course: Course,
  api: Remembered<ApiAssignment[]>,
): Promise<CourseResult> {
  const key = `assignments:${course.id}`;
  const known = ctx.memory.get<CourseResult>(key, ctx.session.epoch);
  if (known) return known;
  const own = api.value.filter((a) => a.context === course.id);
  try {
    const result = await readCourseNow(ctx, course, own);
    // 先に読んだのはAPIの方なので、使い回す期限も、APIを読んだ時点から数える。
    if (result.missing.length === 0) ctx.memory.set(key, ctx.session.epoch, result, api.stamp.expiresAt);
    return result;
  } catch (error) {
    if (error instanceof AppError && !["timeout", "no_screen"].includes(error.code)) forgetPlaces(ctx, course);
    throw error;
  }
}

async function readCourseNow(ctx: LmsContext, course: Course, own: readonly ApiAssignment[]): Promise<CourseResult> {
  const readAt = ctx.lms.now().getTime();
  const place = await findPlace(ctx, course, "assignments");
  if (!place) throw new AppError("no_screen");
  const { rows: screen, complete } = await readScreen(ctx, course, place.placementId);
  const url = ctx.origin + place.path;
  // IDで結び付けた後、題名も同じかを確かめる。違えば、APIの値を使わない。
  const pairs = screen.map((item) => {
    const api = own.find((a) => a.id === item.assignmentId && sameTitle(a.title, item.title)) ?? null;
    return { item, api, sameDue: isSameDue(api?.dueTime ?? null, item) };
  });
  // 締切が違えば、画面が日本時間と違う地域の時刻で出ているか、締切が変わったばかりだと考えられる。
  const shifted = pairs.some((pair) => !pair.sameDue);
  const missing: Missing[] = complete ? [] : [{ courseId: course.id, reason: "count_mismatch" }];
  if (shifted || pairs.some(({ item, api }) => !api && !item.deleted)) {
    missing.push({ courseId: course.id, reason: "unmatched" });
  }
  const rows = pairs.map(({ item, api }): CourseAssignment => {
    const due = item.due && (api?.dueTime ?? item.due.at);
    const close = api?.closeTime ?? null;
    const phaseAt = (now: number) => phaseOnScreen(item, api, due, now);
    // 受付が終わった後でも、本人だけ提出を認められていることがある。いつまでかは、画面の一覧からは分からない。
    const extended = item.canSubmit && phaseAt(readAt) === "closed";
    const row: LiveAssignmentRow = {
      courseId: course.id,
      courseName: course.name,
      assignmentId: item.assignmentId,
      title: item.title,
      dueAt: due === null ? null : formatJst(due),
      closeAt: close === null ? null : formatJst(close),
      phaseAt: extended ? () => "unknown" : phaseAt,
      state: item.state,
      stateText: item.stateText,
      submittedAt: shifted ? null : item.submittedAt,
      format: api ? (FORMATS[api.submissionType] ?? "other") : null,
      resubmission: api?.allowResubmission ?? null,
      url,
    };
    const order = extended ? null : due;
    return { row, due: order ?? Number.POSITIVE_INFINITY, api, verified: api !== null && !shifted };
  });
  return { rows, missing };
}

/** 受付中かどうか。画面とAPIのどちらを信じるかで変わるときは、見落とさないように `unknown` にする。 */
function phaseOnScreen(item: ScreenRow, api: ApiAssignment | null, due: number | null, now: number): Phase {
  if (item.deleted) return "closed";
  const shown = item.due?.at ?? null;
  // 受付終了の日時が分からない課題は、締切を過ぎても、まだ受け付けているかもしれない。
  if (!api) return due !== null && now < due ? "open" : "unknown";
  const phase = phaseOf(due, api.closeTime, now);
  if (isSameDue(api.dueTime, item) || shown === null) return phase;
  const close = api.closeTime === null ? null : Math.max(api.closeTime, shown);
  return phaseOf(shown, close, now) === phase ? phase : "unknown";
}

function sameTitle(a: string, b: string): boolean {
  const plain = (text: string) => text.replace(/[\s\u00a0]+/g, " ").trim();
  return plain(a) === plain(b);
}

/** 画面の締切が、分までAPIと同じか。どちらかが分からなければ、違うとは言わない。 */
function isSameDue(apiDue: number | null, item: ScreenRow): boolean {
  if (item.due === null || item.due.at === null || apiDue === null) return true;
  return Math.floor(apiDue / 60_000) === Math.floor(item.due.at / 60_000);
}

/** 画面のすべてのページを読む。総件数と読んだ件数が違えば `complete` を false にする（LMS-03）。 */
async function readScreen(
  ctx: LmsContext,
  course: Course,
  placementId: string,
): Promise<{ rows: ScreenRow[]; complete: boolean }> {
  const { endpoints, lms } = ctx;
  const current = endpoints.assignmentList(course.id, placementId, "current");
  let page = parseAssignmentList(await lms.html(current), course.id);
  // 件数はあるのに行を1つも読めなければ、表の作りが変わっている。
  if (page.total > 0 && page.rows.length === 0) throw new AppError("unexpected_format");
  // 初めは1ページに5件しか出ない。全部が出ていなければ、1ページの件数を最大にして読み直す。
  if (page.first > 1 || page.last < page.total) {
    const all = endpoints.assignmentList(course.id, placementId, "all");
    page = parseAssignmentList(await lms.html(all, current), course.id);
  }
  const rows = new Map<string, ScreenRow>();
  const { total } = page;
  let read = 0;
  for (;;) {
    const consistent = page.total === total && (total === 0 || page.first === read + 1);
    if (!consistent || page.rows.length !== (total === 0 ? 0 : page.last - page.first + 1)) break;
    for (const row of page.rows) rows.set(row.assignmentId, row);
    read = page.last;
    if (read >= total) break;
    const next = endpoints.assignmentList(course.id, placementId, "next");
    page = parseAssignmentList(await lms.html(next, current), course.id);
  }
  return { rows: [...rows.values()], complete: read === total && rows.size === total };
}
