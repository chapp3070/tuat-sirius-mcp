import { createServer, type Server } from "node:net";
import { pause } from "./call.ts";

export interface Lease {
  /** 順番を取った時刻（performance.now()）。 */
  readonly acquiredAt: number;
  release(): Promise<void>;
}

const POLL_MS = 50;

/**
 * 名前付きパイプを開けた1つだけが順番を持つ。持ち主が強制終了されると、OSがパイプを閉じるので残骸が残らない。
 * 同じプロセスの中の2つ目も開けないため、プロセス内の列は別に作らなくてよい。
 */
export async function acquireLease(pipeName: string, waitMs: number, signal: AbortSignal): Promise<Lease | null> {
  const deadline = performance.now() + waitMs;
  for (;;) {
    if (signal.aborted) return null;
    const server = await tryListen(pipeName);
    if (server) {
      return {
        acquiredAt: performance.now(),
        release: () => new Promise((resolve) => server.close(() => resolve())),
      };
    }
    if (performance.now() + POLL_MS > deadline) return null;
    await pause(POLL_MS, signal);
  }
}

function tryListen(pipeName: string): Promise<Server | null> {
  return new Promise((resolve, reject) => {
    // つながれても何も話さない。
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(null);
      else reject(error);
    });
    server.listen(pipeName, () => resolve(server));
  });
}
