import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type Config, loadConfig, saveConfig } from "../config/config.ts";
import { AppError } from "../errors.ts";
import { makePrivateDir } from "../platform/windows.ts";
import { INFO_KIND_NAMES, INFO_KINDS, INITIAL_KINDS, type InfoKind } from "../privacy/policy.ts";
import type { Command } from "./run-cli.ts";
import { askNumbers, confirm, type Terminal } from "./terminal.ts";

const NOTICE = `
始める前に、次のことを確かめてください。

- 個人が作った非公式のツールです。東京農工大学は、このツールの内容を保証せず、問い合わせにも答えません。
- 使ってよいかを大学に問い合わせていません。大学が問題とみなせば、アカウントの利用を止められるおそれがあります。
- 使えるのは自分のアカウントだけです。
- AIに渡した情報は、AIの提供元に送られます。渡した後の扱いは、提供元の規約とAIの設定で決まります。

大学の生成AI利活用ガイドライン（2026年2月2日）は、次のことを求めています。

- 個人情報や機密情報を生成AIに入力しない。
- 課題で生成AIを使う前に、使ってよいかを担当教員に確かめる。使った場合は、使い方を明示する。

全文：https://www.tuat.ac.jp/documents/tuat/NEWS/info/AIGuideline_20260202.pdf
`;

const TRAINING = `
使うAIの設定を開き、入力した内容をAIの学習に使わない設定になっているかを確かめてください。
設定を変えられないAIや、分からないAIでは、このツールを使わないことを勧めます。
`;

export const setup: Command = {
  summary: "初回設定。AIに渡す情報、教材の保存先、セッションの保存を選ぶ",
  interactive: true,
  async run(services, terminal) {
    const before = await loadExisting(services.dataDir, terminal);
    terminal.print(NOTICE);
    if (!(await confirm(terminal, "以上に同意して、設定を始めますか。"))) return stop(terminal);
    terminal.print(TRAINING);
    if (!(await confirm(terminal, "学習に使わない設定になっていることを確かめましたか。"))) return stop(terminal);

    const shown = before?.kinds ?? INITIAL_KINDS;
    const chosen = await chooseKinds(terminal, shown);
    const materialsDir = await chooseMaterialsDir(terminal, before?.materialsDir);
    const saveSession = await chooseSaveSession(terminal);
    // 設定、セッションのファイルを置く前に、本人だけが読めるフォルダーにする（SEC-08）。
    await makePrivateDir(services.dataDir);
    // 選んでいる間に、別の端末で許可を変えていることがある。最新の設定に、ここで切り替えた種類だけを当てる。
    const latest = await loadConfig(services.dataDir).catch(() => null);
    const courses = latest?.courses ?? {};
    const kinds = { ...(latest?.kinds ?? shown) };
    for (const kind of INFO_KIND_NAMES) if (chosen[kind] !== shown[kind]) kinds[kind] = chosen[kind];
    await saveConfig(services.dataDir, {
      version: 1,
      agreedAt: new Date().toISOString(),
      saveSession,
      materialsDir,
      kinds,
      courses,
    });
    if (!saveSession) await services.sessions.clear();
    const allowed = Object.keys(courses).length;
    terminal.print(`
設定を保存しました。

AIクライアントに登録したら、AIに「LMSにログインして」と頼んでください。
${
  allowed > 0
    ? `課題とお知らせの本文、教材は、前に許可した${allowed}科目で渡します。変えるには、allow コマンドか deny コマンドを使ってください。`
    : "課題とお知らせの本文、教材は、どの科目でも渡さない設定です。渡す科目は allow コマンドで選べます。"
}`);
    return 0;
  },
};

function stop(terminal: Terminal): number {
  terminal.print("設定をやめました。何も変えていません。");
  return 1;
}

async function loadExisting(dataDir: string, terminal: Terminal): Promise<Config | null> {
  try {
    const config = await loadConfig(dataDir);
    terminal.print("前の設定があります。科目ごとの許可は、そのまま引き継ぎます。");
    return config;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code === "config_broken") terminal.print("前の設定を読めないため、初めから作り直します。");
    return null;
  }
}

async function chooseKinds(
  terminal: Terminal,
  before: Readonly<Record<InfoKind, boolean>>,
): Promise<Record<InfoKind, boolean>> {
  const kinds = { ...before };
  for (;;) {
    terminal.print("\nAIに渡す情報");
    for (const [i, kind] of INFO_KIND_NAMES.entries()) {
      terminal.print(`  ${i + 1}. ${INFO_KINDS[kind].label}：${kinds[kind] ? "渡す" : "渡さない"}`);
    }
    const numbers = await askNumbers(
      terminal,
      "切り替える番号（複数なら「1,3」。このままでよければEnter）：",
      INFO_KIND_NAMES.length,
    );
    if (numbers.length === 0) return kinds;
    for (const number of numbers) {
      const kind = INFO_KIND_NAMES[number - 1];
      if (kind && (kinds[kind] || (await confirmSensitive(terminal, kind)))) kinds[kind] = !kinds[kind];
    }
  }
}

/** 個人情報を渡す設定にする前に、警告して確かめる。 */
export async function confirmSensitive(terminal: Terminal, kind: InfoKind): Promise<boolean> {
  const { label, sensitive } = INFO_KINDS[kind];
  if (!sensitive) return true;
  terminal.print(
    `「${label}」は個人情報です。大学のガイドラインは、個人情報を生成AIに入力しないよう求めています。渡すと、AIの提供元に送られます。`,
  );
  return confirm(terminal, `それでも「${label}」を渡しますか。`);
}

async function chooseMaterialsDir(terminal: Terminal, before: string | null | undefined): Promise<string | null> {
  const standard = before ?? path.join(os.homedir(), "Downloads", "SIRIUS");
  terminal.print(`
教材の保存先
AIに教材の保存を頼んだときに使うフォルダーです。中に科目ごとのフォルダーを作ります。`);
  for (;;) {
    const answer = await terminal.ask(`フォルダーの場所（Enterで ${standard}、保存を使わないなら「-」）：`);
    if (answer === "-") return null;
    const dir = answer.replace(/^"(.*)"$/, "$1") || standard;
    if (!path.isAbsolute(dir) || !/^[A-Za-z]:[\\/]/.test(dir)) {
      terminal.print("「C:\\」のようなドライブの名前から始まる場所を入力してください。");
      continue;
    }
    try {
      await mkdir(dir, { recursive: true });
      return path.normalize(dir);
    } catch {
      terminal.print("そのフォルダーを作れません。別の場所を入力してください。");
    }
  }
}

async function chooseSaveSession(terminal: Terminal): Promise<boolean> {
  terminal.print(`
ログインの状態をPCに残すか
  1. 残す：暗号化してこのPCに保存します。操作しないまま約2時間たって期限が切れるまで、AIクライアントを起動し直しても
     ログインし直さずに使えます。
  2. 残さない：AIクライアントを起動するたびにログインが要ります。設定コマンドの login は使えません。`);
  for (;;) {
    const answer = (await terminal.ask("1か2を入力してください：")).normalize("NFKC");
    if (answer === "1" || answer === "2") return answer === "1";
  }
}
