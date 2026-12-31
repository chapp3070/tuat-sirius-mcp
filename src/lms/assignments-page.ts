import { AppError } from "../errors.ts";
import { isUuid, type SiteId } from "../net/endpoints.ts";
import { attribute, children, type Element, findAll, hasClass, parseHtml, textOf } from "./dom.ts";

/**
 * 画面に出ている提出状態。
 * `returned`、`commented`、`graded` は、提出していない課題にも付くことがある。提出済みとはみなさない。
 * `resubmission_allowed` は、返却された課題を、もう一度提出できる状態。
 */
export const SUBMISSION_STATES = [
  "not_started",
  "in_progress",
  "honor_pledge_accepted",
  "submitted",
  "submitted_late",
  "resubmitted",
  "resubmitted_late",
  "returned",
  "commented",
  "graded",
  "resubmission_allowed",
  "unknown",
] as const;
export type SubmissionState = (typeof SUBMISSION_STATES)[number];

export interface ScreenRow {
  assignmentId: string;
  title: string;
  /** 画面に出ている状態の文字。 */
  stateText: string;
  state: SubmissionState;
  /** 状態の文字に提出日時があるときだけ入る、日本時間の日時。 */
  submittedAt: string | null;
  /** 画面に出ている締切。教員が表示しない設定にしていれば null。 */
  due: { text: string; at: number | null } | null;
  /** 本人がいま提出できると、画面から分かるか。false でも、提出できないとは限らない。 */
  canSubmit: boolean;
  deleted: boolean;
}

export interface ScreenPage {
  rows: ScreenRow[];
  /** 画面にある「何件目から何件目まで、全部で何件」の表示。 */
  first: number;
  last: number;
  total: number;
}

const STATE_TEXTS: [RegExp, SubmissionState][] = [
  [/^(?:再提出済み|Re-submitted)/i, "resubmitted"],
  [/^(?:提出日時|提出済み|Submitted)/i, "submitted"],
  [/^(?:開始されていません|Not Started)/i, "not_started"],
  [/^(?:進行中|In progress)/i, "in_progress"],
  [/^(?:返却されました|Returned)/i, "returned"],
  [/^(?:コメントされました|Commented)/i, "commented"],
  [/^(?:採点済み|Graded)/i, "graded"],
  [/^Honor Pledge Accepted/i, "honor_pledge_accepted"],
  [/^Resubmission Allowed/i, "resubmission_allowed"],
];
/** 題名のリンクが、提出の画面に続いていることを表す値。提出した後は、また提出できるときだけ、この値になる。 */
const SUBMIT_ACTIONS = new Set(["doView_submission", "doView_assignment_honorPledge"]);

/** 課題一覧の画面を読む。同じ表が2回出るので、初めの1つだけを使う（LMS-03）。 */
export function parseAssignmentList(html: string, site: SiteId): ScreenPage {
  const page = parseHtml(html);
  const forms = findAll(page, "form").filter((form) => attribute(form, "name") === "listAssignmentsForm");
  const [table] = forms.flatMap((form) => findAll(form, "table"));
  if (!table) {
    if (forms.length === 0 && saysEmpty(page)) return { rows: [], first: 0, last: 0, total: 0 };
    throw new AppError("unexpected_format");
  }
  const rows = findAll(table, "tr")
    // 見出しの行と、相互評価の行には、題名の欄がない。
    .filter((row) => cells(row, "title").length === 1)
    .map((row) => readRow(row, site));

  // 件数の文は言語によって語順が変わる。3つの数字は、開始、終了、総数の順に大きくなる。
  const pager = findAll(page, "*").find((element) => hasClass(element, "sakai-table-pagerLabel"));
  const numbers = ((pager && textOf(pager).match(/\d+/g)) ?? []).map(Number).sort((a, b) => a - b);
  const [first, last, total] = numbers;
  if (numbers.length !== 3 || first === undefined || last === undefined || total === undefined) {
    throw new AppError("unexpected_format");
  }
  return { rows, first, last, total };
}

