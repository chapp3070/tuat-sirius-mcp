// 本物の入口は接続先を変えられないので、ビルドした本体に、模擬サーバーの値を渡して動かす。npmには入れない。
import { fileSecrets } from "./file-secrets.ts";

const { secretsFile, ...options } = JSON.parse(process.argv[2] ?? "{}");
const { main } = (await import(
  new URL("../../dist/app.js", import.meta.url).href
)) as typeof import("../../src/app.ts");
await main(process.argv.slice(3), {
  assetHosts: [],
  userAgent: "tuat-sirius-mcp/test",
  launchBrowser: async () => {
    throw new Error("e2eの試験ではブラウザーを使いません");
  },
  openExternal: async () => undefined,
  secrets: fileSecrets(secretsFile),
  ...options,
});
