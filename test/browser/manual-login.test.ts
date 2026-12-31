import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { shutdown } from "../../src/app.ts";
import { launchInstalledBrowser } from "../../src/auth/browser.ts";
import { AppError } from "../../src/errors.ts";
import { tempDir } from "../support/app.ts";
import { type EdgeApp, expectNoSecrets, isOpen, SECRETS, startWithEdge } from "../support/edge.ts";

let app: EdgeApp;
afterEach(() => app?.close());

/**
 * `dataDir` のプロファイルで動くブラウザーの、コマンドの引数に、それぞれの文字があるか。
 * ほかのプロセスの引数を試験の出力に残さないように、真偽だけを返す。
 */
async function commandLinesContain(dataDir: string, texts: string[]): Promise<boolean[]> {
  const { stdout } = await promisify(execFile)(
    path.join(process.env.SystemRoot ?? "", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | % CommandLine"],
    { maxBuffer: 2 ** 26 },
  );
  const own = stdout.split(/\r?\n/).filter((line) => line.includes(dataDir));
  return texts.map((text) => own.some((line) => line.includes(text)));
}

describe("本人によるログイン（AUTH-01、AUTH-02、AC7）", () => {
  it("本人がログインし終えると、成否だけを返す", async () => {
    app = await startWithEdge({ config: { saveSession: true } });
    const pending = app.call("sirius_login");
    const browser = await app.window();
    expect(await app.tempEntries()).not.toEqual([]);
    await browser.page.locator("#identifier").waitFor();
    // 画面の処理をPCのほかの部分から切り離す保護を、外していない。
    const flags = ["--host-resolver-rules", "--webrtc-ip-handling-policy", "--no-sandbox", ...SECRETS];
    expect(await commandLinesContain(app.dataDir, flags)).toEqual([true, true, false, ...SECRETS.map(() => false)]);
    await app.signInByHand(browser);

    const { envelope, raw } = await pending;
    expect(envelope).toMatchObject({ status: "ok", data: { loggedIn: true } });
    expect(app.mock.submissions).toEqual(["password", "totp"]);
    expect(isOpen(browser)).toBe(false);
    // 一時的なプロファイルは、窓を閉じた後に残らない（COMPAT-04）。
    await expect.poll(app.tempEntries, { timeout: 15_000 }).toEqual([]);
    expect((await app.call("lms_list_courses", { term: "all" })).envelope.status).toBe("ok");
    expectNoSecrets(raw + app.stderr());
    for (const name of ["config.json", "session.bin"]) {
      expectNoSecrets((await readFile(path.join(app.dataDir, name))).toString("latin1"));
    }
    // 保存する鍵のほかに、資格情報ストアへ書くものはない。
    expect([...app.secrets.values.keys()]).toEqual(["session_key"]);

    // ログインしていれば、窓を開かずに済ませる。
    expect((await app.data("sirius_login")).loggedIn).toBe(true);
    expect(app.browsers).toHaveLength(1);
  });

  it("時間内に終わらなければ in_progress を返し、続きは sirius_status で分かる（TOOL-03）", async () => {
    app = await startWithEdge({ limits: { loginWaitMs: 300 } });
    const first = await app.call("sirius_login");
    expect(first).toMatchObject({ isError: false, envelope: { status: "in_progress", data: { loggedIn: false } } });
    expect((await app.call("sirius_login")).envelope.status).toBe("in_progress");
    expect(app.browsers).toHaveLength(1);
    expect(await app.data("sirius_status")).toMatchObject({ loggedIn: false, lastLogin: "waiting_for_user" });
    await app.signInByHand(await app.window());
    await expect.poll(async () => (await app.data("sirius_status")).loggedIn, { timeout: 5_000 }).toBe(true);
    expect((await app.data("sirius_status")).lastLogin).toBe("valid");
  });

  it("本人が窓を閉じたら、取り消されたと返す。次は新しい窓を開く", async () => {
    app = await startWithEdge();
    const pending = app.call("sirius_login");
    await (await app.window()).page.close();
    expect((await pending).envelope).toMatchObject({ status: "login_required", error: { code: "login_cancelled" } });
    const again = app.call("sirius_login");
    await app.signInByHand(await app.window(1));
    expect((await again).envelope.status).toBe("ok");
  });

  it("決めた時間が過ぎたら、窓を閉じる", async () => {
    app = await startWithEdge({ limits: { loginWindowMs: 1_000 } });
    const { envelope } = await app.call("sirius_login");
    expect(envelope).toMatchObject({ status: "login_required", error: { code: "login_timed_out" } });
    expect(isOpen(await app.window())).toBe(false);
  });

  it("サーバーが終わるときに、窓と一時フォルダーを片付ける（OPS-01）", async () => {
    app = await startWithEdge({ limits: { loginWaitMs: 300 } });
    await app.call("sirius_login");
    const browser = await app.window();
    await shutdown(app.services);
    expect(isOpen(browser)).toBe(false);
    // ブラウザーがファイルを放すのが遅いと、上限の時間を過ぎてから消し終わる。
    await expect.poll(() => readdir(path.join(app.dataDir, "tmp")), { timeout: 5_000 }).toEqual([]);
  });

  it("LMSに接続できなければ、窓を残さない", async () => {
    app = await startWithEdge();
    app.mock.fail("/sakai-login-tool/container", { kind: "drop" });
    expect((await app.call("sirius_login")).envelope.error?.code).toBe("lms_unreachable");
    expect(isOpen(await app.window())).toBe(false);
  });

  it("ログイン画面の応答が遅ければ timeout を返し、窓を残さない（COM-03）", async () => {
    app = await startWithEdge({ limits: { callMs: 4_000 } });
    app.mock.fail("/sakai-login-tool/container", { kind: "delay", ms: 10_000 });
    const started = performance.now();
    expect((await app.call("sirius_login")).envelope.error?.code).toBe("timeout");
    expect(performance.now() - started).toBeLessThan(9_000);
    expect(isOpen(await app.window())).toBe(false);
  });

  it("起動が時間内に終わらなければ、ブラウザーがないとは言わない", async () => {
    const dir = await tempDir();
    const request = { pageHosts: [], assetHosts: [], visible: false, tempDir: dir, timeoutMs: 1 };
    try {
      await expect(launchInstalledBrowser(request)).rejects.toThrow("timeout");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  it("EdgeもChromeもなければ、その旨を返す", async () => {
    const missing = async () => {
      throw new AppError("browser_missing");
    };
    app = await startWithEdge({ options: { launchBrowser: missing } });
    expect((await app.call("sirius_login")).envelope.error?.code).toBe("browser_missing");
  });
});

it("部品だけを読み込んでよい相手の画面は、ログイン画面の中にも開かない（SEC-01）", async () => {
  app = await startWithEdge({ limits: { loginWaitMs: 300 }, options: { assetHosts: ["127.0.0.3"] } });
  const other = app.mock.otherOrigin;
  app.mock.loginAssets = `<iframe src="${other}/frame"></iframe><script src="${other}/part.js"></script>`;
  await app.call("sirius_login");
  const { page } = await app.window();
  await page.locator("#identifier").waitFor();
  await page.goto(`${other}/direct`).catch(() => undefined);
  expect(app.mock.log.filter(({ host }) => host === "other").map(({ path }) => path)).toEqual(["/part.js"]);
});

it("WebRTCを使っても、許可していない相手へ届かない（SEC-01）", async () => {
  // 名前を引かずにIPアドレスへ直接つなぐので、ホスト名の制限だけでは止まらない。
  const socket = createSocket("udp4");
  let packets = 0;
  socket.on("message", () => {
    packets += 1;
  });
  socket.bind(0, "127.0.0.3");
  await once(socket, "listening");
  try {
    app = await startWithEdge({ limits: { loginWaitMs: 300 } });
    await app.call("sirius_login");
    const { page } = await app.window();
    await page.locator("#identifier").waitFor();
    await page.evaluate(`(async () => {
      const connection = new RTCPeerConnection({
        iceServers: [
          { urls: "stun:127.0.0.3:${socket.address().port}" },
          { urls: "turn:127.0.0.3:${socket.address().port}?transport=udp", username: "x", credential: "x" },
        ],
      });
      connection.createDataChannel("x");
      await connection.setLocalDescription(await connection.createOffer());
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      connection.close();
    })()`);
    expect(packets).toBe(0);
  } finally {
    socket.close();
  }
});

it("ログイン画面が許可していない相手を読み込もうとしても、接続しない（SEC-01）", async () => {
  app = await startWithEdge({ limits: { loginWaitMs: 1_500 } });
  const other = app.mock.otherOrigin;
  app.mock.loginAssets = `
    <link rel="stylesheet" href="${other}/style.css"><img src="${other}/image.png"><iframe src="${other}/frame"></iframe>
    <script src="${other}/script.js"></script>
    <script>
      fetch("${other}/fetch", { mode: "no-cors" }).catch(() => {});
      navigator.sendBeacon("${other}/beacon", "x");
      new WebSocket("${other.replace("http", "ws")}/socket");
      window.open("${other}/popup");
      window.loaded = true;
    </script>`;
  const pending = app.call("sirius_login");
  const { page } = await app.window();
  await page.waitForFunction("window.loaded === true");
  await page.goto(`${other}/direct`).catch(() => undefined);
  expect((await pending).envelope.status).toBe("in_progress");
  expect(app.mock.log.filter(({ host }) => host === "other")).toEqual([]);
});
