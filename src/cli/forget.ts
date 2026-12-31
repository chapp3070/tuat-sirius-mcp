import { rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { SECRET_NAMES } from "../auth/secrets.ts";
import { CONFIG_FILE, loadConfig } from "../config/config.ts";
import { exists, removeStaleTempDirs, TEMP_FOLDER } from "../config/files.ts";
import type { Command } from "./run-cli.ts";
import { confirm } from "./terminal.ts";

/** 本ツールがPCに保存した情報をすべて消す（CLI-03）。 */
export const forget: Command = {
  summary: "PCに保存した設定、セッション、資格情報をすべて消す",
  interactive: true,
  async run({ dataDir, secrets, sessions }, terminal) {
    const materialsDir = await loadConfig(dataDir).then(
      (config) => config.materialsDir,
      () => null,
    );
    terminal.print(`次のものを、このPCから消します。
- 設定と、科目ごとの許可
- 保存したログインのセッション
- 資格情報マネージャーに保存したTUAT-ID、パスワード、アプリ認証の秘密鍵、暗号化の鍵
- 一時ファイル
保存した教材は消しません。`);
    if (!(await confirm(terminal, "消しますか。"))) {
      terminal.print("何も消していません。");
      return 1;
    }

    const removed: string[] = [];
    if (await sessions.clear()) removed.push("保存したログインのセッション");
    let secretCount = 0;
    for (const name of SECRET_NAMES) if (await secrets.delete(name)) secretCount += 1;
    if (secretCount > 0) removed.push(`資格情報マネージャーの項目（${secretCount}件）`);
    const configPath = path.join(dataDir, CONFIG_FILE);
    if (await exists(configPath)) {
      await rm(configPath, { force: true });
      removed.push("設定と、科目ごとの許可");
    }
    await removeStaleTempDirs(dataDir, true);
    await rmdir(path.join(dataDir, TEMP_FOLDER)).catch(() => undefined);
    // 中に覚えのないファイルがあれば、フォルダーごと消さずに残す。
    const emptied = await rmdir(dataDir).then(
      () => true,
      () => false,
    );
    if (emptied) removed.push("データのフォルダー");

    terminal.print(
      removed.length > 0
        ? `\n消したもの\n${removed.map((item) => `- ${item}`).join("\n")}`
        : "\n消すものはありませんでした。",
    );
    if (!emptied && (await exists(dataDir)))
      terminal.print(`\n空にならなかったため、フォルダーを残しました：${dataDir}`);
    if (materialsDir) terminal.print(`\n教材は残っています：${materialsDir}`);
    terminal.print("\nAIクライアントに登録した本ツールは、クライアントの側で外してください。");
    return 0;
  },
};
