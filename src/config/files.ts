import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** 書いている途中のファイルを、ほかのプロセスに読ませない。 */
export async function writeAtomic(target: string, content: string | Uint8Array): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function exists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false,
  );
}

export const TEMP_FOLDER = "tmp";

/** ブラウザーの一時的なプロファイルを置く、このプロセスだけのフォルダー。 */
export async function makeTempDir(dataDir: string): Promise<string> {
  const dir = path.join(dataDir, TEMP_FOLDER, String(process.pid));
  await mkdir(dir, { recursive: true });
  return dir;
}

/** 強制終了で残った一時フォルダーのうち、持ち主のプロセスがもういないものを消す（COMPAT-04、OPS-01）。 */
export async function removeStaleTempDirs(dataDir: string, includeOwn = false): Promise<void> {
  const root = path.join(dataDir, TEMP_FOLDER);
  const names = await readdir(root).catch(() => []);
  for (const name of names) {
    const own = name === String(process.pid);
    if (own ? !includeOwn : isRunning(Number(name))) continue;
    await rm(path.join(root, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => undefined,
    );
  }
}

export function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
