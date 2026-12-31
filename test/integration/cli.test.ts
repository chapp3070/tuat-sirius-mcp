import { execFile } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserHandle, BrowserLauncher } from "../../src/auth/browser.ts";
import { runCli } from "../../src/cli/run-cli.ts";
import { type Config, loadConfig } from "../../src/config/config.ts";
import { INFO_KIND_NAMES, INITIAL_KINDS } from "../../src/privacy/policy.ts";
import { referenceTotp } from "../mock/server.ts";
import { course, USER, world } from "../mock/world.ts";
import { memorySecrets, startApp, type TestApp } from "../support/app.ts";
import { fullWorld, SITE, thisTerm } from "../support/everything.ts";
import { ScriptedTerminal } from "../support/terminal.ts";

/** PATHの先に、同じ名前の別のプログラムがあることがある。 */
const system32 = async (name: string, ...args: string[]): Promise<string> => {
  const { stdout } = await promisify(execFile)(path.join(process.env.SystemRoot ?? "", "System32", name), args);
  return stdout.trim().toLowerCase();
};
let app: TestApp;
afterEach(() => app?.close());

type Script = ConstructorParameters<typeof ScriptedTerminal>[0];
/** コマンドを台本どおりに動かす。台本の質問がすべて出たことも確かめる。 */
async function cli(args: string[], script: Script = [], code = 0): Promise<string> {
  const terminal = new ScriptedTerminal(script);
  expect(await runCli(app.services, args, terminal), terminal.text).toBe(code);
  expect(terminal.left, terminal.text).toBe(0);
  return terminal.text;
}
const config = () => loadConfig(app.dataDir);
/** 質問に答える直前に、別の端末で設定が変わった様子を再現する。 */
const answerAfterChange = (answer: string, latest: Config) => () => {
  writeFileSync(path.join(app.dataDir, "config.json"), JSON.stringify(latest));
  return answer;
};
const raw = () => readFile(path.join(app.dataDir, "config.json"), "utf8").catch(() => null);
const inOrder = (text: string, ...parts: string[]) => {
  const at = parts.map((part) => text.indexOf(part));
  expect(at, text).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
};

