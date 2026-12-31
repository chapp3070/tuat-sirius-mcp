import * as z from "zod/v4";
import { TERM } from "../../lms/courses.ts";
import type { AttachmentRow } from "../../lms/materials.ts";
import { type Field, field } from "../tool.ts";

/** 読むだけで、同じ引数なら同じ動作になるツールの注釈。 */
export const READ = { readOnly: true, idempotent: true };

/** 複数のツールで使う入力。 */
export const input = {
  courseId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,99}$/)
    .describe("科目のID。lms_list_courses などの応答にある courseId"),
  term: z
    .string()
    .regex(TERM)
    .default("current")
    .describe("学期。current（今の学期）、all（すべて）、または 2026-1（2026年度前期）の形"),
  cursor: z.string().max(40).optional().describe("前の応答の nextCursor。続きを読むときだけ付ける"),
};

/** 複数のツールで使う出力。 */
export const course = {
  courseId: field("always", z.string()),
  courseName: field("course_name", z.string()),
};

export const body = field(
  "body",
  z.string().nullable(),
  "本文。長いときは nextCursor で続きを読む。なければ null。［取り消し線：…］は取り消された文字、^(…) は上付き、_(…) は下付き、表の〃は上の行から続く欄を表す。文字の色や太字、画像の中身は伝わらない",
);

export const attachments = field(
  "body",
  z.array(
    z.object({
      materialId: z.string().nullable().describe("lms_download_material に渡す値。保存できないものは null"),
      name: z.string(),
      mediaType: z.string().nullable(),
      size: z.number().nullable().describe("バイト数"),
    } satisfies Record<keyof AttachmentRow, z.ZodType>),
  ),
  "添付ファイル",
) satisfies Field;
