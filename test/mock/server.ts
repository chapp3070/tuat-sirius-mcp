import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { assignmentListPage, idpLoginPage, idpSecondFactorPage, type ListTweak, page } from "./render.ts";
import { type MockAssignment, type MockCourse, type MockFile, type MockLessonItem, uuid, type World } from "./world.ts";

export interface LogEntry {
  host: "lms" | "idp" | "other";
  method: string;
  path: string;
  query: URLSearchParams;
  /** 受け取った時刻と、本文を渡し終えたか、途中で切れた時刻（performance.now()）。 */
  start: number;
  end: number;
  userAgent: string;
  status: number;
}

export type Fault =
  | { kind: "status"; status: number; retryAfter?: string }
  | { kind: "delay"; ms: number }
  | { kind: "drop" }
  | { kind: "truncate" }
  | { kind: "html" }
  | { kind: "redirect"; to: string }
  | { kind: "new_session" }
  | { kind: "transform"; body: (body: string) => string }
  | ({ kind: "list" } & ListTweak);

interface PlannedFault {
  path: string | RegExp;
  from: number;
  times: number;
  seen: number;
  fault: Fault;
}

interface Session {
  loggedIn: boolean;
  requests: number;
  /** 課題一覧の、ページの位置と1ページの件数。実物と同じく、セッションに残る。 */
  lists: Map<string, { first: number; size: number }>;
}

const BRACKET = /[.*+?^${}()|[\]\\]/g;

export class MockServer {
  world: World;
  readonly log: LogEntry[] = [];
  /** 統合認証に届いた送信。値は、パスワードか認証コードの種類だけを残す。 */
  readonly submissions: ("password" | "totp" | "email")[] = [];
  dateOffsetMs = 0;
  /** ログインの後、この回数だけ応答したら、セッションが切れる。 */
  expireAfter = Number.POSITIVE_INFINITY;
  /** パスキーを登録している人か。 */
  passkey = false;
  /** 二段階認証を求めるか。 */
  secondFactor = true;
  /** 二段階認証の方法を選ぶ部品が出るか。 */
  methodChooser = true;
  /** ログイン画面の作りを変えて、想定外の画面を再現する。 */
  loginPage: ((assets: string) => string) | null = null;
  /** ログイン画面に埋め込む部品。許可していない相手へ誘導する試験で使う。 */
  loginAssets = "";
  lmsOrigin = "";
  idpOrigin = "";
  otherOrigin = "";
  #sessions = new Map<string, Session>();
  #tickets = new Set<string>();
  #usedCodes = new Set<string>();
  #passwordOk = new Set<string>();
  #faults: PlannedFault[] = [];
  #servers: Server[] = [];

  constructor(world: World) {
    this.world = world;
  }

