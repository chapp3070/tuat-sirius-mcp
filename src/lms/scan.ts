import { AppError } from "../errors.ts";
import type { LmsContext, Missing } from "./context.ts";
import { Memory, older, parseCursor, type Stamp } from "./memory.ts";

export interface Batch<R> {
  /** 並びの確定した行。返した後で、間に入る行が見つかることはない。 */
  rows: R[];
  missing: Missing[];
  warnings?: string[];
  /** 読んだ時点。使い回した控えがあれば、その時点。 */
  stamp: Stamp;
  done: boolean;
}

/**
 * 一覧を少しずつ読む。続きは別の呼び出しで読むことがあるので、要求の送り先は毎回 `ctx` から取る。
 * 時間切れの例外を投げたときは、次の呼び出しで同じところからやり直せるようにする。
 */
export interface Source<R> {
  next(ctx: LmsContext): Promise<Batch<R>>;
}

/** 初めから読む用意。`source` のほかには、読む前から分かっていることを入れる。 */
export interface Opened<R> {
  source: Source<R>;
  /** 読むものを決めるのに使った控えの時点。 */
  stamp?: Stamp;
  missing?: Missing[];
  warnings?: string[];
}

export interface Page<R> {
  rows: R[];
  nextCursor: string | null;
  missing: Missing[];
  warnings: string[];
  fetchedAt: Date;
}

interface Scan<R> {
  id: string;
  list: string;
  courseId: string | undefined;
  stamp: Stamp;
  rows: R[];
  missing: Missing[];
  warnings: string[];
  done: boolean;
  source: Source<R>;
}

const cursorKey = (id: string) => `scan:${id}`;

/**
 * 一覧の1ページを返す。`cursor` がなければ初めから、あれば続きから返す。
 * 初めから呼び直されても、読みかけの控えがあればそこから続ける。読み終えた控えは、欠けがなければ使い回す。
 */
export async function readList<R>(
  ctx: LmsContext,
  request: {
    /** 一覧の種類。ほかの一覧の続きの値を見分ける。 */
    list: string;
    /** 1科目に絞った一覧なら、その科目。`cursor` と一緒に別の科目を頼まれたら、続きを返さない。 */
    courseId?: string | undefined;
    /** 同じ種類と科目の一覧の中で、絞り方を見分ける値。 */
    key: string;
    cursor: string | undefined;
    open: () => Promise<Opened<R>>;
  },
): Promise<Page<R>> {
  const { memory, session, lms } = ctx;
  const { list, courseId, key, cursor, open } = request;
  if (cursor !== undefined) {
    const { id, offset } = parseCursor(cursor);
    const scan = memory.get<Scan<R>>(cursorKey(id), session.epoch);
    if (!scan || scan.list !== list || offset > scan.rows.length || isOld(scan)) throw new AppError("cursor_expired");
    // ほかの引数を省いて呼ばれることはあるので、科目が指定され、違っているときだけ断る。
    if (courseId !== undefined && courseId !== scan.courseId) throw new AppError("cursor_expired");
    return readPage(ctx, scan, offset);
  }
  const listKey = `list:${list}:${courseId ?? ""}:${key}`;
  const known = memory.get<Scan<R>>(listKey, session.epoch);
  // 読み終えた控えに欠けがあれば、読み直して埋める。
  if (known && !isOld(known) && !(known.done && known.missing.length > 0)) return readPage(ctx, known, 0);
  const now = memory.stamp(lms.now());
  const { source, stamp = now, missing = [], warnings = [] } = await open();
  const id = Memory.newId();
  const scan: Scan<R> = {
    id,
    list,
    courseId,
    stamp: older(stamp, now),
    rows: [],
    missing,
    warnings,
    done: false,
    source,
  };
  for (const name of [cursorKey(id), listKey]) memory.set(name, session.epoch, scan, now.expiresAt);
  return readPage(ctx, scan, 0);
}

/** 使い回した控えも含めて、一番古いものの期限が切れているか。 */
function isOld(scan: Scan<unknown>): boolean {
  return performance.now() >= scan.stamp.expiresAt;
}

async function readPage<R>(ctx: LmsContext, scan: Scan<R>, offset: number): Promise<Page<R>> {
  const rows: R[] = [];
  let bytes = 0;
  let at = offset;
  const page = (nextCursor: string | null, extra: Missing[] = []): Page<R> => ({
    rows,
    nextCursor,
    missing: unique([...scan.missing, ...extra]),
    warnings: scan.warnings,
    fetchedAt: scan.stamp.fetchedAt,
  });
  for (;;) {
    for (const row of scan.rows.slice(at)) {
      const size = Buffer.byteLength(JSON.stringify(row));
      if (rows.length > 0 && bytes + size > ctx.limits.pageBytes) return page(`${scan.id}.${at}`);
      rows.push(row);
      bytes += size;
      at += 1;
    }
    if (scan.done) return page(null);
    try {
      const batch = await scan.source.next(ctx);
      scan.rows.push(...batch.rows);
      scan.missing.push(...batch.missing);
      scan.warnings.push(...(batch.warnings ?? []));
      scan.stamp = older(scan.stamp, batch.stamp);
      scan.done = batch.done;
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "timeout") throw error;
      return page(`${scan.id}.${at}`, [{ courseId: null, reason: "timeout" }]);
    }
  }
}

function unique(missing: Missing[]): Missing[] {
  const same = (a: Missing, b: Missing) => a.courseId === b.courseId && a.reason === b.reason;
  return missing.filter((item, i) => missing.findIndex((other) => same(item, other)) === i);
}

/** すでに全部読めている一覧。 */
export function fixedSource<R>(rows: R[], stamp: Stamp): Source<R> {
  return { next: async () => ({ rows, missing: [], stamp, done: true }) };
}

/** 1か所だけの失敗なら、そこを飛ばして続ける。全体に関わる失敗は、そのまま投げる。 */
export function missingReason(error: unknown): Missing["reason"] {
  const code = error instanceof AppError ? error.code : null;
  if (code === "unexpected_format") return "unexpected_format";
  if (code === "lms_error") return "server_error";
  if (code === "forbidden" || code === "not_found") return "forbidden";
  throw error;
}
