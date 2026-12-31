import { readFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod/v4";
import { AppError } from "../errors.ts";
import { INFO_KIND_NAMES, type InfoKind } from "../privacy/policy.ts";
import { writeAtomic } from "./files.ts";

const permission = z.strictObject({
  /** 本人が見分けるための科目名。 */
  name: z.string(),
  body: z.boolean(),
  materials: z.boolean(),
});

const schema = z.strictObject({
  version: z.literal(1),
  /** 注意事項に同意した日時。 */
  agreedAt: z.iso.datetime(),
  /** セッションを暗号化してPCに残すか（AUTH-06）。 */
  saveSession: z.boolean(),
  /** 教材を保存するフォルダー。 */
  materialsDir: z
    .string()
    .refine((dir) => path.isAbsolute(dir))
    .nullable(),
  /** 種類ごとの許可。新しい版で増えた種類は、本人が決めるまで渡さない。 */
  kinds: z.strictObject(
    Object.fromEntries(INFO_KIND_NAMES.map((kind) => [kind, z.boolean().default(false)])) as Record<
      InfoKind,
      z.ZodDefault<z.ZodBoolean>
    >,
  ),
  /** 科目ごとの許可。鍵はLMSの科目のID。 */
  courses: z.record(z.string(), permission),
});

export type Config = z.infer<typeof schema>;

export const CONFIG_FILE = "config.json";

/**
 * 設定を読む。壊れていても初期値で補わない。渡す範囲が、本人の知らないうちに変わるのを防ぐため。
 * サーバーは読むだけで、書くのは設定コマンドだけとする（PRIV-02）。
 */
export async function loadConfig(dataDir: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(path.join(dataDir, CONFIG_FILE), "utf8");
  } catch (error) {
    throw new AppError((error as NodeJS.ErrnoException).code === "ENOENT" ? "setup_required" : "config_broken");
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new AppError("config_broken");
  }
}

/** 設定への変更。本人が選び終えた後の、最新の設定に当てる。 */
export type ConfigChange = (latest: Config) => Config;

/** 本人が選んでいる間に、別の端末で変えた設定を元に戻さないように、書く直前に読み直してから変える。 */
export async function updateConfig(dataDir: string, change: ConfigChange): Promise<void> {
  await saveConfig(dataDir, change(await loadConfig(dataDir)));
}

export async function saveConfig(dataDir: string, config: Config): Promise<void> {
  await writeAtomic(path.join(dataDir, CONFIG_FILE), `${JSON.stringify(schema.parse(config), null, 2)}\n`);
}
