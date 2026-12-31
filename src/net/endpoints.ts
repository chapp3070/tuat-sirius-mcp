import { AppError } from "../errors.ts";

declare const brand: unique symbol;
export type SiteId = string & { readonly [brand]: "SiteId" };
/** このファイルの関数だけが作れるURL。gateway はこの型のURLにしか要求を送らない（SEC-02）。 */
export type LmsUrl = URL & { readonly [brand]: "LmsUrl" };

const SITE_ID = /^[A-Za-z0-9_-]{1,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseSiteId(value: string): SiteId | null {
  return SITE_ID.test(value) ? (value as SiteId) : null;
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

function required(ok: boolean): void {
  if (!ok) throw new AppError("unexpected_format");
}

/** 上の階層などを指す区切りか。サーバーは、符号化した点や、後ろに付いた「;」以下を取り除いてから解釈することがある。 */
function isDotSegment(segment: string): boolean {
  let name = segment;
  try {
    name = decodeURIComponent(segment);
  } catch {
    return true;
  }
  return /^\.{1,2}$/.test(name.split(";")[0] ?? "");
}

/** 一覧の上限。返ってきた件数がこれと同じなら、続きがあるかもしれないとみなす。 */
export const LIST_LIMIT = 200;
/** お知らせをさかのぼる日数。 */
export const ANNOUNCEMENT_DAYS = 365;

export type Endpoints = ReturnType<typeof createEndpoints>;

/** 大学のシステムで呼び出すパスと操作の一覧。すべてGETで、LMSに登録された内容を変えない。 */
export function createEndpoints(origin: string) {
  const url = (path: string, query: Record<string, string | number> = {}): LmsUrl => {
    const result = new URL(path, origin);
    for (const [key, value] of Object.entries(query)) result.searchParams.set(key, String(value));
    return result as LmsUrl;
  };

  return {
    session: () => url("/direct/session/current.json"),
    user: () => url("/direct/user/current.json"),
    sites: () => url("/direct/site.json", { _limit: LIST_LIMIT }),
    memberships: () => url("/direct/membership.json", { _limit: LIST_LIMIT }),
    assignments: () => url("/direct/assignment/my.json"),
    announcements: () => url("/direct/announcement/user.json", { n: LIST_LIMIT, d: ANNOUNCEMENT_DAYS }),
    calendar: (from: string, to: string) => {
      required(DATE.test(from) && DATE.test(to));
      return url("/direct/calendar/my.json", { firstDate: from, lastDate: to });
    },
    sitePages: (site: SiteId) => url(`/direct/site/${site}/pages.json`),
    /**
     * 課題一覧の画面。`current` は今の表示、`all` は1ページの件数を最大にする操作、`next` は次のページへの移動。
     * 表示件数とページの位置は、LMSの側のセッションに残る。
     */
    assignmentList: (site: SiteId, placement: string, step: "current" | "all" | "next") => {
      required(UUID.test(placement));
      const action = {
        current: {},
        all: { sakai_action: "doChange_pagesize", selectPageSize: LIST_LIMIT },
        next: { sakai_action: "doList_next" },
      }[step];
      return url(`/portal/site/${site}/tool/${placement}`, { panel: "Main", ...action });
    },
    resources: (site: SiteId) => url(`/direct/content/site/${site}.json`),
    lessons: (site: SiteId) => url(`/direct/lessons/site/${site}.json`),
    lesson: (id: string) => {
      required(/^\d{1,18}$/.test(id));
      return url(`/direct/lessons/lesson/${id}.json`);
    },
    /** その科目のファイルだけを指せる。LMSが返した場所を正規化してから調べる。 */
    file: (site: SiteId, location: string) => {
      required(!location.includes("\\") && !/%(?:2f|5c|00)/i.test(location));
      const target = URL.parse(location, origin);
      required(target !== null && target.origin === new URL(origin).origin);
      const path = (target as URL).pathname;
      required(["group", "attachment"].some((kind) => path.startsWith(`/access/content/${kind}/${site}/`)));
      required(!path.endsWith("/"));
      required(!path.split("/").some(isDotSegment));
      return url(path);
    },
  };
}
