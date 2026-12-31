import type { Limits } from "../constants.ts";
import { AppError, type ErrorCode } from "../errors.ts";

/** MCPツールやコマンドの呼び出し1回分の、時間と要求の数の残り。 */
export class Call {
  readonly limits: Limits;
  readonly signal: AbortSignal;
  #deadline: number;
  #requestsLeft: number;

  constructor(limits: Limits, signal: AbortSignal = new AbortController().signal, totalMs = limits.callMs) {
    this.limits = limits;
    this.signal = signal;
    this.#deadline = performance.now() + totalMs;
    this.#requestsLeft = limits.maxRequests;
  }

  remainingMs(): number {
    return Math.max(0, this.#deadline - performance.now());
  }

  /** 要求を送る直前に呼ぶ。残りがなければ送らせない。 */
  countRequest(): void {
    if (this.signal.aborted) throw new AppError("cancelled");
    if (this.#requestsLeft <= 0 || this.remainingMs() <= 0) throw new AppError("timeout");
    this.#requestsLeft -= 1;
  }

  /** 最後の確かめに使う、要求1件と時間を取り分ける。戻り値を呼ぶと、使えるようになる。 */
  setAside(ms: number): () => void {
    const add = (sign: 1 | -1) => {
      this.#deadline += sign * ms;
      this.#requestsLeft += sign;
    };
    add(-1);
    return () => add(1);
  }

  /**
   * 途中で止められない処理を、残り時間の中で待つ。時間切れか取り消しなら、待つのをやめて例外を投げる。
   * その後で届いた結果は、片付けるために `late` へ渡す。
   */
  within<T>(work: Promise<T>, late: (value: T) => void = () => undefined): Promise<T> {
    return new Promise((resolve, reject) => {
      let waiting = true;
      const finish = (settle: () => void) => {
        if (!waiting) return;
        waiting = false;
        clearTimeout(timer);
        this.signal.removeEventListener("abort", cancel);
        settle();
      };
      const stop = (code: ErrorCode) => finish(() => reject(new AppError(code)));
      const cancel = () => stop("cancelled");
      const timer = setTimeout(() => stop("timeout"), this.remainingMs());
      this.signal.addEventListener("abort", cancel, { once: true });
      if (this.signal.aborted) cancel();
      work.then(
        (value) => (waiting ? finish(() => resolve(value)) : late(value)),
        (error) => finish(() => reject(error)),
      );
    });
  }

  /** 時間内に終わらない待ちは始めない。 */
  async sleep(ms: number): Promise<void> {
    if (this.signal.aborted) throw new AppError("cancelled");
    if (ms <= 0) return;
    if (ms >= this.remainingMs()) throw new AppError("timeout");
    await pause(ms, this.signal);
    if (this.signal.aborted) throw new AppError("cancelled");
  }
}

/** signal が中断されたら、例外を投げずにすぐ戻る。 */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