  static async start(world: World): Promise<MockServer> {
    const mock = new MockServer(world);
    mock.lmsOrigin = await mock.#listen("127.0.0.1", "lms", (q, s, url) => mock.#lms(q, s, url));
    mock.idpOrigin = await mock.#listen("127.0.0.2", "idp", (q, s, url) => mock.#idp(q, s, url));
    mock.otherOrigin = await mock.#listen("127.0.0.3", "other", async (_q, s) => {
      s.end("other");
    });
    return mock;
  }

  async close(): Promise<void> {
    await Promise.all(
      this.#servers.map((server) => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      }),
    );
  }

  /** ログイン済みのCookieを作る。 */
  login(): Map<string, string> {
    const id = `${randomUUID()}.mock`;
    this.#sessions.set(id, { loggedIn: true, requests: 0, lists: new Map() });
    return new Map([
      ["SAKAI2SESSIONID", id],
      ["_shibsession_6d6f636b", "MARK-SHIB-COOKIE"],
    ]);
  }

  /** ログイン中のセッションをすべて切る。 */
  expireAll(): void {
    this.#sessions.clear();
  }

  /** `path` に合う `nth` 件目から `times` 件の応答に、故障を起こす。 */
  fail(path: string | RegExp, fault: Fault, { nth = 1, times = Number.POSITIVE_INFINITY } = {}): void {
    this.#faults.push({ path, from: nth, times, seen: 0, fault });
  }

  clearFaults(): void {
    this.#faults = [];
  }

  requests(path: string | RegExp = /./): LogEntry[] {
    return this.log.filter((entry) => entry.host === "lms" && matches(path, entry.path));
  }

  #listen(
    address: string,
    host: LogEntry["host"],
    handle: (q: IncomingMessage, s: ServerResponse, url: URL) => Promise<void>,
  ): Promise<string> {
    return new Promise((resolve) => {
      const server = createServer((q, s) => {
        const url = new URL(q.url ?? "/", `http://${address}`);
        const entry: LogEntry = {
          host,
          method: q.method ?? "",
          path: url.pathname,
          query: url.searchParams,
          start: performance.now(),
          end: Number.POSITIVE_INFINITY,
          userAgent: q.headers["user-agent"] ?? "",
          status: 0,
        };
        this.log.push(entry);
        // 閉じた知らせは、PCが混んでいると遅れて届く。本文を渡した時刻を終わりとし、途中で切れたときだけ知らせを使う。
        const end = s.end.bind(s) as (...args: unknown[]) => ServerResponse;
        s.end = (...args: unknown[]) => {
          entry.end = performance.now();
          return end(...args);
        };
        s.on("close", () => {
          if (!s.writableEnded) entry.end = performance.now();
          entry.status = s.statusCode;
        });
        s.sendDate = false;
        s.setHeader("date", new Date(Date.now() + this.dateOffsetMs).toUTCString());
        // 実物の応答には、ヘッダーが何行も付く。少ないと、通信の直後に終わるときの異常終了を再現できない。
        for (let i = 1; i <= 20; i += 1) s.setHeader(`x-mock-${i}`, "MARK-UNKNOWN-HEADER");
        handle(q, s, url).catch((error) => {
          s.statusCode = 500;
          s.end(String(error));
        });
      });
      this.#servers.push(server);
      server.listen(0, address, () => resolve(`http://${address}:${(server.address() as AddressInfo).port}`));
    });
  }

  #takeFault(path: string): Fault | null {
    for (const planned of this.#faults) {
      if (!matches(planned.path, path)) continue;
      planned.seen += 1;
      if (planned.seen >= planned.from && planned.seen < planned.from + planned.times) return planned.fault;
    }
    return null;
  }

  #session(q: IncomingMessage): Session | null {
    const id = /SAKAI2SESSIONID=([^;]+)/.exec(q.headers.cookie ?? "")?.[1] ?? "";
    const session = this.#sessions.get(id) ?? null;
    if (session?.loggedIn) {
      session.requests += 1;
      if (session.requests > this.expireAfter) {
        this.#sessions.delete(id);
        return null;
      }
    }
    return session;
  }

  async #lms(q: IncomingMessage, s: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname;
    const fault = this.#takeFault(path);
    let transform = (body: string) => body;
    let list: ListTweak = {};
    let forceNewSession = false;
    if (fault) {
      if (fault.kind === "status") {
        if (fault.retryAfter !== undefined) s.setHeader("retry-after", fault.retryAfter);
        s.statusCode = fault.status;
        s.end("MARK-ERROR-BODY");
        return;
      }
      if (fault.kind === "drop") return void s.destroy();
      if (fault.kind === "truncate") {
        s.setHeader("content-length", "100000");
        s.write('{"truncated":');
        await sleep(20);
        return void s.destroy();
      }
      if (fault.kind === "html") {
        s.setHeader("content-type", "text/html");
        return void s.end(page("ja", "MARK-ERROR-BODY"));
      }
      if (fault.kind === "redirect") return redirect(s, fault.to);
      if (fault.kind === "delay") await sleep(fault.ms);
      if (fault.kind === "transform") transform = fault.body;
      if (fault.kind === "list") list = fault;
      if (fault.kind === "new_session") forceNewSession = true;
    }

    if (path === "/sso") {
      if (!this.#tickets.delete(url.searchParams.get("ticket") ?? "")) return redirect(s, "/portal/login");
      const cookies = this.login();
      s.setHeader("set-cookie", [
        ...[...cookies].map(([k, v]) => `${k}=${v}; Path=/; HttpOnly`),
        "pasystem_timezone_ok=true; Path=/",
      ]);
      return redirect(s, "/portal");
    }
    if (path === "/sakai-login-tool/container") return redirect(s, `${this.idpOrigin}/auth/session`);

    const session = this.#session(q);
    const loggedIn = session?.loggedIn === true && !forceNewSession;
    if (!session || forceNewSession) {
      s.setHeader("set-cookie", `SAKAI2SESSIONID=${randomUUID()}.mock; Path=/; HttpOnly`);
    }
    const json = (value: unknown) => {
      s.setHeader("content-type", "application/json;charset=UTF-8");
      s.end(transform(JSON.stringify(value)));
    };
    const html = (body: string) => {
      s.setHeader("content-type", "text/html;charset=UTF-8");
      s.end(transform(body));
    };
    const { user } = this.world;

    if (path === "/portal" || path === "/portal/") return html(page("ja", "<h1>SIRIUS-LMS</h1>"));
    if (path === "/direct/session/current.json") {
      return json({
        id: "MARK-SESSION-ID",
        active: true,
        maxInactiveInterval: 7200,
        ...(loggedIn ? { userId: user.userId, userEid: user.studentId } : {}),
      });
    }
    if (path === "/direct/user/current.json") {
      return json(
        loggedIn
          ? {
              id: user.userId,
              eid: user.studentId,
              displayId: user.loginId,
              displayName: user.displayName,
              lastName: user.displayName,
              sortName: user.displayName,
              email: user.email,
            }
          : { id: "", eid: null },
      );
    }
    const courses = loggedIn ? this.world.courses : [];
    if (path === "/direct/site.json") {
      return json({
        site_collection: courses.map((c) => ({
          id: c.id,
          title: c.title,
          type: c.type,
          published: true,
          unknown: "MARK-UNKNOWN",
        })),
      });
    }
    if (path === "/direct/membership.json") {
      return json({
        membership_collection: courses
          .filter((c) => c.role)
          .map((c) => ({
            id: uuid(c.id),
            locationReference: `/site/${c.id}`,
            memberRole: c.role,
            userDisplayName: "MARK-MEMBER",
          })),
      });
    }
    if (path === "/direct/assignment/my.json") {
      return json({
        assignment_collection: courses.flatMap((c) => c.assignments.map((a) => apiAssignment(c, a, this.lmsOrigin))),
      });
    }
    if (path === "/direct/announcement/user.json") {
      const all = courses
        .flatMap((c) => c.announcements.map((a) => ({ c, a })))
        .sort((x, y) => y.a.createdOn - x.a.createdOn);
      return json({
        announcement_collection: all.slice(0, Number(url.searchParams.get("n") ?? 3)).map(({ c, a }) => ({
          id: `${c.id}:main:${a.id}`,
          announcementId: a.id,
          siteId: c.id,
          title: a.title,
          body: a.body,
          createdOn: a.createdOn,
          createdByDisplayName: a.author,
          attachments: a.attachments.map((f) => apiFile(f, this.lmsOrigin)),
        })),
      });
    }
    if (path === "/direct/calendar/my.json") {
      return json({
        calendar_collection: courses.flatMap((c) =>
          c.events.map((e) => ({
            eventId: e.id,
            title: e.title,
            siteId: c.id,
            siteName: c.title,
            type: e.type,
            creator: e.creator,
            description: "MARK-EVENT-DESCRIPTION",
            duration: e.durationMs ?? 0,
            firstTime: { time: e.at, display: "" },
          })),
        ),
      });
    }

    const [, siteId = "", rest = ""] =
      /^\/direct\/(?:site|content\/site|lessons\/site)\/([^/]+?)(\/pages)?\.json$/.exec(path) ?? [];
    if (siteId) {
      const found = courses.find((c) => c.id === siteId);
      if (!found) {
        s.statusCode = 403;
        return html(page("ja", "403"));
      }
      if (rest) return json(sitePages(found));
      if (path.startsWith("/direct/content/")) return json({ content_collection: apiResources(found, this.lmsOrigin) });
      if (found.lessons === "error") {
        s.statusCode = 500;
        return html(page("ja", "MARK-ERROR-BODY"));
      }
      return json({
        lessons_collection: found.lessons.map((l) => ({
          id: l.id,
          lessonTitle: l.name,
          hidden: l.hidden === true,
          siteId,
        })),
      });
    }
    const lessonId = Number(/^\/direct\/lessons\/lesson\/(\d+)\.json$/.exec(path)?.[1]);
    if (lessonId) {
      const lesson = courses.flatMap((c) => (c.lessons === "error" ? [] : c.lessons)).find((l) => l.id === lessonId);
      if (!lesson) {
        s.statusCode = 404;
        return html(page("ja", "404"));
      }
      return json(apiLesson(lesson, this.lmsOrigin));
    }
    const [, listSite, placement] = /^\/portal\/site\/([^/]+)\/tool\/([^/]+)$/.exec(path) ?? [];
    if (listSite && placement) {
      if (!loggedIn) return redirect(s, "/sakai-login-tool/container");
      const found = courses.find((c) => c.id === listSite);
      if (!found || placement !== uuid(`placement:${found.id}`)) {
        s.statusCode = 404;
        return html(page("ja", "404"));
      }
      const state = session.lists.get(placement) ?? { first: 0, size: 5 };
      session.lists.set(placement, state);
      const items = found.assignments.filter((a) => a.onScreen);
      const action = url.searchParams.get("sakai_action");
      if (action) {
        if (action === "doChange_pagesize")
          Object.assign(state, { first: 0, size: Number(url.searchParams.get("selectPageSize")) });
        else if (action === "doList_next") state.first += state.size;
        else throw new Error("模擬サーバーが知らない操作");
        return redirect(s, `${this.lmsOrigin}${path}?panel=Main`);
      }
      return html(assignmentListPage(this.world, { siteId: listSite, placement, items, ...state }, list));
    }
    if (path.startsWith("/access/content/")) {
      if (!loggedIn) return redirect(s, "/sakai-login-tool/container");
      const wanted = decodeURIComponent(path.slice("/access/content/".length));
      const found = allFiles(this.world).find((f) => f.path === wanted);
      if (!found) {
        s.statusCode = 404;
        return html(page("ja", "404"));
      }
      if (found.consent) return redirect(s, `/access/require?ref=x&url=${encodeURIComponent(path)}`);
      return sendFile(q, s, found);
    }
    s.statusCode = 404;
    html(page("ja", "404"));
  }

  async #idp(q: IncomingMessage, s: ServerResponse, url: URL): Promise<void> {
    const { user } = this.world;
    const show = (body: string, status = 200) => {
      s.statusCode = status;
      s.setHeader("content-type", "text/html;charset=UTF-8");
      s.end(body);
    };
    if (url.pathname === "/auth/session" && q.method === "GET") {
      return show((this.loginPage ?? idpLoginPage)(this.loginAssets));
    }
    if (url.pathname === "/auth/session/first_factor") {
      const fault = this.#takeFault(url.pathname);
      if (fault?.kind === "delay") await sleep(fault.ms);
      return show(JSON.stringify({ fido2: this.passkey }), fault?.kind === "status" ? fault.status : 200);
    }
    // 送信には、次に開く画面のURLを本文で返す。
    if (url.pathname === "/auth/session" && q.method === "POST") {
      const form = new URLSearchParams(await readBody(q));
      this.submissions.push("password");
      const fault = this.#takeFault("/auth/session");
      if (fault?.kind === "drop") return void s.destroy();
      if (fault?.kind === "delay") await sleep(fault.ms);
      if (form.get("identifier") !== user.loginId || form.get("password") !== user.password) return show("", 401);
      if (!this.secondFactor) return show(this.#ticketUrl());
      const pending = randomUUID();
      this.#passwordOk.add(pending);
      s.setHeader("set-cookie", `extic=${pending}; Path=/; HttpOnly`);
      return show("/auth/session/second_factor");
    }
    if (url.pathname === "/auth/session/second_factor" && q.method === "GET") {
      return show(idpSecondFactorPage(this.methodChooser));
    }
    if (url.pathname === "/auth/session/second_factor" && q.method === "POST") {
      const code = new URLSearchParams(await readBody(q)).get("totp") ?? "";
      this.submissions.push("totp");
      const pending = /extic=([^;]+)/.exec(q.headers.cookie ?? "")?.[1] ?? "";
      const now = Date.now() + this.dateOffsetMs;
      const valid = [0, -1].map((step) => referenceTotp(user.totpSecret, Math.floor(now / 30_000) + step));
      if (!this.#passwordOk.has(pending) || !valid.includes(code) || this.#usedCodes.has(code)) return show("", 401);
      this.#usedCodes.add(code);
      return show(this.#ticketUrl());
    }
    show("404", 404);
  }

  #ticketUrl(): string {
    const ticket = randomUUID();
    this.#tickets.add(ticket);
    return `${this.lmsOrigin}/sso?ticket=${ticket}`;
  }

  /** 使われていない認証コードを1つ返す。本人役の試験で使う。 */
  currentCode(): string {
    return referenceTotp(this.world.user.totpSecret, Math.floor((Date.now() + this.dateOffsetMs) / 30_000));
  }
}

