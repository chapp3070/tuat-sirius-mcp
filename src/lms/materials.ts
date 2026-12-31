import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import type { LmsUrl } from "../net/endpoints.ts";
import type { CourseKind } from "../privacy/policy.ts";
import { HIDDEN_TEXT_WARNING, removeInvisible } from "../text.ts";
import type { LmsContext, Missing } from "./context.ts";
import type { Course } from "./courses.ts";
import { htmlToText } from "./html.ts";
import { missingReason, type Source } from "./scan.ts";
import { type ApiAttachment, type ApiLesson, lessonShape, lessonsShape, resourcesShape } from "./shapes.ts";

/** 保存できる教材や添付。ファイルは場所を、ページは文字を持つ。 */
export type Material = { id: string; courseId: string; name: string; rule: CourseKind } & Content;
type Content =
  | { kind: "file"; url: LmsUrl }
  /** `warnings` は、画面で読めない文字についての警告。 */
  | { kind: "page"; text: string; warnings: readonly string[] };

export interface MaterialRow {
  courseId: string;
  courseName: string;
  /** 保存するときに指定する値。リンクなど、保存できないものは null。 */
  materialId: string | null;
  kind: "file" | "page" | "link";
  name: string;
  /** 入っている場所。上の階層から順に並べる。 */
  folder: string[];
  source: "lessons" | "resources";
  mediaType: string | null;
  size: number | null;
  linkUrl: string | null;
  /** 開く前に、LMSの画面で著作権についての確認に同意する必要がある。 */
  needsConsent: boolean;
}

export interface AttachmentRow {
  materialId: string | null;
  name: string;
  mediaType: string | null;
  size: number | null;
}

/** 起動のたびに変わる鍵で作るので、前の起動や別の人の一覧で見たIDは使えない。 */
const idKey = randomBytes(32);

/** 一覧で返したものだけを、保存の対象として覚えておく。`rule` は、保存に要る許可の種類。 */
function remember(ctx: LmsContext, course: Course, rule: CourseKind, name: string, content: Content): string {
  const seed = [ctx.session.epoch, course.id, rule, name, content.kind === "file" ? content.url.href : content.text];
  const id = createHmac("sha256", idKey).update(JSON.stringify(seed)).digest("base64url").slice(0, 16);
  const material: Material = { id, courseId: course.id, name, rule, ...content };
  ctx.memory.set(`material:${id}`, ctx.session.epoch, material, Number.POSITIVE_INFINITY);
  return id;
}

export function findMaterial(ctx: LmsContext, id: string): Material | null {
  return ctx.memory.get<Material>(`material:${id}`, ctx.session.epoch);
}

function rememberFile(ctx: LmsContext, course: Course, rule: CourseKind, name: string, location: string) {
  try {
    const url = ctx.endpoints.file(course.id, location);
    return remember(ctx, course, rule, withExtension(name, url), { kind: "file", url });
  } catch {
    // ほかの科目や外部のサイトを指す場所は、保存の対象にしない。
    return null;
  }
}

/** LMSで付けた題名には、拡張子がないことがある。保存した後に開けるように、URLにある拡張子を補う。 */
function withExtension(name: string, url: URL): string {
  const extension = path.extname(fileNameFromUrl(url.pathname));
  const usable = /^\.[a-z0-9]{1,10}$/i.test(extension);
  return usable && !name.toLowerCase().endsWith(extension.toLowerCase()) ? name + extension : name;
}

/** 課題とお知らせの添付。 */
export function attachmentRows(
  ctx: LmsContext,
  course: Course,
  attachments: readonly ApiAttachment[],
): AttachmentRow[] {
  return attachments.map((a) => {
    const name = a.name || fileNameFromUrl(a.url);
    const materialId = rememberFile(ctx, course, "body", name, a.url);
    return { materialId, name, mediaType: a.type || null, size: a.size };
  });
}

/** 一覧を読む手順の1つ。読んだ結果から、すぐ後に行う手順が分かることがある。 */
type Step = (ctx: LmsContext) => Promise<{ rows: MaterialRow[]; next?: Step[] }>;

/**
 * 「授業」と「授業資料」の両方から教材を集める（LMS-07）。
 * 1回に1件ずつ読み、読めない部分があっても残りを続ける。ページの多い科目では、続きを別の呼び出しで読む。
 */
