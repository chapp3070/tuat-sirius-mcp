import type { ActiveSession } from "../auth/session.ts";
import type { Config } from "../config/config.ts";
import type { Limits } from "../constants.ts";
import type { Call } from "../net/call.ts";
import type { Endpoints } from "../net/endpoints.ts";
import type { Lms } from "../net/gateway.ts";
import type { Services } from "../services.ts";
import type { Memory } from "./memory.ts";

/** ログインを確かめた後にだけ手に入る、LMSを読むための一式。 */
export interface LmsContext {
  /** 本人のブラウザーで開くURLを作るときの、LMSの場所。 */
  readonly origin: string;
  readonly lms: Lms;
  readonly endpoints: Endpoints;
  readonly session: ActiveSession;
  readonly memory: Memory;
  readonly limits: Limits;
}

/** 読めなかった部分とその理由。 */
export interface Missing {
  courseId: string | null;
  reason: "timeout" | "count_mismatch" | "unexpected_format" | "server_error" | "forbidden" | "unmatched" | "limit";
}

/** 大学へ接続する順番を取り、ログインを確かめてから `use` を呼ぶ。 */
export function withSession<T>(
  services: Services,
  call: Call,
  config: Config,
  use: (ctx: LmsContext) => Promise<T>,
): Promise<T> {
  const { gateway, sessions, lmsOrigin: origin, endpoints, memory, limits } = services;
  return gateway.withTurn(call, async (lms) => {
    const session = await sessions.require(lms, config);
    return use({ origin, lms, endpoints, session, memory, limits });
  });
}