function matches(pattern: string | RegExp, path: string): boolean {
  return typeof pattern === "string"
    ? new RegExp(`^${pattern.replace(BRACKET, "\\$&")}$`).test(path)
    : pattern.test(path);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function redirect(s: ServerResponse, to: string): void {
  s.statusCode = 302;
  s.setHeader("location", to);
  s.end();
}

async function readBody(q: IncomingMessage): Promise<string> {
  let body = "";
  for await (const part of q) body += part;
  return body;
}

/** 本体とは別に書いた、確かめるためのRFC 6238の計算。 */
export function referenceTotp(secret: string, counter: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(message).digest();
  const offset = (digest.at(-1) ?? 0) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export function allFiles(world: World): MockFile[] {
  const fromLesson = (item: MockLessonItem): MockFile[] => [
    ...(item.file ? [item.file] : []),
    ...(item.children ?? []).flatMap(fromLesson),
  ];
  return world.courses.flatMap((c) => [
    ...c.assignments.flatMap((a) => a.attachments),
    ...c.announcements.flatMap((a) => a.attachments),
    ...c.resources.flatMap((r) => (r.file ? [r.file] : [])),
    ...(c.lessons === "error" ? [] : c.lessons.flatMap(fromLesson)),
  ]);
}

const accessUrl = (f: MockFile, origin: string) =>
  `${origin}/access/content/${f.path.split("/").map(encodeURIComponent).join("/")}`;

function apiFile(f: MockFile, origin: string) {
  return {
    id: f.path,
    name: f.name,
    ref: `/content/${f.path}`,
    size: String(f.bytes.length),
    type: f.type,
    url: accessUrl(f, origin),
  };
}

const stamp = (epochMs: number) => ({ epochSecond: Math.floor(epochMs / 1000), nano: 0 });

function apiAssignment(c: MockCourse, a: MockAssignment, origin: string) {
  return {
    id: a.id,
    context: c.id,
    title: a.title,
    instructions: a.instructions,
    openTime: stamp(a.openAt),
    dueTime: stamp(a.dueAt),
    closeTime: stamp(a.closeAt),
    submissionType: a.submissionType,
    allowResubmission: a.allowResubmission,
    attachments: a.attachments.map((f) => apiFile(f, origin)),
    author: "MARK-AUTHOR",
    unknown: "MARK-UNKNOWN",
  };
}

function sitePages(c: MockCourse) {
  const tool = (toolId: string, placementId: string) => ({
    toolId,
    placementId,
    title: toolId,
    url: `/portal/site/${c.id}/page/${uuid(`page:${c.id}:${toolId}`)}`,
  });
  return [
    ...(c.noAssignmentTool ? [] : [{ id: "1", tools: [tool("sakai.assignment.grades", uuid(`placement:${c.id}`))] }]),
    { id: "2", tools: [tool("sakai.announcements", uuid(`announcements:${c.id}`))] },
    { id: "3", tools: [tool("sakai.lessonbuildertool", uuid(`lessons:${c.id}`))] },
    { id: "4", tools: [tool("sakai.resources", uuid(`resources:${c.id}`))] },
    { id: "5", tools: [tool("sakai.gradebookng", uuid(`grades:${c.id}`))] },
    { id: "6", tools: [tool("sakai.messages", uuid(`messages:${c.id}`))] },
    { id: "7", tools: [tool("sakai.samigo", uuid(`samigo:${c.id}`))] },
    { id: "8", tools: [tool("sakai.schedule", uuid(`schedule:${c.id}`))] },
  ];
}

/** 実物と同じく、フォルダーもファイルも入れ子にせず、1つの平らな一覧で返す。 */
function apiResources(c: MockCourse, origin: string) {
  const root = `/content/group/${c.id}/`;
  const common = {
    visible: true,
    hidden: false,
    description: "",
    copyrightAlert: null,
    author: "MARK-AUTHOR",
    authorId: "MARK-AUTHOR",
  };
  const folderUrl = (folder: string) => `${origin}/access${root}${folder ? `${encodeURIComponent(folder)}/` : ""}`;
  return [
    {
      ...common,
      title: c.title,
      type: "collection",
      url: folderUrl(""),
      container: "/content/group/",
      size: 0,
      numChildren: 1,
    },
    ...c.resources.map((r) => {
      const place = {
        container: r.inFolder ? `${root}${r.inFolder}/` : root,
        hidden: r.hidden === true,
        visible: r.hidden !== true,
      };
      if (r.folder)
        return {
          ...common,
          ...place,
          title: r.folder,
          type: "collection",
          url: folderUrl(r.folder),
          size: 0,
          numChildren: 1,
        };
      if (r.link)
        return {
          ...common,
          ...place,
          title: r.link.name,
          type: "text/url",
          webLinkUrl: r.link.url,
          url: `${folderUrl("")}x.URL`,
          size: 0,
        };
      if (!r.file) throw new Error("教材の指定が空です");
      return {
        ...common,
        ...place,
        title: r.file.name,
        type: r.file.type,
        url: accessUrl(r.file, origin),
        size: r.file.bytes.length,
        modifiedDate: "20990101000000000",
        copyrightAlert: r.file.consent ? "true" : null,
      };
    }),
  ];
}

/** 「授業」に埋め込んだ項目の種類。 */
const EMBEDDED = 7;

function apiLesson(item: MockLessonItem, origin: string): Record<string, unknown> {
  const { file } = item;
  // 埋め込んだ項目では、ファイルの種類が本文の場所に入る。
  const media = file && (item.type === EMBEDDED ? { html: file.type } : { contentType: file.type });
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    html: item.html ?? "",
    description: "",
    hidden: item.hidden === true,
    ...(file ? { url: accessUrl(file, origin), sakaiId: `/${file.path}`, ...media } : {}),
    contentsList: (item.children ?? []).map((child) => apiLesson(child, origin)),
  };
}

function sendFile(q: IncomingMessage, s: ServerResponse, f: MockFile): void {
  s.setHeader("content-type", f.type);
  s.setHeader("content-disposition", `inline; filename="download"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  s.setHeader("last-modified", new Date(f.modified ?? 0).toUTCString());
  const range = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? "");
  if (!range || f.noRange) {
    s.setHeader("content-length", f.bytes.length);
    s.end(f.bytes);
    return;
  }
  const from = Number(range[1]);
  const to = Math.min(range[2] ? Number(range[2]) : f.bytes.length - 1, f.bytes.length - 1);
  if (from >= f.bytes.length) {
    s.statusCode = 416;
    s.setHeader("content-range", `bytes */${f.bytes.length}`);
    s.end();
    return;
  }
  s.statusCode = 206;
  s.setHeader("accept-ranges", "bytes");
  s.setHeader("content-range", `bytes ${from}-${to}/${f.bytes.length}`);
  s.setHeader("content-length", to - from + 1);
  s.end(f.bytes.subarray(from, to + 1));
}
