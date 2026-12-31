import { execFile, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** PATHから探すと、別の場所に置かれた同じ名前のプログラムを起動するおそれがある。 */
function system32(name: string): string {
  return path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
}

/** 設定、セッションなどを置くフォルダー。 */
export function defaultDataDir(name: string): string {
  return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), name);
}

/** フォルダーを作り、本人のアカウントだけが読み書きできるようにする。中に作るファイルもこの権限を継ぐ（SEC-08）。 */
export async function makePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const { stdout } = await run(system32("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { windowsHide: true });
  const sid = /"(S-1-[0-9-]+)"/.exec(stdout)?.[1];
  if (!sid) throw new Error("SID");
  // /inheritance:rで消えるのは、親から継いだ権限だけ。フォルダーに直接付いた、ほかの人の権限を先に消す
  await run(system32("icacls.exe"), [dir, "/reset", "/q"], { windowsHide: true });
  await run(system32("icacls.exe"), [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/q"], {
    windowsHide: true,
  });
}

/** 本人がふだん使うブラウザーで開く。シェルを通さないので、URLの中の記号が命令として扱われることはない。 */
export async function openExternal(url: string): Promise<void> {
  if (!url.startsWith("https://")) throw new Error("URL");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(system32("rundll32.exe"), ["url.dll,FileProtocolHandler", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