describe("setup", () => {
  const agree: Script = [
    ["以上に同意して", "y"],
    ["学習に使わない設定", "はい"],
  ];

  it("注意事項、学習の設定、選んだ内容の順に進み、設定を本人だけが読める場所に保存する（PRIV-06、SEC-08）", async () => {
    app = await startApp(world([]), { config: null });
    // 親から継いだ権限のほかに、PCのほかの利用者も読める権限が直接付いていた場合
    await system32("icacls.exe", app.dataDir, "/grant", "*S-1-5-32-545:(OI)(CI)RX");
    const materials = path.join(app.materialsDir, "教材 1");
    const text = await cli(
      ["setup"],
      [
        ...agree,
        ["切り替える番号", "4,7"],
        ["切り替える番号", ""],
        ["フォルダーの場所", "materials"],
        ["フォルダーの場所", `"${materials}"`],
        ["1か2を", ""],
        ["1か2を", "１"],
      ],
    );
    inOrder(
      text,
      "非公式のツール",
      "担当教員に確かめる",
      "以上に同意して",
      "学習に使わない設定になっているか",
      "学習に使わない設定になっていることを",
    );
    inOrder(text, "AIに渡す情報", "切り替える番号", "教材の保存先", "フォルダーの場所", "暗号化して", "1か2を");
    const saved = await config();
    expect(saved).toMatchObject({ saveSession: true, materialsDir: materials });
    expect(saved.courses).toEqual({});
    expect(saved.kinds).toEqual({ ...INITIAL_KINDS, submission_state: false, teacher_name: true });
    expect(Date.now() - Date.parse(saved.agreedAt)).toBeLessThan(60_000);
    expect(existsSync(materials)).toBe(true);

    const user = await system32("whoami.exe");
    for (const target of [app.dataDir, path.join(app.dataDir, "config.json")]) {
      const entries = (await system32("icacls.exe", target)).match(/[^\s:]+:\([^\r\n]+/g) ?? [];
      expect(entries).toEqual([expect.stringMatching(/\(f\)$/)]);
      expect(entries[0]?.startsWith(`${user}:`)).toBe(true);
    }
  });

  it("同意しなければ、何も保存しない", async () => {
    app = await startApp(world([]), { config: null });
    await cli(["setup"], [["以上に同意して", ""]], 1);
    await cli(
      ["setup"],
      [
        ["以上に同意して", "y"],
        ["学習に使わない設定", "n"],
      ],
      1,
    );
    const text = await cli(["setup"], [...agree, ["切り替える番号", null]], 1);
    expect(text).toContain("何も変えていません");
    expect(await raw()).toBeNull();
  });

  it("個人情報は、警告して確かめてからでなければ渡す設定にしない", async () => {
    app = await startApp(world([]), { config: null });
    const text = await cli(
      ["setup"],
      [
        ...agree,
        ["切り替える番号", "8,9"],
        ["それでも「本人の氏名」", "n"],
        ["それでも「本人の学籍番号", "y"],
        ["切り替える番号", ""],
        ["フォルダーの場所", "-"],
        ["1か2を", "2"],
      ],
    );
    expect(text).toContain("個人情報を生成AIに入力しないよう求めています");
    expect(await config()).toMatchObject({
      materialsDir: null,
      saveSession: false,
      kinds: { own_name: false, student_id: true },
    });
  });

  it("やり直しても科目ごとの許可は残り、保存しない設定に変えると保存したセッションを消す", async () => {
    const courses = { [SITE]: { name: "x", body: true, materials: false } };
    app = await startApp(world([]), { config: { saveSession: true, courses } });
    app.signIn();
    await app.call("sirius_status");
    expect(await readdir(app.dataDir)).toContain("session.bin");
    const before = await config();
    const text = await cli(
      ["setup"],
      [...agree, ["切り替える番号", ""], [`Enterで ${before.materialsDir}`, ""], ["1か2を", "2"]],
    );
    inOrder(text, "科目ごとの許可は、そのまま引き継ぎます", "設定を保存しました", "前に許可した1科目で渡します");
    expect(text).not.toContain("どの科目でも渡さない");
    expect(await config()).toMatchObject({ courses, saveSession: false, materialsDir: before.materialsDir });
    expect(await readdir(app.dataDir)).not.toContain("session.bin");
  });

  it("選んでいる間に、別の端末で deny --all を使ったら、setup で切り替えた種類だけを変える", async () => {
    app = await startApp(world([]), { config: { courses: { [SITE]: { name: "x", body: true, materials: false } } } });
    const nothing = Object.fromEntries(INFO_KIND_NAMES.map((kind) => [kind, false])) as Config["kinds"];
    const denied = { ...(await config()), kinds: nothing, courses: {} };
    await cli(
      ["setup"],
      [
        ...agree,
        ["切り替える番号", "7"],
        ["切り替える番号", ""],
        ["フォルダーの場所", ""],
        ["1か2を", answerAfterChange("2", denied)],
      ],
    );
    const { kinds, courses } = await config();
    expect(kinds).toEqual({ ...nothing, teacher_name: true });
    expect(courses).toEqual({});
  });
});

describe("allow と deny（PRIV-02、PRIV-05、PRIV-07）", () => {
  const [now, old] = [thisTerm("NOW"), "2098_01_OLD"];
  const start = async (extra: Partial<Config> = {}) => {
    app = await startApp(world([course(old, "前の科目"), course(now, "今の科目")]), { config: extra });
    app.signIn();
  };

  it("科目と種類を選び、伏せ字の限界と著作権の説明を読んでから許可する", async () => {
    await start();
    const text = await cli(
      ["allow"],
      [
        ["番号", "1"],
        ["許可する科目", "0"],
        ["許可する科目", "1"],
        ["両方なら", "1-2"],
        ["分かったうえで許可", "y"],
        ["教材を、AIに入力してよい", "y"],
      ],
    );
    inOrder(text, "1. 今の科目", "2. 前の科目", "許可する科目", "許可する情報");
    inOrder(text, "姓だけ、読みがな", `- 今の科目（${now}）`, "分かったうえで許可", "著作権があります", "AIに入力して");
    expect(text).not.toContain(`- 前の科目（${old}）`);
    expect((await config()).courses).toEqual({ [now]: { name: "今の科目", body: true, materials: true } });

    // 後から別の種類を許可しても、前の許可は残る。
    await cli(
      ["allow"],
      [
        ["番号", "1"],
        ["許可する科目", "1-2"],
        ["両方なら", "1"],
        ["分かったうえで", "y"],
      ],
    );
    expect((await config()).courses).toEqual({
      [now]: { name: "今の科目", body: true, materials: true },
      [old]: { name: "前の科目", body: true, materials: false },
    });
  });

  it("科目名に、端末を操作する文字や改行があっても、そのまま出さない", async () => {
    await start();
    const [, own] = app.mock.world.courses;
    if (own) own.title = "\u001b[2J今の科目\r\n  2. 偽の\u202e科目\u0007";
    const text = await cli(
      ["allow"],
      [
        ["番号", "1"],
        ["許可する科目", "1"],
        ["両方なら", "1"],
        ["分かったうえで", "y"],
      ],
    );
    const shown = "[2J今の科目 2. 偽の科目";
    expect(text).toContain(`  1. ${shown}\n  2. 前の科目`);
    expect(text).toContain(`- ${shown}（${now}）`);
    for (const char of ["\u001b", "\u0007", "\r", "\u202e"]) expect(text).not.toContain(char);
    expect((await config()).courses[now]?.name).toBe(shown);
    // 直す前の名前が設定に残っていても、同じように直してから出す。
    await app.configure({ courses: { [now]: { name: own?.title ?? "", body: true, materials: false } } });
    expect(await cli(["deny"], [["渡すのをやめる番号", ""]])).toContain(`  1. ${shown}（${now}）：本文と添付`);
  });

  it("選んでいる間に別の端末で変えた設定を、元に戻さない", async () => {
    const both = { body: true, materials: true };
    await start({ courses: { [now]: { name: "今の科目", ...both } } });
    const kinds = { ...INITIAL_KINDS, course_name: false };
    // allow の間に、ほかの科目の許可と、種類を1つ外した。
    await cli(
      ["allow"],
      [
        ["番号", "1"],
        ["許可する科目", "2"],
        ["両方なら", "1"],
        ["分かったうえで", answerAfterChange("y", { ...(await config()), kinds, courses: {} })],
      ],
    );
    expect(await config()).toMatchObject({ kinds });
    expect((await config()).courses).toEqual({ [old]: { name: "前の科目", body: true, materials: false } });

    // allow で種類を選ぶ間に、別の種類を外した。
    const less = { ...kinds, event: false };
    await cli(
      ["allow"],
      [
        ["番号", "2"],
        ["許可する番号", answerAfterChange("2", { ...(await config()), kinds: less })],
      ],
    );
    expect((await config()).kinds).toEqual({ ...less, teacher_name: true });

    // deny の間に、別の科目の許可を外した。
    await app.configure({ courses: { [now]: { name: "今の科目", ...both }, [old]: { name: "前の科目", ...both } } });
    const latest = { ...(await config()), courses: { [old]: { name: "前の科目", ...both } } };
    await cli(["deny"], [["渡すのをやめる番号", answerAfterChange("1,3", latest)]]);
    expect((await config()).courses).toEqual({ [old]: { name: "前の科目", body: false, materials: true } });
  });

  it("途中で断れば、何も変えない", async () => {
    await start();
    const before = await raw();
    const steps: Script = [
      ["番号", "1"],
      ["許可する科目", "1"],
      ["両方なら", "2"],
      ["分かったうえで", "y"],
      ["教材を、", ""],
    ];
    for (let length = 1; length <= steps.length; length += 1) {
      const script = steps
        .slice(0, length)
        .map(([question], i): Script[number] => [question, i === length - 1 ? "" : (steps[i]?.[1] as string)]);
      expect(await cli(["allow"], script)).toContain("何も変えていません");
      expect(await raw()).toBe(before);
    }
  });

  it("種類の許可は、個人情報なら警告してから変える", async () => {
    await start();
    const text = await cli(
      ["allow"],
      [
        ["番号", "2"],
        ["許可する番号", "1,2,3"],
        ["本人の氏名", "y"],
        ["学籍番号", "n"],
      ],
    );
    expect(text).toContain("個人情報です");
    expect((await config()).kinds).toMatchObject({ teacher_name: true, own_name: true, student_id: false });
  });

  it("deny で、選んだものだけを渡さない設定にする", async () => {
    await start({ courses: { [now]: { name: "今の科目", body: true, materials: true } } });
    const text = await cli(["deny"], [["渡すのをやめる番号", "2,3"]]);
    expect(text).toContain(`1. 今の科目（${now}）：本文と添付`);
    expect(await config()).toMatchObject({
      courses: { [now]: { body: true, materials: false } },
      kinds: { ...INITIAL_KINDS, course_name: false },
    });
    await cli(["deny"], [["渡すのをやめる番号", "1"]]);
    expect((await config()).courses).toEqual({});
  });

  it("deny --all は、すべてを渡さない設定にする", async () => {
    await start({ courses: { [now]: { name: "今の科目", body: true, materials: true } } });
    const terminal = new ScriptedTerminal([], { interactive: false });
    expect(await runCli(app.services, ["deny", "--all"], terminal)).toBe(0);
    const { kinds, courses } = await config();
    expect(courses).toEqual({});
    expect(kinds).toEqual(Object.fromEntries(INFO_KIND_NAMES.map((kind) => [kind, false])));
  });
});

describe("auto-login（AUTH-03）", () => {
  const code = () => referenceTotp(USER.totpSecret, Math.floor(Date.now() / 30_000));
  const secrets = memorySecrets();
  const start = async () => {
    secrets.values.clear();
    app = await startApp(world([]), { options: { secrets } });
  };

  it("危険の説明に同意し、スマートフォンと同じコードが出ると確かめてから登録する", async () => {
    await start();
    const text = await cli(
      ["auto-login"],
      [
        ["この危険を分かったうえで", "y"],
        ["TUAT-ID", USER.loginId],
        ["パスワード", USER.password],
        ["秘密鍵", USER.totpSecret.toLowerCase().replace(/(.{4})/g, "$1 ")],
        ["6桁のコード", "000000x"],
        ["6桁のコード", code],
      ],
    );
    inOrder(text, "乗っ取られると", "実行できるAIも", "この危険を分かったうえで");
    for (const value of [USER.password, USER.totpSecret, USER.totpSecret.toLowerCase()])
      expect(text).not.toContain(value);
    expect(Object.fromEntries(secrets.values)).toEqual({
      auto_login_mark: "ready",
      login_id: USER.loginId,
      password: USER.password,
      totp_secret: USER.totpSecret.toLowerCase(),
    });
    expect(await app.services.autoLogin.state()).toBe("ready");
    // 登録は手元だけで終わり、大学には何も送らない。設定ファイルにも書かない。
    expect(app.mock.log).toEqual([]);
    expect(await raw()).not.toContain(USER.loginId);

    await cli(["auto-login"], [["番号", "2"]]);
    expect(secrets.values.size).toBe(0);
  });

  it("断る、形が違う、コードが合わない、のどれでも、何も保存しない", async () => {
    await start();
    await cli(["auto-login"], [["この危険を分かったうえで", ""]], 1);
    const input = (secret: string): Script => [
      ["この危険を分かったうえで", "y"],
      ["TUAT-ID", "x"],
      ["パスワード", "MARK-WRONG"],
      ["秘密鍵", secret],
    ];
    await cli(["auto-login"], input("short"), 1);
    const text = await cli(["auto-login"], [...input(USER.totpSecret), ...Array(3).fill(["6桁のコード", "0"])], 1);
    expect(text).toContain("コードが合いません");
    expect(text).not.toContain("MARK-WRONG");
    expect(secrets.values.size).toBe(0);
    expect(app.mock.log).toEqual([]);
  });

  it("保存の途中で失敗したら、全部消す", async () => {
    const failing = memorySecrets();
    app = await startApp(world([]), {
      options: {
        secrets: {
          ...failing,
          set: async (name, value) => {
            if (name === "totp_secret") throw new Error("MARK");
            await failing.set(name, value);
          },
        },
      },
    });
    const text = await cli(
      ["auto-login"],
      [
        ["この危険を", "y"],
        ["TUAT-ID", "x"],
        ["パスワード", "p"],
        ["秘密鍵", USER.totpSecret],
        ["6桁のコード", code],
      ],
      1,
    );
    expect(text).toContain("保存できませんでした");
    expect(text).not.toContain("MARK");
    expect(failing.values.size).toBe(0);
  });
});

describe("ほかのコマンド", () => {
  const fakeBrowser: BrowserLauncher = async () => ({ close: async () => undefined }) as BrowserHandle;

  it("doctor は、個人情報や科目の情報を出さない（OPS-04）", async () => {
    app = await startApp(fullWorld(), { options: { launchBrowser: fakeBrowser } });
    app.signIn();
    const text = await cli(["doctor"]);
    expect(text).toContain("問題は見つかりませんでした");
    expect(text).toMatch(/ログイン：している/);
    const private_ = [
      "MARK",
      USER.displayName,
      USER.studentId,
      USER.loginId,
      USER.userId,
      SITE,
      os.userInfo().username,
    ];
    for (const value of private_) expect(text.toLowerCase()).not.toContain(value.toLowerCase());
  });

  it("doctor は、問題のある項目に印を付ける", async () => {
    app = await startApp(world([]), { config: null });
    app.mock.dateOffsetMs = 5 * 60_000;
    const text = await cli(["doctor"], [], 1);
    expect(text).toContain("× 設定：初回設定が済んでいません。");
    expect(text).toContain("× ログインに使うブラウザー：");
    expect(text).toMatch(/× LMSとの時計のずれ：-(?:299|30\d)秒/);
    expect(text).toContain("×の付いた項目が3件あります");
  });

  it("forget は、保存したものをすべて消し、教材を残す（CLI-03）", async () => {
    const secrets = memorySecrets({ login_id: "x", password: "y" });
    app = await startApp(world([]), { config: { saveSession: true }, options: { secrets } });
    app.signIn();
    await app.call("sirius_status");
    await mkdir(path.join(app.dataDir, "tmp", "4294967"), { recursive: true });
    await writeFile(path.join(app.materialsDir, "教材.pdf"), "x");
    expect((await readdir(app.dataDir)).sort()).toEqual(["config.json", "session.bin", "tmp"]);
    await cli(["forget"], [["消しますか", "n"]], 1);
    expect(await readdir(app.dataDir)).toHaveLength(3);

    const text = await cli(["forget"], [["消しますか", "y"]]);
    expect(existsSync(app.dataDir)).toBe(false);
    expect(secrets.values.size).toBe(0);
    expect(await readdir(app.materialsDir)).toEqual(["教材.pdf"]);
    expect(text).toContain(`教材は残っています：${app.materialsDir}`);
    expect(text).toContain("資格情報マネージャーの項目（3件）");
    expect((await app.call("lms_list_courses")).envelope.error?.code).toBe("setup_required");
  });

  it("forget は、覚えのないファイルを消さない", async () => {
    app = await startApp(world([]));
    await writeFile(path.join(app.dataDir, "本人のファイル.txt"), "x");
    const text = await cli(["forget"], [["消しますか", "y"]]);
    expect(text).toContain("空にならなかった");
    expect(await readdir(app.dataDir)).toEqual(["本人のファイル.txt"]);
  });

  it("login は、保存する設定のときだけ使える", async () => {
    app = await startApp(world([]));
    app.signIn();
    expect(await cli(["login"], [], 1)).toContain("AIクライアントからは使えません");
    await app.configure({ saveSession: true });
    expect(await cli(["login"])).toContain("ログインできています");
    expect(await readdir(app.dataDir)).toContain("session.bin");
  });

  it("login は、セッションを保存できなければ、使えるようになったと言わない", async () => {
    const failing = memorySecrets();
    app = await startApp(world([]), {
      config: { saveSession: true },
      options: {
        secrets: {
          ...failing,
          set: async () => {
            throw new Error("MARK");
          },
        },
      },
    });
    app.signIn();
    const text = await cli(["login"], [], 1);
    expect(text).toContain("保存できなかった");
    expect(text).not.toMatch(/MARK|ログインできています/);
    expect(await readdir(app.dataDir)).not.toContain("session.bin");
  });

  it("logout は、動いているAIクライアントのログインがどうなるかを伝える", async () => {
    app = await startApp(world([]), { config: { saveSession: true } });
    app.signIn();
    await app.call("sirius_status");
    expect(await cli(["logout"])).toContain("次に使うときからログインが必要になります");
    await app.configure({ saveSession: false });
    expect(await cli(["logout"])).toContain("そのクライアントを終了してください");
  });

  it("設定を変えるコマンドは、対話できない端末では何もしない（CLI-02、PRIV-02）", async () => {
    const secrets = memorySecrets({ password: "x" });
    app = await startApp(fullWorld(), { options: { secrets } });
    app.signIn();
    const before = await raw();
    for (const args of [["setup"], ["allow"], ["deny"], ["auto-login"], ["forget"]]) {
      const terminal = new ScriptedTerminal([], { interactive: false });
      expect(await runCli(app.services, args, terminal), args[0]).toBe(1);
      expect(terminal.text).toContain("本人が操作する端末でだけ使えます");
    }
    expect(await raw()).toBe(before);
    expect(secrets.values.size).toBe(1);
    expect(app.mock.log).toEqual([]);
  });

  it("知らない引数の中身を表示しない", async () => {
    app = await startApp(world([]));
    for (const args of [["MARK-SECRET"], ["__proto__"], ["constructor"]]) {
      const text = await cli(args, [], 2);
      expect(text).toContain("使えるコマンドではありません");
      expect(text).not.toContain("MARK-SECRET");
    }
    expect(await cli(["--version"])).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect(await cli(["--help"])).toContain("auto-login");
  });
});
