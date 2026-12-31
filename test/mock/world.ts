import { createHash } from "node:crypto";

// 合成データ。年度は2099年、学籍番号は99999999999に固定し、実在のものと混ざらないようにする。

export type StatusKind =
  | "not_started"
  | "in_progress"
  | "honor_pledge"
  | "submitted"
  | "submitted_late"
  | "resubmitted"
  | "returned"
  | "commented"
  | "graded"
  | "resubmission_allowed"
  | "changed_wording";

export interface MockFile {
  name: string;
  /** /access/content/ から後の場所。 */
  path: string;
  type: string;
  bytes: Buffer;
  modified?: number;
  consent?: boolean;
  noRange?: boolean;
}

export interface MockAssignment {
  id: string;
  title: string;
  openAt: number;
  dueAt: number;
  closeAt: number;
  submissionType: string;
  allowResubmission: boolean;
  status: StatusKind;
  submittedAt?: number;
  /** 提出した後や受付終了の後でも、本人が提出できるか。 */
  canSubmit?: boolean;
  instructions: string;
  attachments: MockFile[];
  /** 画面の一覧に出るか。APIと画面を読む間に、変わることがある。 */
  onScreen: boolean;
  dueHidden?: boolean;
}

export interface MockAnnouncement {
  id: string;
  title: string;
  body: string;
  createdOn: number;
  author: string;
  attachments: MockFile[];
}

export interface MockLessonItem {
  id: number;
  type: number;
  name: string;
  html?: string;
  file?: MockFile;
  hidden?: boolean;
  children?: MockLessonItem[];
}

export interface MockResource {
  file?: MockFile;
  folder?: string;
  link?: { name: string; url: string };
  /** 入っているフォルダーの名前。 */
  inFolder?: string;
  hidden?: boolean;
}

export interface MockEvent {
  id: string;
  title: string;
  at: number;
  durationMs?: number;
  type: string;
  creator: string;
}

export interface MockCourse {
  id: string;
  title: string;
  type: "course" | "project";
  /** 空文字なら、所属の一覧に出さない。 */
  role: string;
  assignments: MockAssignment[];
  announcements: MockAnnouncement[];
  resources: MockResource[];
  lessons: MockLessonItem[] | "error";
  events: MockEvent[];
  noAssignmentTool?: boolean;
}

export interface MockUser {
  userId: string;
  loginId: string;
  password: string;
  totpSecret: string;
  studentId: string;
  displayName: string;
  email: string;
}

export interface World {
  user: MockUser;
  courses: MockCourse[];
  lang: "ja" | "en";
}

export const NOW = Date.now();
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** 名前から決まる、いつも同じUUID。 */
export function uuid(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const USER: MockUser = {
  userId: uuid("user"),
  loginId: "x999999z",
  password: "MARK-PASSWORD-7f3a",
  totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
  studentId: "99999999999",
  displayName: "試験　太郎",
  email: "taro.shiken@example.ac.jp",
};

export function file(site: string, name: string, content: string | Buffer, extra: Partial<MockFile> = {}): MockFile {
  return {
    name,
    path: `group/${site}/${name}`,
    type: "application/pdf",
    bytes: Buffer.from(content),
    modified: NOW - DAY,
    ...extra,
  };
}

export function assignment(title: string, extra: Partial<MockAssignment> = {}): MockAssignment {
  return {
    id: uuid(`assignment:${title}`),
    title,
    openAt: NOW - 7 * DAY,
    dueAt: NOW + 3 * DAY,
    closeAt: NOW + 5 * DAY,
    submissionType: "TEXT_AND_ATTACHMENT_ASSIGNMENT_SUBMISSION",
    allowResubmission: false,
    status: "not_started",
    instructions: "",
    attachments: [],
    onScreen: true,
    ...extra,
  };
}

export function announcement(title: string, extra: Partial<MockAnnouncement> = {}): MockAnnouncement {
  return {
    id: uuid(`announcement:${title}`),
    title,
    body: "",
    createdOn: NOW - DAY,
    author: "",
    attachments: [],
    ...extra,
  };
}

export function event(title: string, extra: Partial<MockEvent> = {}): MockEvent {
  return { id: uuid(`event:${title}`), title, at: NOW + DAY, type: "Activity", creator: "", ...extra };
}

export function course(id: string, title: string, extra: Partial<MockCourse> = {}): MockCourse {
  return {
    id,
    title,
    type: "course",
    role: "Student",
    assignments: [],
    announcements: [],
    resources: [],
    lessons: [],
    events: [],
    ...extra,
  };
}

export function world(courses: MockCourse[], extra: Partial<World> = {}): World {
  return { user: USER, lang: "ja", courses, ...extra };
}
