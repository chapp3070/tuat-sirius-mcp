import { LIMITS, type Limits } from "../../src/constants.ts";

/** 試験用に短くした値。本番の値が要件どおりかは unit の試験で確かめる。 */
export const FAST: Limits = {
  ...LIMITS,
  intervalMs: 5,
  callMs: 3_000,
  loginWaitMs: 400,
  loginWindowMs: 8_000,
  loginStepMs: 3_000,
};

let count = 0;
/** 試験ごとに別のパイプを使い、並べて動かしても待ち合わせが起きないようにする。 */
export function pipeName(): string {
  count += 1;
  return `\\\\.\\pipe\\tuat-sirius-mcp-test-${process.pid}-${count}-${Math.random().toString(36).slice(2)}`;
}
