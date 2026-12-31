import type { MockAssignment, MockCourse, MockFile } from "../mock/world.ts";
import { announcement, assignment, course, event, file, HOUR, NOW, world } from "../mock/world.ts";
import type { Reply, TestApp } from "./app.ts";

export const SITE = "2099_01_FULL";

/** 日時によって学期が変わっても、いつも「今の学期」に入る科目のID。 */
export function thisTerm(suffix: string): string {
  const jst = new Date(NOW + 9 * HOUR);
  const month = jst.getUTCMonth() + 1;
  const year = jst.getUTCFullYear() - (month <= 3 ? 1 : 0);
  return `${year}_${month >= 4 && month <= 9 ? "01" : "02"}_${suffix}`;
}

/** LMSが持つ、渡してよい情報の全種類に、見分けるための目印を付けた科目。 */
export function fullCourse(id = SITE): MockCourse & { homework: MockAssignment; material: MockFile } {
  const material = file(id, "MARK-MATERIAL.pdf", "MARK-MATERIAL-BYTES");
  const homework = assignment("MARK-ASSIGNMENT-TITLE", {
    status: "submitted",
    submittedAt: NOW - HOUR,
    instructions: "<p>MARK-ASSIGNMENT-BODY</p>",
    attachments: [file(id, "MARK-ATTACHMENT.pdf", "x", { path: `attachment/${id}/Assignments/1/MARK-ATTACHMENT.pdf` })],
  });
  return {
    ...course(id, "MARK-COURSE-NAME", {
      assignments: [homework],
      announcements: [
        announcement("MARK-NEWS-TITLE", {
          author: "MARK-TEACHER",
          body: "<p>MARK-NEWS-BODY</p>",
          attachments: [
            file(id, "MARK-NEWS-FILE.pdf", "x", { path: `attachment/${id}/Announcements/1/MARK-NEWS-FILE.pdf` }),
          ],
        }),
      ],
      resources: [{ folder: "MARK-FOLDER" }, { file: material, inFolder: "MARK-FOLDER" }],
      lessons: [
        {
          id: 11,
          type: 2,
          name: "MARK-LESSON",
          children: [
            { id: 12, type: 5, name: "", html: "<p>MARK-LESSON-TEXT</p>" },
            { id: 13, type: 1, name: "MARK-LESSON-FILE.pdf", file: file(id, "MARK-LESSON-FILE.pdf", "x") },
          ],
        },
      ],
      events: [event("MARK-EVENT-TITLE", { creator: "MARK-CREATOR" })],
    }),
    homework,
    material,
  };
}

export const fullWorld = () => world([fullCourse()]);

/** 大学を読むすべてのMCPツールを、`fullWorld` に合う引数で1回ずつ呼ぶ。 */
export async function readEverything(app: TestApp, courseId = SITE): Promise<Record<string, Reply>> {
  const [full] = app.mock.world.courses.filter((c) => c.id === courseId);
  if (!full) throw new Error("科目がありません");
  const replies: Record<string, Reply> = {};
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    replies[name] = await app.call(name, args);
    return replies[name];
  };
  await call("sirius_status");
  await call("lms_list_courses", { term: "all" });
  await call("lms_list_assignments", { range: "all", term: "all" });
  await call("lms_get_assignment", { courseId, assignmentId: full.assignments[0]?.id });
  await call("lms_list_announcements", { term: "all" });
  await call("lms_get_announcement", { courseId, announcementId: full.announcements[0]?.id });
  const materials = await call("lms_list_materials", { courseId });
  // biome-ignore lint/suspicious/noExplicitAny: 応答の中身はツールごとに違う。
  const items = ((materials.envelope.data as any)?.items ?? []) as { materialId?: string; name?: string }[];
  const target = items.find((item) => item.name === "MARK-MATERIAL.pdf")?.materialId;
  await call("lms_download_material", { materialId: target ?? "0123456789abcdef" });
  await call("lms_list_events");
  await call("sirius_open_in_browser", { screen: "course", courseId });
  return replies;
}