export function materialSource(course: Course): Source<MaterialRow> {
  const steps: Step[] = [
    async (ctx) => {
      const { lessons_collection: tops } = await ctx.lms.json(ctx.endpoints.lessons(course.id), lessonsShape);
      return { rows: [], next: tops.map((top) => readLesson(course, top)) };
    },
    async (ctx) => ({ rows: await readResources(ctx, course) }),
  ];
  return {
    async next(ctx) {
      const stamp = ctx.memory.stamp(ctx.lms.now());
      const missing: Missing[] = [];
      const [step] = steps;
      let result: Awaited<ReturnType<Step>> = { rows: [] };
      try {
        if (step) result = await step(ctx);
      } catch (error) {
        missing.push({ courseId: course.id, reason: missingReason(error) });
      }
      steps.splice(0, 1, ...(result.next ?? []));
      return { rows: result.rows, missing, stamp, done: steps.length === 0 };
    },
  };
}

function readLesson(course: Course, top: { id: string; lessonTitle: string }): Step {
  return async (ctx) => {
    const page = await ctx.lms.json(ctx.endpoints.lesson(top.id), lessonShape);
    if (page.hidden) return { rows: [] };
    return { rows: lessonRows(ctx, course, { ...page, name: page.name || top.lessonTitle }, []) };
  };
}

async function readResources(ctx: LmsContext, course: Course): Promise<MaterialRow[]> {
  const { content_collection: items } = await ctx.lms.json(ctx.endpoints.resources(course.id), resourcesShape);
  const root = `/content/group/${course.id}/`;
  const rows: MaterialRow[] = [];
  for (const item of items) {
    if (item.type === "collection") continue;
    const folder = item.container.startsWith(root) ? item.container.slice(root.length).split("/").filter(Boolean) : [];
    const link = item.webLinkUrl ?? null;
    const name = item.title || fileNameFromUrl(item.url);
    rows.push({
      courseId: course.id,
      courseName: course.name,
      materialId: link ? null : rememberFile(ctx, course, "materials", name, item.url),
      kind: link ? "link" : "file",
      name,
      folder,
      source: "resources",
      mediaType: link ? null : item.type || null,
      size: link ? null : item.size,
      // 押すとPCのプログラムが動くような、ほかの種類のリンクは渡さない。
      linkUrl: link && /^https?:/i.test(link) ? link : null,
      needsConsent: item.copyrightAlert,
    });
  }
  return rows;
}

const LESSON_TYPE = { file: 1, page: 2, text: 5, embedded: 7 } as const;
const MEDIA_TYPE = /^[a-z]+\/[\w.+-]+$/i;

/** 「授業」の1ページと、その中のページを、順にたどる。 */
function lessonRows(ctx: LmsContext, course: Course, page: ApiLesson, parents: string[]): MaterialRow[] {
  const base = {
    courseId: course.id,
    courseName: course.name,
    source: "lessons" as const,
    needsConsent: false,
    size: null,
    linkUrl: null,
  };
  const inside = [...parents, page.name];
  const rows: MaterialRow[] = [];
  const texts = page.contentsList.filter((item) => item.type === LESSON_TYPE.text).map((item) => htmlToText(item.html));
  const { text, suspicious } = removeInvisible(
    texts
      .map((part) => part.text)
      .filter(Boolean)
      .join("\n\n"),
  );
  if (text) {
    const warnings = new Set([...texts.flatMap((part) => part.warnings), ...(suspicious ? [HIDDEN_TEXT_WARNING] : [])]);
    const materialId = remember(ctx, course, "materials", page.name, { kind: "page", text, warnings: [...warnings] });
    rows.push({ ...base, materialId, kind: "page", name: page.name, folder: parents, mediaType: "text/plain" });
  }
  for (const item of page.contentsList) {
    if (item.type === LESSON_TYPE.page) rows.push(...lessonRows(ctx, course, item, inside));
    // ページに埋め込んだ動画やPDFなども、ファイルとして扱う。
    if ((item.type !== LESSON_TYPE.file && item.type !== LESSON_TYPE.embedded) || !item.url) continue;
    const name = item.name || fileNameFromUrl(item.url);
    const materialId = rememberFile(ctx, course, "materials", name, item.url);
    const outside = materialId === null && /^https?:/i.test(item.url);
    // 埋め込んだものの種類は、ほかの項目では本文が入る場所に書かれている。
    const mediaType = item.contentType || (MEDIA_TYPE.test(item.html) ? item.html : null);
    rows.push({
      ...base,
      materialId,
      kind: outside ? "link" : "file",
      name,
      folder: inside,
      mediaType: outside ? null : mediaType,
      linkUrl: outside ? item.url : null,
    });
  }
  return rows;
}

export function fileNameFromUrl(url: string): string {
  const last = url.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1) ?? "";
  try {
    return decodeURIComponent(last) || "名前なし";
  } catch {
    return last || "名前なし";
  }
}
