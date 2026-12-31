import { type Config, type ConfigChange, loadConfig, updateConfig } from "../config/config.ts";
import { withSession } from "../lms/context.ts";
import { type Course, inTerm, loadCourses } from "../lms/courses.ts";
import { COURSE_KINDS, type CourseKind, INFO_KIND_NAMES, INFO_KINDS, type InfoKind } from "../privacy/policy.ts";
import type { Services } from "../services.ts";
import { oneLine } from "../text.ts";
import type { Command } from "./run-cli.ts";
import { longCall, signIn } from "./session.ts";
import { confirmSensitive } from "./setup.ts";
import { askNumbers, confirm, type Terminal } from "./terminal.ts";

const COURSE_KIND_NAMES = Object.keys(COURSE_KINDS) as CourseKind[];

/** 許可の前に示す、伏せ字の限界（PRIV-05）と著作権（PRIV-07）。 */
const BEFORE_BODY = `
本文にある自分の氏名、学籍番号、TUAT-ID、メールアドレスは、伏せてからAIに渡します。ただし、すべては見つけられません。
- 姓だけ、読みがな、ローマ字で書かれた自分の氏名は、伏せられません。
- 教員やほかの学生の氏名は、伏せられません。
- 保存した添付ファイルや教材の中身は、伏せずにAIが読みます。`;
const BEFORE_MATERIALS = `
教材には、教員や出版社などの著作権があります。外部のAIに入力してよいかを、教材の注意書きを読むか、担当教員に尋ねて確かめてください。`;

export const allow: Command = {
  summary: "AIに渡す情報を増やす（科目ごとの本文と教材、情報の種類）",
  interactive: true,
  async run(services, terminal) {
    const config = await loadConfig(services.dataDir);
    terminal.print(`許可するもの
  1. 課題とお知らせの本文、教材（科目ごとに選びます）
  2. 科目名や教員名などの種類（全科目に共通です）`);
    const [choice] = await askNumbers(terminal, "番号：", 2);
    const change =
      choice === 1
        ? await allowCourses(services, config, terminal)
        : choice === 2
          ? await allowKinds(config, terminal)
          : null;
    return finish(services, terminal, change);
  },
};

export const deny: Command = {
  summary: "AIに渡す情報を減らす（--all を付けると、すべて渡さない設定にする）",
  // 渡す範囲を狭めるだけなので、--all は対話できない端末でも受け付ける。
  interactive: (args) => !args.includes("--all"),
  async run(services, terminal, args) {
    const config = await loadConfig(services.dataDir);
    if (args.includes("--all")) {
      const kinds = Object.fromEntries(INFO_KIND_NAMES.map((kind) => [kind, false])) as Record<InfoKind, boolean>;
      return finish(services, terminal, (latest) => ({ ...latest, kinds, courses: {} }));
    }
    return finish(services, terminal, await denySome(config, terminal));
  },
};

async function finish(services: Services, terminal: Terminal, change: ConfigChange | null): Promise<number> {
  if (!change) {
    terminal.print("何も変えていません。");
    return 0;
  }
  await updateConfig(services.dataDir, change);
  terminal.print("保存しました。次にAIが読むときから、新しい設定を使います。");
  return 0;
}

