import { AppError } from "../errors.ts";
import { LIST_LIMIT, parseSiteId, type SiteId } from "../net/endpoints.ts";
import { currentTerm } from "../time.ts";
import type { LmsContext, Missing } from "./context.ts";
import type { Remembered, Stamp } from "./memory.ts";
import { membershipsShape, sitesShape } from "./shapes.ts";

/** 本人が学生として登録されていると確かめた科目。ほかの機能は、この型の科目だけを受け取る（AUTH-08）。 */
export interface Course {
  readonly id: SiteId;
  readonly name: string;
  /** 年度と学期。LMSの科目のIDから読む。読めなければ null。 */
  readonly year: number | null;
  readonly semester: 1 | 2 | null;
  /** 授業の科目か。違うものには、学科やサークルの連絡用の場所などがある。 */
  readonly isCourse: boolean;
}

export interface CourseList {
  courses: Course[];
  /** 一覧が上限に達していて、続きがあるかもしれない。 */
  truncated: boolean;
  /** 学生ではない役割で登録されている、または役割が分からないため、除いた数。 */
  excluded: number;
}

const STUDENT_ROLES = new Set(["Student", "access"]);

export function loadCourses(ctx: LmsContext): Promise<Remembered<CourseList>> {
  const { lms, endpoints, memory, session } = ctx;
  return memory.remember("courses", session.epoch, lms.now, async () => {
    const { site_collection: sites } = await lms.json(endpoints.sites(), sitesShape);
    const { membership_collection: memberships } = await lms.json(endpoints.memberships(), membershipsShape);
    const roles = new Map(memberships.map((m) => [m.locationReference.replace(/^\/site\//, ""), m.memberRole]));
    const courses: Course[] = [];
    for (const site of sites) {
      const id = parseSiteId(site.id);
      if (!id || !STUDENT_ROLES.has(roles.get(site.id) ?? "")) continue;
      courses.push({ id, name: site.title, ...termOf(site.id), isCourse: site.type === "course" });
    }
    return {
      courses,
      truncated: sites.length >= LIST_LIMIT || memberships.length >= LIST_LIMIT,
      excluded: sites.length - courses.length,
    };
  });
}

/** 科目のIDの先頭にある年度と学期の番号を読む。 */
export function termOf(id: string): { year: number | null; semester: 1 | 2 | null } {
  const [, year, term] = /^(\d{4})_(\d{2})_/.exec(id) ?? [];
  if (!year) return { year: null, semester: null };
  return { year: Number(year), semester: term === "01" ? 1 : term === "02" ? 2 : null };
}

/** 学期の指定。`current` は今の学期、`all` はすべて、`2099-1` は2099年度前期。 */
export const TERM = /^(?:current|all|\d{4}-[12])$/;

/** 学期の指定を、年度と学期の番号にする。`all` なら null。 */
export function parseTerm(term: string, now: Date): { year: number; semester: number } | null {
  if (term === "all") return null;
  if (term === "current") return currentTerm(now);
  const [year = 0, semester = 0] = term.split("-").map(Number);
  return { year, semester };
}

/** 指定された学期の科目か。年度や学期が分からない科目は、見落としを避けるために含める（LMS-01）。 */
export function inTerm(course: Course, term: string, now: Date): boolean {
  const wanted = parseTerm(term, now);
  if (!wanted) return true;
  return (course.year ?? wanted.year) === wanted.year && (course.semester ?? wanted.semester) === wanted.semester;
}

export interface PickedCourses {
  courses: Course[];
  /** 一覧が上限に達していて、欠けがあるかもしれないとき。 */
  missing: Missing[];
  /** 学生ではない役割の科目を省いたとき。 */
  warnings: string[];
  stamp: Stamp;
}

/** 科目か学期の指定に当てはまる科目。省いたものがあれば、それも伝える。 */
export async function pickCourses(
  ctx: LmsContext,
  { courseId, term }: { courseId?: string | undefined; term: string },
): Promise<PickedCourses> {
  const { value, stamp } = await loadCourses(ctx);
  if (courseId !== undefined) return { courses: [await findCourse(ctx, courseId)], missing: [], warnings: [], stamp };
  return {
    courses: value.courses.filter((course) => inTerm(course, term, ctx.lms.now())),
    missing: value.truncated ? [{ courseId: null, reason: "limit" }] : [],
    warnings:
      value.excluded > 0
        ? [`学生以外の役割で登録されている科目と、役割が分からない科目を、${value.excluded}件省きました。`]
        : [],
    stamp,
  };
}

export async function findCourse(ctx: LmsContext, courseId: string): Promise<Course> {
  const { value } = await loadCourses(ctx);
  const found = value.courses.find((course) => course.id === courseId);
  if (!found) throw new AppError("not_found");
  return found;
}
