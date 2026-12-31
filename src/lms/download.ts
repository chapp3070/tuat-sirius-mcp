import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, open, readdir, realpath, rm, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { exists, isRunning } from "../config/files.ts";
import { AppError, type ErrorCode } from "../errors.ts";
import type { ChunkSink } from "../net/gateway.ts";
import type { LmsContext } from "./context.ts";
import { isInside, numberedName, safeFileName } from "./file-name.ts";
import type { Material } from "./materials.ts";

export interface DownloadProgress {
  /** 保存したファイル。まだ途中なら null。 */
  savedPath: string | null;
  /** 決めたフォルダーからの相対の場所。 */
  relativePath: string;
  receivedBytes: number;
  totalBytes: number | null;
}

interface Job {
  folder: string;
  name: string;
  partPath: string;
  received: number;
  total: number | null;
  version: string | null;
  savedAs: string | null;
}

/** このプロセスが書いている途中のファイル。 */
const unfinished = new Set<string>();

/** 終わるときに、保存し終えていないファイルを片付ける。 */
export async function removeUnfinishedDownloads(): Promise<void> {
  await Promise.all([...unfinished].map((file) => rm(file, { force: true }).catch(() => undefined)));
  unfinished.clear();
}

const PART = /\.(\d+)\.[0-9a-f-]{36}\.part$/;
const MAX_SAME_NAME = 999;
/** 一時的な失敗。受け取った分を残しておき、次に頼まれたら続きから取る。 */
const RESUMABLE: readonly ErrorCode[] = ["cancelled", "lms_busy", "lms_unreachable"];
/** ブラウザーで落としたファイルと同じ、Windowsの「インターネットから来た」印。OfficeやSmartScreenが、開く前に確かめる。 */
const FROM_INTERNET = "[ZoneTransfer]\r\nZoneId=3\r\n";

/**
 * 教材を、本人が決めたフォルダーの下の、科目ごとのフォルダーに保存する。
 * 時間内に終わらなければ途中で返り、同じ教材をもう一度指定すると続きから取る。裏では動かさない（LOAD-03）。
 */
export async function saveMaterial(
  ctx: LmsContext,
  material: Material,
  root: string,
  /** 科目ごとのフォルダーの名前。AIに返す場所に入る。 */
  folderName: string,
): Promise<DownloadProgress> {
  const key = `download:${material.id}`;
  const folder = path.join(root, safeFileName(folderName));
  let job = ctx.memory.get<Job>(key, ctx.session.epoch);
  // 保存先が変わったか、途中のファイルが消されていれば、初めから取り直す。
  if (job && (job.folder !== folder || !(await exists(job.partPath)))) {
    await discard(ctx, key, job);
    job = null;
  }
  if (!job) {
    job = await guard(() => startJob(material, root, folder));
    ctx.memory.set(key, ctx.session.epoch, job, Number.POSITIVE_INFINITY);
  }
  try {
    if (material.kind === "page") await guard(() => writePage(material.text, job));
    else if (!(await receive(ctx, material, job))) return progress(job, root);
    job.savedAs = await guard(() => place(job, root));
  } catch (error) {
    const resumable = error instanceof AppError && RESUMABLE.includes(error.code) && job.received > 0;
    if (!resumable) await discard(ctx, key, job);
    throw error;
  }
  ctx.memory.delete(key);
  return progress(job, root);
}

/** 途中のファイルと控えを捨てる。 */
async function discard(ctx: LmsContext, key: string, job: Job): Promise<void> {
  ctx.memory.delete(key);
  await rm(job.partPath, { force: true }).catch(() => undefined);
  unfinished.delete(job.partPath);
}

function progress(job: Job, root: string): DownloadProgress {
  const target = job.savedAs ?? path.join(job.folder, job.name);
  return {
    savedPath: job.savedAs,
    relativePath: path.relative(root, target),
    receivedBytes: job.received,
    totalBytes: job.total,
  };
}

/** 保存先の問題は、場所やファイル名を含む例外の文を捨てて、決めたコードで伝える。 */
async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof AppError ? error : new AppError("save_failed");
  }
}

async function startJob(material: Material, root: string, folder: string): Promise<Job> {
  await mkdir(folder, { recursive: true });
  // 途中のフォルダーが外を指すリンクに替わっていないかを、実体の場所で確かめる。
  if (!isInside(await realpath(root), await realpath(folder))) throw new AppError("save_failed");
  await removeAbandonedParts(folder);
  const name = safeFileName(material.kind === "page" ? `${material.name}.txt` : material.name);
  const partPath = path.join(folder, `${name}.${process.pid}.${randomUUID()}.part`);
  await (await open(partPath, "wx")).close();
  unfinished.add(partPath);
  // 印は、正式な名前へのコピーにも引き継がれる。NTFSでない保存先には付けられない。
  await writeFile(`${partPath}:Zone.Identifier`, FROM_INTERNET).catch(() => undefined);
  return { folder, name, partPath, received: 0, total: null, version: null, savedAs: null };
}

/** 「授業」のページは、一覧を読んだときに中身も受け取っている。 */
async function writePage(text: string, job: Job): Promise<void> {
  const content = Buffer.from(`${text}\n`);
  await writeAt(job.partPath, 0, content);
  job.received = content.byteLength;
  job.total = content.byteLength;
}

/** 終わりまで取れたら true。時間が来たら、続きから取れる状態で false を返す。 */
async function receive(ctx: LmsContext, material: Material & { kind: "file" }, job: Job): Promise<boolean> {
  const sink: ChunkSink = {
    begin: async ({ start, total, version }) => {
      // 途中でファイルが差し替えられていたら、混ざらないように初めから取り直す。
      const changed = start > 0 && (total !== job.total || version !== job.version);
      if (changed || start < job.received) await guard(() => truncate(job.partPath, 0));
      Object.assign(job, changed ? { received: 0, total: null, version: null } : { received: start, total, version });
      return !changed;
    },
    write: (part) =>
      guard(async () => {
        await writeAt(job.partPath, job.received, part);
        job.received += part.byteLength;
      }),
  };
  try {
    while (job.total === null || job.received < job.total) {
      if (await ctx.lms.chunk(material.url, job.received, sink)) job.total = job.received;
    }
    return true;
  } catch (error) {
    if (error instanceof AppError && error.code === "timeout") return false;
    throw error;
  }
}

async function writeAt(file: string, position: number, part: Uint8Array): Promise<void> {
  const handle = await open(file, "r+");
  try {
    let written = 0;
    while (written < part.byteLength) {
      const { bytesWritten } = await handle.write(part, written, part.byteLength - written, position + written);
      written += bytesWritten;
    }
  } finally {
    await handle.close();
  }
}

/** 取り終えたファイルを、上書きせずに正式な名前で置く。 */
async function place(job: Job, root: string): Promise<string> {
  if (!isInside(await realpath(root), await realpath(job.partPath))) throw new AppError("save_failed");
  for (let number = 1; number <= MAX_SAME_NAME; number += 1) {
    const target = path.join(job.folder, numberedName(job.name, number));
    try {
      await copyFile(job.partPath, target, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    await rm(job.partPath, { force: true });
    unfinished.delete(job.partPath);
    return target;
  }
  throw new AppError("save_failed");
}

/** 強制終了などで残った途中のファイルのうち、書いていたプロセスがもういないものを消す。 */
async function removeAbandonedParts(folder: string): Promise<void> {
  for (const name of await readdir(folder)) {
    const owner = Number(PART.exec(name)?.[1]);
    if (owner && !isRunning(owner)) await rm(path.join(folder, name), { force: true });
  }
}
