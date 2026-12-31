interface ErrorText {
  message: string;
  nextStep: string;
  retryable: boolean;
}

/** エラーの文は、すべてこの表の固定の文を使う。例外の文には本文や入力値が混ざるため、外に出さない（AUTH-02、SEC-04）。 */
export const ERROR_TEXT = {
  setup_required: {
    message: "初回設定が済んでいません。",
    nextStep: "本人が端末で `npx -y @chapp3070/tuat-sirius-mcp setup` を実行してください。",
    retryable: false,
  },
  config_broken: {
    message: "設定ファイルを読めません。",
    nextStep: "本人が端末で `npx -y @chapp3070/tuat-sirius-mcp setup` を実行し、設定を作り直してください。",
    retryable: false,
  },
  login_required: {
    message: "LMSにログインしていないか、ログインの期限が切れています。",
    nextStep: "sirius_login を呼び、開いた画面で本人にログインしてもらってください。",
    retryable: true,
  },
  login_cancelled: {
    message: "ログインが終わる前に、ログインの画面が閉じられました。",
    nextStep: "本人の意思を確かめてから、必要なら sirius_login をもう一度呼んでください。",
    retryable: true,
  },
  login_timed_out: {
    message: "時間内にログインが終わらなかったため、ログインの画面を閉じました。",
    nextStep: "本人が操作できるときに、sirius_login をもう一度呼んでください。",
    retryable: true,
  },
  auto_login_stopped: {
    message: "自動ログインは止まっています。前回の送信が成功したことを確かめられませんでした。",
    nextStep:
      "本人が画面でログインしてください。自動ログインを再び使うには、端末で `npx -y @chapp3070/tuat-sirius-mcp auto-login` を実行します。",
    retryable: false,
  },
  turn_busy: {
    message: "このPCで動いているほかの処理が、大学のサーバーに接続しています。",
    nextStep: "少し待ってから、同じ引数でもう一度呼んでください。",
    retryable: true,
  },
  lms_busy: {
    message: "LMSが混み合っています。",
    nextStep: "示された時間だけ待ってから、もう一度呼んでください。",
    retryable: true,
  },
  lms_unreachable: {
    message: "LMSに接続できません。",
    nextStep: "本人に、ネットワークの接続と、ブラウザーでLMSを開けるかを確かめてもらってください。",
    retryable: true,
  },
  lms_error: {
    message: "LMSがエラーを返しました。",
    nextStep: "時間を置いてもう一度呼んでください。続く場合は、本人にブラウザーで画面を確かめてもらってください。",
    retryable: true,
  },
  unexpected_format: {
    message: "LMSの応答が想定した形と違います。",
    nextStep:
      "sirius_open_in_browser で画面を開き、本人に確かめてもらってください。続く場合は、本ツールの新しい版が要ります。",
    retryable: false,
  },
  timeout: {
    message: "時間内に終わりませんでした。",
    nextStep: "同じ引数でもう一度呼んでください。",
    retryable: true,
  },
  cursor_expired: {
    message: "続きを取るための値の期限が切れています。",
    nextStep: "cursor を付けずに、初めから呼び直してください。",
    retryable: true,
  },
  not_found: {
    message: "指定されたものが見つかりません。",
    nextStep: "一覧を取り直し、一覧にあるIDを指定してください。",
    retryable: false,
  },
  no_screen: {
    message: "この科目には、該当する画面がありません。",
    nextStep: "sirius_open_in_browser の screen を course にして科目の画面を開き、本人に確かめてもらってください。",
    retryable: false,
  },
  invalid_period: {
    message: "期間の指定が正しくありません。",
    nextStep: "終わりの日を初めの日以後にし、期間を366日までにしてください。",
    retryable: false,
  },
  forbidden: {
    message: "LMSが表示を認めませんでした。",
    nextStep: "本人に、ブラウザーで同じ画面を開けるかを確かめてもらってください。",
    retryable: false,
  },
  not_allowed: {
    message: "この情報をAIに渡すことを、本人が許可していません。",
    nextStep:
      "許可するかどうかは本人が決めます。許可する場合は、本人が端末で `npx -y @chapp3070/tuat-sirius-mcp allow` を実行します。",
    retryable: false,
  },
  materials_dir_unset: {
    message: "教材を保存するフォルダーが決まっていません。",
    nextStep: "本人が端末で `npx -y @chapp3070/tuat-sirius-mcp setup` を実行し、保存先を選んでください。",
    retryable: false,
  },
  consent_required: {
    message: "この教材を開くには、LMSの画面で著作権についての確認に同意する必要があります。",
    nextStep: "sirius_open_in_browser で教材の画面を開き、本人に同意と保存をしてもらってください。",
    retryable: false,
  },
  save_failed: {
    message: "ファイルを保存できませんでした。",
    nextStep:
      "本人に、保存先のフォルダーがあるか、空き容量が足りているかを確かめてもらってください。保存先は `npx -y @chapp3070/tuat-sirius-mcp setup` で変えられます。",
    retryable: false,
  },
  browser_missing: {
    message: "Microsoft EdgeとGoogle Chromeのどちらも起動できません。",
    nextStep: "本人に、どちらかのブラウザーを使える状態にしてもらってください。",
    retryable: false,
  },
  cancelled: {
    message: "処理が取り消されました。",
    nextStep: "必要なら、もう一度呼んでください。",
    retryable: true,
  },
  internal: {
    message: "本ツールの内部で問題が起きました。",
    nextStep:
      "もう一度呼んでください。続く場合は、本人が端末で `npx -y @chapp3070/tuat-sirius-mcp doctor` を実行します。",
    retryable: true,
  },
} as const satisfies Record<string, ErrorText>;

export type ErrorCode = keyof typeof ERROR_TEXT;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterSeconds: number | null;

  constructor(code: ErrorCode, retryAfterSeconds: number | null = null) {
    super(code);
    this.name = "AppError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** どこで起きた例外も、決めたコードに直す。元の例外の文は捨てる。 */
export function toAppError(error: unknown): AppError {
  return error instanceof AppError ? error : new AppError("internal");
}
