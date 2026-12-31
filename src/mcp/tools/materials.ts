import * as z from "zod/v4";
import { AppError } from "../../errors.ts";
import { findCourse } from "../../lms/courses.ts";
import { type DownloadProgress, saveMaterial } from "../../lms/download.ts";
import { findMaterial, type MaterialRow, materialSource } from "../../lms/materials.ts";
import { readList } from "../../lms/scan.ts";
import { isAllowed } from "../../privacy/policy.ts";
import { createRedactor } from "../../privacy/redact.ts";
import { defineTool, type Field, field } from "../tool.ts";
import { course as courseFields, input, READ } from "./common.ts";

export const listMaterials = defineTool({
  name: "lms_list_materials",
  title: "教材の一覧",
  description:
    "科目1つの教材（「授業」と「授業資料」にあるファイル、ページ、リンク）を返す。本人が教材を許可した科目でだけ使える。",
  input: z.strictObject({ courseId: input.courseId, cursor: input.cursor }),
  fields: {
    ...courseFields,
    materialId: field(
      "materials",
      z.string().nullable(),
      "lms_download_material に渡す値。リンクなど、保存できないものは null",
    ),
    kind: field("materials", z.enum(["file", "page", "link"])),
    name: field("materials", z.string()),
    folder: field("materials", z.array(z.string()), "入っている場所。上の階層から順に並ぶ"),
    source: field("materials", z.enum(["lessons", "resources"]), "lessons は「授業」、resources は「授業資料」"),
    mediaType: field("materials", z.string().nullable()),
    size: field("materials", z.number().nullable(), "バイト数。分からなければ null"),
    linkUrl: field("materials", z.string().nullable()),
    needsConsent: field("materials", z.boolean(), "true なら、LMSの画面で本人が著作権の確認に同意するまで保存できない"),
  } satisfies Record<keyof MaterialRow, Field>,
  list: true,
  hints: READ,
  async run({ config, lms }, { courseId, cursor }) {
    if (!isAllowed("materials", courseId, config)) throw new AppError("not_allowed");
    return lms(async (ctx) => {
      const course = await findCourse(ctx, courseId);
      const page = await readList(ctx, {
        list: "materials",
        courseId,
        key: "",
        cursor,
        open: async () => ({ source: materialSource(course) }),
      });
      return { ...page, sourceUrl: `${ctx.origin}/portal/site/${course.id}` };
    });
  },
});

interface DownloadRow extends DownloadProgress {
  courseId: string;
}

export const downloadMaterial = defineTool({
  name: "lms_download_material",
  title: "教材の保存",
  description:
    "教材か添付ファイルを、本人が決めたフォルダーに保存する。同じ名前のファイルは上書きせず、番号を付けて保存する。時間内に終わらなければ in_progress を返すので、同じ引数でもう一度呼ぶと続きから保存する。",
  input: z.strictObject({
    materialId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16}$/)
      .describe("lms_list_materials、lms_get_assignment、lms_get_announcement の応答にある materialId"),
  }),
  fields: {
    courseId: courseFields.courseId,
    savedPath: field("always", z.string().nullable(), "保存したファイル。まだ途中か、場所を返せなければ null"),
    relativePath: field("always", z.string(), "保存先のフォルダーからの場所"),
    receivedBytes: field("always", z.number()),
    totalBytes: field("always", z.number().nullable()),
  } satisfies Record<keyof DownloadRow, Field>,
  list: false,
  hints: { readOnly: false, idempotent: false },
  async run({ config, lms }, { materialId }) {
    const root = config.materialsDir;
    if (root === null) throw new AppError("materials_dir_unset");
    return lms(async (ctx) => {
      const material = findMaterial(ctx, materialId);
      if (!material) throw new AppError("not_found");
      // 一覧を返した後に、本人が許可を外していることがある。
      if (!isAllowed(material.rule, material.courseId, config)) throw new AppError("not_allowed");
      const course = await findCourse(ctx, material.courseId);
      // 科目名を渡さない設定なら、AIに返す場所にも科目名を入れない。
      const folderName = isAllowed("course_name", course.id, config) ? course.name : course.id;
      const progress = await saveMaterial(ctx, material, root, folderName);
      const row: DownloadRow = { courseId: course.id, ...progress };
      const warnings: string[] = [];
      // 伏せ字の入った場所を渡しても、そのファイルは開けない。
      const { redact } = createRedactor(ctx.session.identity, config);
      if (row.savedPath !== null && redact(row.savedPath) !== row.savedPath) {
        row.savedPath = null;
        warnings.push("保存しましたが、場所に伏せる情報が含まれるため、完全な場所を返していません。");
        // Windowsのユーザー名が氏名だと、ふつうの保存先では、いつもこうなる。
        if (redact(root) !== root) {
          warnings.push(
            "本人が端末で `npx -y @chapp3070/tuat-sirius-mcp setup` を実行し、保存先を氏名などの入らないフォルダーに変えると、次から完全な場所を返せます。",
          );
        }
      }
      if (material.kind === "page") warnings.push(...material.warnings);
      return {
        rows: [row],
        inProgress: progress.savedPath === null,
        fetchedAt: ctx.lms.now(),
        sourceUrl: `${ctx.origin}/portal/site/${course.id}`,
        warnings,
      };
    });
  },
});
