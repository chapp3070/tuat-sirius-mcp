/**
 * 標準エラーに記録する。標準出力はMCPの通信だけに使う（SEC-04）。
 * 決まった名前と時間しか受け取らない。LMSから読んだ値や、例外の文を渡さない。
 */
export function log(name: string, code: string, elapsedMs?: number): void {
  const time = elapsedMs === undefined ? "" : ` ${Math.round(elapsedMs)}ms`;
  process.stderr.write(`[tuat-sirius-mcp] ${name} ${code}${time}\n`);
}
