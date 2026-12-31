import { afterEach, expect, it } from "vitest";
import { LIMITS } from "../../src/constants.ts";
import { assignment, course, world } from "../mock/world.ts";
import { thisTerm } from "../support/everything.ts";
import { type ProcessWorld, startWorld } from "../support/process.ts";

let app: ProcessWorld;
afterEach(() => app?.close());

/** タイマーは、指定より1ミリ秒ほど早く戻ることがある。 */
const TOLERANCE_MS = 2;

it("2つのプロセスを同時に動かし、片方を要求の途中で強制終了しても、重ならず、1秒以上の間が空く（LOAD-01、AC10）", async () => {
  const courses = ["A", "B"].map((name) => course(thisTerm(name), name, { assignments: [assignment(`課題${name}`)] }));
  app = await startWorld(world(courses), { limits: { intervalMs: LIMITS.intervalMs, callMs: LIMITS.callMs } });
  const [first, second] = [app.start(), app.start()];
  await Promise.all([first.initialize(), second.initialize()]);
  app.mock.fail("/direct/membership.json", { kind: "delay", ms: 1_500 }, { times: 1 });
  first.call(1, "lms_list_assignments");
  await expect.poll(() => app.mock.requests().length, { interval: 5, timeout: 5_000 }).toBe(1);
  second.call(1, "lms_list_assignments");
  await expect.poll(() => app.mock.requests("/direct/membership.json").length, { interval: 5, timeout: 8_000 }).toBe(1);
  const killedAt = performance.now();
  first.kill();

  const { result } = await second.reply(1, 30_000);
  expect(result.structuredContent).toMatchObject({ status: "ok", data: { items: [{}, {}] } });
  const log = app.mock.requests();
  expect(log.length).toBeGreaterThan(10);
  // 切れた知らせは遅れて届くことがあるので、終了を命じた時刻を、途中だった要求の終わりとみなす。
  const cut = log.find(({ path }) => path === "/direct/membership.json");
  if (cut) cut.end = killedAt;
  for (const [i, entry] of log.entries()) {
    const before = log[i - 1];
    if (before) expect(entry.start - before.end).toBeGreaterThanOrEqual(LIMITS.intervalMs - TOLERANCE_MS);
  }
}, 40_000);
