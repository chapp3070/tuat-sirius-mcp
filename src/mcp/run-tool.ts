import type { Config } from "../config/config.ts";
import { loadConfig } from "../config/config.ts";
import { AppError, type ErrorCode, toAppError } from "../errors.ts";
import { type LmsContext, withSession } from "../lms/context.ts";
import { log } from "../log.ts";
import { Call } from "../net/call.ts";
import { type Rule, select, withheld } from "../privacy/policy.ts";
import { createRedactor, type Identity } from "../privacy/redact.ts";
import type { Services } from "../services.ts";
import { HIDDEN_TEXT_WARNING } from "../text.ts";
import { formatJst } from "../time.ts";
import { type Envelope, errorEnvelope, NOTICE } from "./envelope.ts";
import { pageOf, splitText } from "./text-pages.ts";
import type { Tool, ToolOutput } from "./tool.ts";

const SKEW_WARNING_MS = 60_000;
/** 読むのに時間を使い切っても、最後にログインを確かめ直せるように残しておく割合。 */
const RESERVE_FOR_RECHECK = 0.1;
/** ログインが切れたときにも起こり得る失敗。 */
const MAY_BE_LOGGED_OUT: readonly ErrorCode[] = [
  "unexpected_format",
  "forbidden",
  "not_found",
  "no_screen",
  "lms_error",
];

/**
 * すべてのMCPツールの、ただ1つの出口。
 * 設定と同意を確かめ、ツールを動かし、許可された項目だけを選び、氏名などを伏せてから返す。
 */
export async function runTool(services: Services, tool: Tool, input: unknown, signal: AbortSignal): Promise<Envelope> {
  const started = performance.now();
  try {
    const envelope = await execute(services, tool, input, signal);
    log(tool.name, envelope.status, performance.now() - started);
    return envelope;
  } catch (error) {
    const appError = toAppError(error);
    log(tool.name, appError.code, performance.now() - started);
    return errorEnvelope(appError);
  }
}

async function execute(services: Services, tool: Tool, input: unknown, signal: AbortSignal): Promise<Envelope> {
  const call = new Call(services.limits, signal);
  const config = await loadConfig(services.dataDir);
  const seen: Seen = { identity: null, skewMs: 0 };
  const values = input as Record<string, unknown>;
  const page = tool.longText ? pageOf(values.cursor) : 1;
  const output = await tool.run(
    { services, call, config, lms: (read) => readLms(services, call, config, seen, read) },
    values,
  );

  const rules = Object.fromEntries(Object.entries(tool.fields).map(([name, { rule }]) => [name, rule]));
  const chosen = select(output.rows, rules as Record<string, Rule>, config);
  const redactor = createRedactor(seen.identity, config);
  const rows = redactor.redact(chosen.rows);
  const sourceUrl = redactor.redact(output.sourceUrl ?? null);
  const warnings = new Set(output.warnings);
  if (redactor.hiddenTextRemoved) warnings.add(HIDDEN_TEXT_WARNING);
  let nextCursor = output.nextCursor ?? null;
  const [only] = rows;
  if (tool.longText && typeof only?.[tool.longText] === "string") {
    const parts = splitText(String(only[tool.longText]), services.limits.pageBytes);
    if (page > parts.length) throw new AppError("cursor_expired");
    only[tool.longText] = parts[page - 1];
    nextCursor = page < parts.length ? `p${page + 1}` : null;
  }
  const missing = output.missing ?? [];
  const partial = nextCursor !== null || missing.length > 0;
  return {
    status: output.inProgress ? "in_progress" : partial ? "partial" : "ok",
    fetchedAt: output.fetchedAt ? formatJst(output.fetchedAt) : null,
    sourceUrl,
    // 本ツールの状態だけを返す応答には、外部の文章が入っていない。
    notice: output.fetchedAt ? NOTICE : "",
    data: tool.list ? { items: rows } : (only ?? null),
    nextCursor,
    warnings: [...warnings, ...skewWarning(seen.skewMs)],
    missing,
    withheld: [...chosen.withheld, ...[...redactor.hidden].map(withheld)],
    error: null,
  };
}

interface Seen {
  identity: Identity | null;
  skewMs: number;
}

/** ログインを確かめてから読む。0件や想定外の応答は、ログインが切れていないかを確かめ直してから返す（AUTH-05）。 */
function readLms<R>(
  services: Services,
  call: Call,
  config: Config,
  seen: Seen,
  read: (ctx: LmsContext) => Promise<ToolOutput<R>>,
): Promise<ToolOutput<R>> {
  return withSession(services, call, config, async (ctx) => {
    const { lms, session } = ctx;
    seen.identity = session.identity;
    seen.skewMs = lms.clockSkewMs();
    const putBack = call.setAside(services.limits.callMs * RESERVE_FOR_RECHECK);
    const result = await read(ctx)
      .then(
        (output) => ({ output }),
        (error: unknown) => ({ error }),
      )
      .finally(putBack);
    // 続きがあるときは、まだ0件とは言っていない。続きを読むときに、ログインから確かめる。
    const doubtful =
      "error" in result
        ? result.error instanceof AppError && MAY_BE_LOGGED_OUT.includes(result.error.code)
        : result.output.rows.length === 0 && !result.output.nextCursor;
    if (doubtful || lms.sessionReplaced()) await services.sessions.recheck(lms);
    if ("error" in result) throw result.error;
    return result.output;
  });
}

function skewWarning(skewMs: number): string[] {
  if (Math.abs(skewMs) <= SKEW_WARNING_MS) return [];
  const minutes = Math.round(Math.abs(skewMs) / 60_000);
  const direction = skewMs > 0 ? "進んで" : "遅れて";
  return [`PCの時計が、LMSの時計より約${minutes}分${direction}います。締切はLMSの時計で判定しました。`];
}