/** 課題がないことを知らせる帯だけがあるか。エラーの帯は、使われていないダイアログの中にもあるので、画面の本文だけを見る。 */
function saysEmpty(page: ReturnType<typeof parseHtml>): boolean {
  const banners = findAll(page, "div")
    .filter((div) => hasClass(div, "portletBody"))
    .flatMap((body) => findAll(body, "div"));
  const has = (name: string) => banners.some((div) => hasClass(div, name));
  return has("sak-banner-info") && !has("sak-banner-error");
}

function cells(row: Element, name: string): Element[] {
  return children(row, "td").filter((cell) => attribute(cell, "headers") === name);
}

function readRow(row: Element, site: SiteId): ScreenRow {
  const [title] = cells(row, "title");
  const [status, ...otherStatus] = cells(row, "status");
  const [dueDate, ...otherDueDate] = cells(row, "dueDate");
  const link = title && findAll(title, "a").find((a) => attribute(a, "href")?.includes("sakai_action"));
  const query = URL.parse((link && attribute(link, "href")) ?? "", "https://lms.invalid")?.searchParams;
  const assignmentId = query && idFromLink(query, site);
  const name = link && clean(textOf(link));
  if (!status || !dueDate || otherStatus.length + otherDueDate.length > 0 || !assignmentId || !name) {
    throw new AppError("unexpected_format");
  }
  const stateText = clean(textOf(status));
  const { state, submittedAt } = readState(stateText);
  const due = clean(textOf(dueDate));
  return {
    assignmentId,
    title: name,
    stateText,
    state,
    submittedAt,
    due: due ? { text: due, at: parseScreenDate(due) } : null,
    // 何も出していない課題のリンクは、受付が終わっても提出の画面に続いたままなので、手がかりにしない。
    canSubmit:
      state === "resubmission_allowed" ||
      (state !== "not_started" && SUBMIT_ACTIONS.has(query.get("sakai_action") ?? "")),
    deleted: /課題が削除されています|Assignment has been deleted/.test(clean(textOf(title))),
  };
}

function clean(text: string): string {
  return text.replace(/[\s\u00a0]+/g, " ").trim();
}

/** 行のリンクから課題のIDを読む。リンク先は開かない。 */
function idFromLink(query: URLSearchParams, site: SiteId): string | null {
  const reference = query.get("assignmentReference") ?? query.get("submissionId") ?? query.get("assignmentId") ?? "";
  const [, kind, siteId, id = ""] = /^\/assignment\/([as])\/([^/]+)\/([^/]+)(?:\/[^/]+)?$/.exec(reference) ?? [];
  return kind && siteId === site && isUuid(id) ? id : null;
}

function readState(text: string): { state: SubmissionState; submittedAt: string | null } {
  const found = STATE_TEXTS.find(([pattern]) => pattern.test(text))?.[1] ?? "unknown";
  if (found !== "submitted" && found !== "resubmitted") return { state: found, submittedAt: null };
  const late = /(?:遅延|late)$/i.test(text);
  return { state: late ? `${found}_late` : found, submittedAt: screenDateText(text) };
}

const DATE_JA = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/;
const DATE_EN = /([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4})(?:,| at)? (\d{1,2}):(\d{2})\s*([AP])\.?M/i;
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** 画面の日時を、分までの日本時間で書き直す。LMSは日本時間で表示する。読めない形なら null。 */
function screenDateText(text: string): string | null {
  const two = (value: string | number | undefined) => String(value).padStart(2, "0");
  const ja = DATE_JA.exec(text);
  if (ja) return `${ja[1]}-${two(ja[2])}-${two(ja[3])}T${two(ja[4])}:${ja[5]}+09:00`;
  const en = DATE_EN.exec(text.replace(/\u202f/g, " "));
  const month = MONTHS.indexOf((en?.[1] ?? "").toLowerCase()) + 1;
  if (!en || month === 0) return null;
  const hour = (Number(en[4]) % 12) + (en[6]?.toUpperCase() === "P" ? 12 : 0);
  return `${en[3]}-${two(month)}-${two(en[2])}T${two(hour)}:${en[5]}+09:00`;
}

function parseScreenDate(text: string): number | null {
  const at = Date.parse(screenDateText(text) ?? "");
  return Number.isNaN(at) ? null : at;
}
