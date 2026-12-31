import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { Call } from "../../src/net/call.ts";
import { FAST } from "../support/limits.ts";

const LONG = 5_000;

describe("呼び出し1回分の時間と要求の数", () => {
  it("取り分けた1件は、戻すまで使えない", () => {
    const call = new Call({ ...FAST, maxRequests: 2 });
    const putBack = call.setAside(1_000);
    expect(call.remainingMs()).toBeLessThanOrEqual(FAST.callMs - 1_000);
    call.countRequest();
    expect(() => call.countRequest()).toThrow("timeout");
    putBack();
    expect(call.remainingMs()).toBeGreaterThan(FAST.callMs - 1_000);
    call.countRequest();
    expect(() => call.countRequest()).toThrow("timeout");
  });

  it("途中で止められない処理を、残り時間の中でだけ待つ", async () => {
    const call = new Call(FAST, undefined, 60);
    expect(await call.within(Promise.resolve("早い"))).toBe("早い");
    await expect(call.within(Promise.reject(new Error("元の例外")))).rejects.toThrow("元の例外");
    const late: string[] = [];
    const slow = sleep(150, "遅い");
    await expect(call.within(slow, (value) => late.push(value))).rejects.toThrow("timeout");
    expect(late).toEqual([]);
    await slow;
    expect(late).toEqual(["遅い"]);
    // 時間が切れた後の失敗が、処理されない例外として残らない。
    await expect(call.within(sleep(20).then(() => Promise.reject(new Error("後の失敗"))))).rejects.toThrow("timeout");
    await sleep(40);
  });

  it("取り消されたら、すぐに待つのをやめる", async () => {
    const abort = new AbortController();
    const call = new Call(FAST, abort.signal, LONG);
    const late: string[] = [];
    const started = performance.now();
    const waiting = call.within(sleep(100, "遅い"), (value) => late.push(value));
    setTimeout(() => abort.abort(), 20);
    await expect(waiting).rejects.toThrow("cancelled");
    expect(performance.now() - started).toBeLessThan(95);
    await expect(call.within(sleep(1))).rejects.toThrow("cancelled");
    await sleep(120);
    expect(late).toEqual(["遅い"]);
  });
});
