import { vi } from "vitest";

let skipped = 0;

/** 控えの期限などを計る時計（`performance.now()`）を、待たずに進める。 */
export function passTime(ms: number): void {
  if (!vi.isMockFunction(performance.now)) {
    const real = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => real() + skipped);
  }
  skipped += ms;
}
