import * as z from "zod/v4";
import type { AutoLoginState } from "../../auth/auto-login.ts";
import type { LoginResult } from "../../auth/login.ts";
import { VERSION } from "../../constants.ts";
import { AppError } from "../../errors.ts";
import type { LmsContext } from "../../lms/context.ts";
import { findCourse } from "../../lms/courses.ts";
import { findPlace, TOOL_IDS, type ToolName } from "../../lms/places.ts";
import { INFO_KIND_NAMES, INFO_KINDS } from "../../privacy/policy.ts";
import { defineTool, field } from "../tool.ts";
import { input, READ } from "./common.ts";

interface StatusRow {
  version: string;
  loggedIn: boolean;
  lastLogin: LoginResult | null;
  autoLogin: AutoLoginState;
  saveSession: boolean;
  materialsDirSet: boolean;
  shared: string[];
  notShared: string[];
}

export const status = defineTool({
  name: "sirius_status",
  title: "接続の状態",
  description:
    "LMSにログインしているか、本人がAIに渡すと決めた情報の種類、使える機能を返す。sirius_login が in_progress を返した後の確認にも使う。",
  input: z.strictObject({}),
  fields: {
    version: field("always", z.string()),
    loggedIn: field("always", z.boolean(), "LMSにログインしているか。false なら sirius_login を呼ぶ"),
    lastLogin: field(
      "always",
      z.enum(["valid", "waiting_for_user", "cancelled", "timed_out", "auto_login_stopped"]).nullable(),
      "直近の sirius_login の結果。waiting_for_user は、開いた画面で本人の操作を待っている状態",
    ),
    autoLogin: field(
      "always",
      z.enum(["off", "ready", "stopped"]),
      "自動ログイン。stopped は、前回失敗したため本人が登録し直すまで使わない状態",
    ),
    saveSession: field("always", z.boolean(), "ログインの状態をPCに残す設定か"),
    materialsDirSet: field("always", z.boolean(), "教材の保存先が決まっているか"),
    shared: field("always", z.array(z.string()), "AIに渡す情報の種類"),
    notShared: field("always", z.array(z.string()), "AIに渡さない情報の種類。変えられるのは本人だけ"),
  },
  list: false,
  hints: READ,
  async run({ services, call, config }) {
    const loggedIn = await services.gateway.withTurn(call, (lms) => services.sessions.isActive(lms, config));
    const labels = (shared: boolean) =>
      INFO_KIND_NAMES.filter((kind) => config.kinds[kind] === shared).map((kind) => INFO_KINDS[kind].label);
    const row: StatusRow = {
      version: VERSION,
      loggedIn,
      lastLogin: services.login.last(),
      autoLogin: await services.autoLogin.state(),
      saveSession: config.saveSession,
      materialsDirSet: config.materialsDir !== null,
      shared: labels(true),
      notShared: labels(false),
    };
    return { rows: [row] };
  },
});

interface LoginRow {
  loggedIn: boolean;
  message: string;
}

export const login = defineTool({
  name: "sirius_login",
  title: "ログイン",
  description:
    "本人が統合認証にログインするためのブラウザー画面を開く。すでにログインしていれば何もしない。本人の操作が時間内に終わらなければ in_progress を返すので、少し待ってから sirius_status で確かめる。パスワードや認証コードを会話で尋ねてはいけない。",
  input: z.strictObject({}),
  fields: {
    loggedIn: field("always", z.boolean()),
    message: field("always", z.string()),
  },
  list: false,
  hints: { readOnly: false, idempotent: true },
  async run({ services, call, config }) {
    const result = await services.login.start(call, config);
    if (result === "cancelled") throw new AppError("login_cancelled");
    if (result === "timed_out") throw new AppError("login_timed_out");
    if (result === "auto_login_stopped") throw new AppError("auto_login_stopped");
    const loggedIn = result === "valid";
    const row: LoginRow = {
      loggedIn,
      message: loggedIn
        ? "LMSにログインしています。"
        : "ログインの画面を開いています。見当たらなければ、ほかの窓の後ろかタスクバーを見るよう、本人に伝えてください。ログインし終えたら、sirius_status で確かめてください。",
    };
    return { rows: [row], inProgress: !loggedIn };
  },
});

const SCREENS = ["home", "course", ...(Object.keys(TOOL_IDS) as ToolName[])] as const;

interface OpenRow {
  opened: boolean;
  url: string;
}

export const openInBrowser = defineTool({
  name: "sirius_open_in_browser",
  title: "ブラウザーで開く",
  description:
    "LMSの画面を、本人がふだん使うブラウザーで開く。画面の内容はAIには返らない。成績、メッセージ、小テストなど、本ツールが読まない画面を本人に見てもらうときにも使う。課題を1件だけ開くことはできないので、その科目の課題一覧（assignments）を開く。",
  input: z.strictObject({
    screen: z
      .enum(SCREENS)
      .describe(
        "開く画面。home（LMSの最初の画面）、course（科目の最初の画面）、assignments（課題）、announcements（お知らせ）、lessons（授業）、resources（授業資料）、quizzes（小テスト）、calendar（カレンダー）、grades（成績）、messages（メッセージ）",
      ),
    courseId: input.courseId.optional().describe("科目のID。home のほかは必ず付ける"),
  }),
  fields: {
    opened: field("always", z.boolean()),
    url: field("always", z.string()),
  },
  list: false,
  hints: { readOnly: false, idempotent: false },
  async run({ services, lms }, { screen, courseId }) {
    let path = "/portal";
    if (screen !== "home") {
      if (courseId === undefined) throw new AppError("not_found");
      const found = await lms(async (ctx) => ({ rows: [await screenPath(ctx, courseId, screen)] }));
      path = found.rows[0] ?? path;
    }
    const url = services.lmsOrigin + path;
    await services.openExternal(url);
    const row: OpenRow = { opened: true, url };
    return { rows: [row], sourceUrl: url };
  },
});

async function screenPath(ctx: LmsContext, courseId: string, screen: "course" | ToolName): Promise<string> {
  const course = await findCourse(ctx, courseId);
  if (screen === "course") return `/portal/site/${course.id}`;
  const place = await findPlace(ctx, course, screen);
  if (!place) throw new AppError("no_screen");
  return place.path;
}
