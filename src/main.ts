#!/usr/bin/env node

/** 依存パッケージの動作や記録を変える環境変数。通信の中身やパスワードを書き出すものがある。 */
const IGNORED_ENV = /^(?:DEBUG|DEBUG_FILE|PWDEBUG|PWDEBUGIMPL|PW_.*|PWTEST_.*|PLAYWRIGHT_.*|SELENIUM_.*|NAPI_RS_.*)$/i;

const refused =
  process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
    ? "証明書の検証を切る NODE_TLS_REJECT_UNAUTHORIZED"
    : process.env.NODE_DEBUG
      ? "通信の中身を書き出す NODE_DEBUG"
      : null;

if (refused) {
  process.stderr.write(`[tuat-sirius-mcp] ${refused} が設定されているため、起動しません。設定を外してください。\n`);
  process.exitCode = 1;
} else {
  for (const name of Object.keys(process.env)) if (IGNORED_ENV.test(name)) delete process.env[name];
  // 依存パッケージは読み込まれたときに環境変数を見るので、消した後で読み込む。
  const { main } = await import("./app.ts");
  await main(process.argv.slice(2));
}