async function allowCourses(services: Services, config: Config, terminal: Terminal): Promise<ConfigChange | null> {
  if (!(await signIn(services, config, terminal))) return null;
  const { courses, now } = await withSession(services, longCall(services), config, async (ctx) => ({
    courses: (await loadCourses(ctx)).value.courses,
    now: ctx.lms.now(),
  }));
  const isCurrent = (course: Course) => inTerm(course, "current", now);
  const sorted = [...courses.filter(isCurrent), ...courses.filter((course) => !isCurrent(course))];
  terminal.print("\n科目（今の学期が先に並びます）");
  for (const [i, course] of sorted.entries()) {
    const allowed = COURSE_KIND_NAMES.filter((kind) => config.courses[course.id]?.[kind]).map(shortLabel);
    const note = allowed.length > 0 ? `（許可済み：${allowed.join("、")}）` : "";
    terminal.print(`  ${i + 1}. ${oneLine(course.name)}${note}`);
  }
  const chosen = await askNumbers(
    terminal,
    "許可する科目の番号（複数なら「1,3-5」。やめるならEnter）：",
    sorted.length,
  );
  if (chosen.length === 0) return null;
  const targets = sorted.filter((_, i) => chosen.includes(i + 1));

  terminal.print("\n許可する情報");
  for (const [i, kind] of COURSE_KIND_NAMES.entries()) terminal.print(`  ${i + 1}. ${COURSE_KINDS[kind]}`);
  const numbers = await askNumbers(terminal, "番号（両方なら「1,2」。やめるならEnter）：", COURSE_KIND_NAMES.length);
  const kinds = COURSE_KIND_NAMES.filter((_, i) => numbers.includes(i + 1));
  if (kinds.length === 0) return null;

  terminal.print(BEFORE_BODY);
  // 科目名は大学の側で決まる。似た名前と取り違えないように、IDも見せて確かめる。
  terminal.print("\n許可する科目");
  for (const course of targets) terminal.print(`- ${oneLine(course.name)}（${course.id}）`);
  if (!(await confirm(terminal, "このことを分かったうえで許可しますか。"))) return null;
  if (kinds.includes("materials")) {
    terminal.print(BEFORE_MATERIALS);
    if (!(await confirm(terminal, "選んだ科目の教材を、AIに入力してよいことを確かめましたか。"))) return null;
  }

  return (latest) => {
    const courses = { ...latest.courses };
    for (const { id, name } of targets) {
      const before = latest.courses[id];
      courses[id] = {
        name: oneLine(name),
        body: before?.body === true || kinds.includes("body"),
        materials: before?.materials === true || kinds.includes("materials"),
      };
    }
    return { ...latest, courses };
  };
}

async function allowKinds(config: Config, terminal: Terminal): Promise<ConfigChange | null> {
  const off = INFO_KIND_NAMES.filter((kind) => !config.kinds[kind]);
  if (off.length === 0) {
    terminal.print("すべての種類を許可しています。");
    return null;
  }
  terminal.print("\nいまAIに渡していない種類");
  for (const [i, kind] of off.entries()) terminal.print(`  ${i + 1}. ${INFO_KINDS[kind].label}`);
  const numbers = await askNumbers(terminal, "許可する番号（やめるならEnter）：", off.length);
  const chosen: Partial<Record<InfoKind, boolean>> = {};
  for (const number of numbers) {
    const kind = off[number - 1];
    if (kind && (await confirmSensitive(terminal, kind))) chosen[kind] = true;
  }
  if (Object.keys(chosen).length === 0) return null;
  return (latest) => ({ ...latest, kinds: { ...latest.kinds, ...chosen } });
}

async function denySome(config: Config, terminal: Terminal): Promise<ConfigChange | null> {
  const items: { label: string; turnOff: (next: Config) => void }[] = [];
  for (const [id, { name, ...allowed }] of Object.entries(config.courses)) {
    for (const kind of COURSE_KIND_NAMES) {
      if (!allowed[kind]) continue;
      items.push({
        label: `${oneLine(name)}（${id}）：${shortLabel(kind)}`,
        turnOff: ({ courses }) => {
          const course = courses[id];
          if (!course) return;
          course[kind] = false;
          if (!course.body && !course.materials) delete courses[id];
        },
      });
    }
  }
  for (const kind of INFO_KIND_NAMES) {
    if (!config.kinds[kind]) continue;
    items.push({
      label: `すべての科目：${INFO_KINDS[kind].label}`,
      turnOff: ({ kinds }) => {
        kinds[kind] = false;
      },
    });
  }
  if (items.length === 0) {
    terminal.print("いまAIに渡している情報はありません。");
    return null;
  }
  terminal.print("いまAIに渡している情報");
  for (const [i, { label }] of items.entries()) terminal.print(`  ${i + 1}. ${label}`);
  const numbers = await askNumbers(
    terminal,
    "渡すのをやめる番号（複数なら「1,3-5」。やめるならEnter）：",
    items.length,
  );
  if (numbers.length === 0) return null;
  terminal.print("すでにPCに保存した教材は消えません。");
  return (latest) => {
    const next = structuredClone(latest);
    for (const number of numbers) items[number - 1]?.turnOff(next);
    return next;
  };
}

function shortLabel(kind: CourseKind): string {
  return kind === "body" ? "本文と添付" : "教材";
}
