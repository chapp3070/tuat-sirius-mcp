import { createRequire } from "node:module";

const pkg = createRequire(import.meta.url)("../package.json") as {
  name: string;
  version: string;
  homepage?: string;
};

export const NAME = "tuat-sirius-mcp";
/** npmで配る名前。持ち主のアカウント名が付くので、ほかの人は同じ名前で公開できない。 */
export const PACKAGE_NAME = pkg.name;
export const VERSION = pkg.version;

// 接続先は固定の値で、設定や環境変数では変えられない（SEC-01）。
export const LMS_ORIGIN = "https://lms.sirius.tuat.ac.jp";
export const IDP_ORIGIN = "https://tuat.ex-tic.com";
/** 統合認証のログイン画面が読み込む部品の接続先。 */
export const LOGIN_ASSET_HOSTS = ["cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"] as const;

/** 大学が発信元のツールを判別できるように名乗る（LOAD-06）。本人を特定できる情報は入れない。 */
export const USER_AGENT = `${NAME}/${VERSION}${pkg.homepage ? ` (+${pkg.homepage})` : ""}`;

/** PC全体で1つだけ握れる名前付きパイプ。握っている間だけ大学へ要求を送れる（LOAD-01）。 */
export const PIPE_NAME = `\\\\.\\pipe\\${NAME}`;

export interface Limits {
  /** 前の応答を受け取り終えてから、次の要求を送るまでの間隔。 */
  intervalMs: number;
  /** 1回の呼び出しで送る要求の上限（LOAD-02）。 */
  maxRequests: number;
  /** 1回の呼び出しにかける時間の上限（COM-03）。 */
  callMs: number;
  /** 一覧をメモリーに置く時間（LOAD-04）。 */
  cacheMs: number;
  /**
   * 1回の応答に入れる行や本文の大きさの上限（COM-04）。日本語1文字をほぼ1トークンとみなし、UTF-8のバイト数で測る。
   * 共通の項目が約6,000バイトまで加わっても、全体は1万トークン（約3万バイト）に収まる。
   */
  pageBytes: number;
  /** sirius_login が本人の操作を待つ時間。 */
  loginWaitMs: number;
  /** ログイン画面を開いておく時間。 */
  loginWindowMs: number;
  /** 自動ログインで、画面の変化を待つ時間。 */
  loginStepMs: number;
  /** ファイルを1回の要求で取る大きさ。 */
  chunkBytes: number;
}

export const LIMITS: Limits = {
  intervalMs: 1_000,
  maxRequests: 40,
  callMs: 45_000,
  cacheMs: 5 * 60_000,
  pageBytes: 24_000,
  loginWaitMs: 40_000,
  loginWindowMs: 5 * 60_000,
  loginStepMs: 15_000,
  chunkBytes: 8 * 1024 * 1024,
};
