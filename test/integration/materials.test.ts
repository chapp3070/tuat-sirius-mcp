import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shutdown } from "../../src/app.ts";
import type { Fault } from "../mock/server.ts";
import { course, file, type MockCourse, NOW, world } from "../mock/world.ts";
import { type Data, startApp, type TestApp, tempDir } from "../support/app.ts";
import { passTime } from "../support/clock.ts";
import { fullCourse, fullWorld, SITE } from "../support/everything.ts";

let app: TestApp;
afterEach(() => app?.close());

const allowed = (body = true, materials = true) => ({ courses: { [SITE]: { name: "x", body, materials } } });
const start = async (extra: Partial<MockCourse>, options: Parameters<typeof startApp>[1] = {}) => {
  app = await startApp(world([course(SITE, "科目A", extra)]), { config: allowed(), ...options });
  app.signIn();
};
const list = async (): Promise<Data[]> => (await app.data("lms_list_materials", { courseId: SITE })).items;
const save = (materialId: string) => app.call("lms_download_material", { materialId });
const idOf = async (name: string): Promise<string> => (await list()).find((row) => row.name === name)?.materialId;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const saved = (folder = "科目A") => readdir(path.join(app.materialsDir, folder)).catch(() => []);

describe("教材の一覧（LMS-07）", () => {
  it("「授業」と「授業資料」の両方から、場所を付けて集める", async () => {
    const pdf = file(SITE, "配布資料.pdf", "x");
    await start({
      lessons: [
        {
          id: 1,
          type: 2,
          name: "第1回",
          children: [
            { id: 2, type: 5, name: "", html: "<p>この回の説明</p>" },
            { id: 3, type: 2, name: "補足", children: [{ id: 4, type: 1, name: "補足.pdf", file: pdf }] },
            { id: 5, type: 1, name: "対象外の資料.pdf", file: pdf, hidden: true },
            { id: 6, type: 99, name: "扱わない種類" },
          ],
        },
        { id: 7, type: 2, name: "対象外の回", hidden: true, children: [{ id: 8, type: 5, name: "", html: "x" }] },
      ],
      resources: [
        { folder: "資料" },
        { file: pdf, inFolder: "資料" },
        { file: file(SITE, "対象外の資料.pdf", "x"), hidden: true },
        { link: { name: "参考サイト", url: "https://example.com/" } },
        { file: file(SITE, "同意が要る.pdf", "x", { consent: true }) },
      ],
    });
    const reply = await app.call("lms_list_materials", { courseId: SITE });
    expect(reply.envelope).toMatchObject({ status: "ok", missing: [] });
    const rows = (reply.envelope.data as Data).items as Data[];
    expect(rows.map((r) => [r.source, r.kind, r.name, r.folder, r.materialId !== null, r.needsConsent])).toEqual([
      ["lessons", "page", "第1回", [], true, false],
      ["lessons", "file", "補足.pdf", ["第1回", "補足"], true, false],
      ["resources", "file", "配布資料.pdf", ["資料"], true, false],
      ["resources", "link", "参考サイト", [], false, false],
      ["resources", "file", "同意が要る.pdf", [], true, true],
    ]);
    expect(rows[3]?.linkUrl).toBe("https://example.com/");
    expect(reply.raw).not.toContain("対象外");
    expect(app.mock.requests(/^\/direct\/lessons\/lesson\//).map(({ path }) => path)).toEqual([
      "/direct/lessons/lesson/1.json",
    ]);
  });

  it("リンク先は、httpとhttpsのものだけを渡す", async () => {
    const urls = [
      "http://example.com/a",
      "file://example.com/a",
      "javascript:alert(1)",
      "ms-word:ofe|u|https://a.example/",
    ];
    await start({ resources: urls.map((url) => ({ link: { name: url.slice(0, 5), url } })) });
    expect((await list()).map((row) => [row.kind, row.linkUrl])).toEqual([
      ["link", "http://example.com/a"],
      ...Array(3).fill(["link", null]),
    ]);
  });

  it("片方が読めなくても、もう片方を返し、欠けを伝える", async () => {
    await start({ lessons: "error", resources: [{ file: file(SITE, "a.pdf", "x") }] });
    const { envelope } = await app.call("lms_list_materials", { courseId: SITE });
    expect(envelope).toMatchObject({ status: "partial", missing: [{ courseId: SITE, reason: "server_error" }] });
    expect((envelope.data as Data).items).toHaveLength(1);
  });

  const lesson = (i: number) => ({
    id: i,
    type: 2,
    name: `第${i}回`,
    children: [{ id: 1000 + i, type: 5, name: "", html: `<p>第${i}回の説明</p>` }],
  });

  it("ページが多くても、続きの値で最後まで読む（COM-03、LOAD-02）", async () => {
    await start({
      lessons: Array.from({ length: 60 }, (_, i) => lesson(i + 1)),
      resources: [{ file: file(SITE, "a.pdf", "x") }],
    });
    const names: string[] = [];
    let cursor: string | null = null;
    let calls = 0;
    do {
      const { envelope } = await app.call("lms_list_materials", { courseId: SITE, ...(cursor ? { cursor } : {}) });
      expect(envelope).toMatchObject({ error: null, status: envelope.nextCursor ? "partial" : "ok" });
      names.push(...(envelope.data as Data).items.map((row: Data) => row.name));
      cursor = envelope.nextCursor;
      calls += 1;
    } while (cursor && calls < 10);
    expect(calls).toBe(2);
    expect(names).toEqual([...Array.from({ length: 60 }, (_, i) => `第${i + 1}回`), "a.pdf"]);
    const paths = app.mock.requests(/^\/direct\/(?:lessons|content)\//).map(({ path }) => path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("1ページだけ読めなくても、残りを返し、欠けを伝える。呼び直すと読み直す", async () => {
    await start({ lessons: [1, 2, 3].map(lesson) });
    app.mock.fail("/direct/lessons/lesson/2.json", { kind: "status", status: 500 });
    const { envelope } = await app.call("lms_list_materials", { courseId: SITE });
    expect(envelope).toMatchObject({
      status: "partial",
      nextCursor: null,
      missing: [{ courseId: SITE, reason: "server_error" }],
    });
    expect((envelope.data as Data).items.map((row: Data) => row.name)).toEqual(["第1回", "第3回"]);
    app.mock.clearFaults();
    expect((await list()).map((row) => row.name)).toEqual(["第1回", "第2回", "第3回"]);
  });

  it("読めないページがある科目でも、続きの値を付けずに呼び直せば、読みかけたところから続ける", async () => {
    await start({ lessons: Array.from({ length: 60 }, (_, i) => lesson(i + 1)) });
    app.mock.fail("/direct/lessons/lesson/2.json", { kind: "status", status: 500 });
    const call = () => app.call("lms_list_materials", { courseId: SITE });
    expect((await call()).envelope.nextCursor).not.toBeNull();
    const { envelope } = await call();
    expect(envelope).toMatchObject({ nextCursor: null, missing: [{ courseId: SITE, reason: "server_error" }] });
    expect((envelope.data as Data).items).toHaveLength(59);
    const paths = app.mock.requests(/^\/direct\/lessons\/lesson\//).map(({ path }) => path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("時間が残り少なければ次を読まず、0件と答える前にログインを確かめ直す時間を残す（AUTH-05、COM-03）", async () => {
    await start({});
    const { callMs } = app.options.limits;
    const slow = (share: number): Fault => ({
      kind: "transform",
      body: (text) => {
        passTime(callMs * share);
        return text;
      },
    });
    app.mock.fail(/^\/direct\/lessons\//, slow(0.92));
    app.mock.fail(/^\/direct\/content\//, slow(0.1));
    const { envelope } = await app.call("lms_list_materials", { courseId: SITE });
    expect(envelope).toMatchObject({
      status: "partial",
      error: null,
      missing: [{ courseId: null, reason: "timeout" }],
    });
    const rest = await app.call("lms_list_materials", { courseId: SITE, cursor: envelope.nextCursor });
    expect(rest.envelope).toMatchObject({ status: "ok", data: { items: [] } });
  });

  it("ページに埋め込んだファイルも、種類を付けて返す", async () => {
    const movie = file(SITE, "movie.mp4", "x", { type: "video/mp4" });
    await start({
      lessons: [{ id: 1, type: 2, name: "第1回", children: [{ id: 2, type: 7, name: "実験の動画", file: movie }] }],
    });
    expect(await list()).toMatchObject([
      { kind: "file", name: "実験の動画", mediaType: "video/mp4", folder: ["第1回"] },
    ]);
    expect((await save(await idOf("実験の動画"))).envelope.data).toMatchObject({
      relativePath: "科目A\\実験の動画.mp4",
    });
  });

  it("許可のない科目では、LMSに尋ねずに断る（PRIV-04）", async () => {
    await start({}, { config: allowed(true, false) });
    const { envelope } = await app.call("lms_list_materials", { courseId: SITE });
    expect(envelope.error?.code).toBe("not_allowed");
    expect(app.mock.requests()).toEqual([]);
  });
});

describe("教材の保存", () => {
  const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 256));

  it("時間切れをはさんでも、元と同じ内容で保存する", async () => {
    await start({ resources: [{ file: file(SITE, "大きい.bin", bytes) }] }, { limits: { chunkBytes: 20_000 } });
    const id = await idOf("大きい.bin");
    app.services.limits.maxRequests = 6;
    const progress: Data[] = [];
    let reply = await save(id);
    while (reply.envelope.status === "in_progress") {
      progress.push(reply.envelope.data);
      // 途中のファイルは、正式な名前では見えない。
      expect(existsSync(path.join(app.materialsDir, "科目A", "大きい.bin"))).toBe(false);
      reply = await save(id);
    }
    expect(progress.length).toBeGreaterThan(1);
    expect(progress[0]).toMatchObject({ savedPath: null, relativePath: "科目A\\大きい.bin", totalBytes: 300_000 });
    const received = progress.map((p) => p.receivedBytes);
    expect(received).toEqual([...received].sort((a, b) => a - b));
    expect(reply.envelope).toMatchObject({ status: "ok", data: { receivedBytes: 300_000, totalBytes: 300_000 } });
    const target = (reply.envelope.data as Data).savedPath;
    expect(target).toBe(path.join(app.materialsDir, "科目A", "大きい.bin"));
    expect(sha(await readFile(target))).toBe(sha(bytes));
    expect(await saved()).toEqual(["大きい.bin"]);
  });

  it("インターネットから来たファイルの印を付ける（SEC-05）", async () => {
    await start({ resources: [{ file: file(SITE, "マクロ入り.docm", "x") }] });
    const target = (await app.data("lms_download_material", { materialId: await idOf("マクロ入り.docm") })).savedPath;
    expect(await readFile(`${target}:Zone.Identifier`, "utf8")).toContain("ZoneId=3");
    expect(await saved()).toEqual(["マクロ入り.docm"]);
  });

  it("範囲の指定を無視するサーバーや、0バイトのファイルでも正しく保存する", async () => {
    await start(
      {
        resources: [
          { file: file(SITE, "a.bin", bytes, { noRange: true }) },
          { file: file(SITE, "空.txt", "") },
          { file: file(SITE, "ちょうど.bin", bytes.subarray(0, 40_000)) },
        ],
      },
      { limits: { chunkBytes: 20_000 } },
    );
    for (const [name, expected] of [
      ["a.bin", bytes],
      ["空.txt", Buffer.alloc(0)],
      ["ちょうど.bin", bytes.subarray(0, 40_000)],
    ] as const) {
      const { envelope } = await save(await idOf(name));
      expect(envelope.status, name).toBe("ok");
      expect(sha(await readFile((envelope.data as Data).savedPath)), name).toBe(sha(expected));
    }
  });

  const start300k = async () => {
    await start({ resources: [{ file: file(SITE, "a.bin", bytes) }] }, { limits: { chunkBytes: 20_000 } });
    return idOf("a.bin");
  };
  const chunks = () => app.mock.requests(/^\/access\//).length;

  it("接続が切れて失敗しても、受け取った分を残し、続きから取る", async () => {
    const id = await start300k();
    app.mock.fail(/^\/access\//, { kind: "drop" }, { nth: 6 });
    expect((await save(id)).envelope.error?.code).toBe("lms_unreachable");
    expect(await saved()).toEqual([expect.stringMatching(/\.part$/)]);
    app.mock.clearFaults();
    const before = chunks();
    const { envelope } = await save(id);
    expect(chunks() - before).toBe(10);
    expect(sha(await readFile((envelope.data as Data).savedPath))).toBe(sha(bytes));
    expect(await saved()).toEqual(["a.bin"]);
  });

  it("続けても取れない失敗なら、途中のファイルを残さず、次は初めから取る", async () => {
    const id = await start300k();
    app.mock.fail(/^\/access\//, { kind: "status", status: 403 }, { nth: 6 });
    expect((await save(id)).envelope.error?.code).toBe("forbidden");
    expect(await saved()).toEqual([]);
    app.mock.clearFaults();
    const before = chunks();
    const { envelope } = await save(id);
    expect(chunks() - before).toBe(15);
    expect(sha(await readFile((envelope.data as Data).savedPath))).toBe(sha(bytes));
  });

  it("途中で保存先を変えたら、新しい場所に初めから保存し、前の場所に何も残さない", async () => {
    const id = await start300k();
    app.services.limits.maxRequests = 6;
    expect((await save(id)).envelope.status).toBe("in_progress");
    const other = await tempDir();
    try {
      await app.configure({ materialsDir: other });
      app.services.limits.maxRequests = 40;
      const { envelope } = await save(id);
      expect(envelope).toMatchObject({ status: "ok", data: { savedPath: path.join(other, "科目A", "a.bin") } });
      expect(sha(await readFile((envelope.data as Data).savedPath))).toBe(sha(bytes));
      expect(await saved()).toEqual([]);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it("途中のファイルが消されていたら、初めから取り直す", async () => {
    const id = await start300k();
    app.services.limits.maxRequests = 6;
    expect((await save(id)).envelope.status).toBe("in_progress");
    const [part = ""] = await saved();
    await rm(path.join(app.materialsDir, "科目A", part));
    app.services.limits.maxRequests = 40;
    const { envelope } = await save(id);
    expect(envelope.status).toBe("ok");
    expect(sha(await readFile((envelope.data as Data).savedPath))).toBe(sha(bytes));
  });

  it("題名に拡張子がなければ、保存する名前に補う。一覧の題名は変えない", async () => {
    const pdf = file(SITE, "a.pdf", "x");
    const named = (name: string, extra = {}) => ({ file: { ...pdf, name, ...extra } });
    await start({
      resources: [
        named("第1.5回の資料"),
        named("まとめ.PDF"),
        named("設定", { path: `group/${SITE}/b.tar.gz` }),
        named("拡張子のない場所", { path: `group/${SITE}/readme` }),
      ],
    });
    const rows = await list();
    expect(rows.map((row) => row.name)).toEqual(["第1.5回の資料", "まとめ.PDF", "設定", "拡張子のない場所"]);
    for (const { materialId } of rows) expect((await save(materialId)).envelope.status).toBe("ok");
    expect((await saved()).sort()).toEqual(["第1.5回の資料.pdf", "まとめ.PDF", "設定.gz", "拡張子のない場所"].sort());
  });

  it("途中でファイルが差し替えられたら、混ぜずに初めから取り直す", async () => {
    const target = file(SITE, "a.bin", bytes);
    await start({ resources: [{ file: target }] }, { limits: { chunkBytes: 20_000 } });
    const id = await idOf("a.bin");
    app.services.limits.maxRequests = 5;
    expect((await save(id)).envelope.status).toBe("in_progress");
    target.bytes = Buffer.from(bytes).reverse();
    target.modified = NOW;
    app.services.limits.maxRequests = 40;
    const { envelope } = await save(id);
    expect(envelope.status).toBe("ok");
    expect(sha(await readFile((envelope.data as Data).savedPath))).toBe(sha(target.bytes));
  });

  it("同じ名前のファイルを上書きしない", async () => {
    await start({ resources: [{ file: file(SITE, "資料.tar.gz", "新しい内容") }] });
    await mkdir(path.join(app.materialsDir, "科目A"));
    await writeFile(path.join(app.materialsDir, "科目A", "資料.tar.gz"), "前からあるもの");
    const id = await idOf("資料.tar.gz");
    await save(id);
    const { envelope } = await save(id);
    expect((envelope.data as Data).relativePath).toBe("科目A\\資料.tar (3).gz");
    expect(await saved()).toEqual(["資料.tar (2).gz", "資料.tar (3).gz", "資料.tar.gz"]);
    expect(await readFile(path.join(app.materialsDir, "科目A", "資料.tar.gz"), "utf8")).toBe("前からあるもの");
  });

  it("「授業」のページは、文字にして保存する", async () => {
    await start({
      lessons: [
        { id: 1, type: 2, name: "第1回: はじめに", children: [{ id: 2, type: 5, name: "", html: "<p>説明</p>" }] },
      ],
    });
    const { envelope } = await save(await idOf("第1回: はじめに"));
    const size = Buffer.byteLength("説明\n");
    expect(envelope).toMatchObject({
      status: "ok",
      warnings: [],
      data: { relativePath: "科目A\\第1回_ はじめに.txt", receivedBytes: size, totalBytes: size },
    });
    expect(await readFile((envelope.data as Data).savedPath, "utf8")).toBe("説明\n");
  });

  it.each([
    ["書式で隠した文字", '<span style="display:none">MARK</span>'],
    ["人に見えない文字", [..."MARK"].map((c) => String.fromCodePoint(0xe0000 + (c.codePointAt(0) ?? 0))).join("")],
  ])("「授業」のページに%sがあれば、保存するファイルから省いて知らせる（COM-05）", async (_name, hidden) => {
    const html = `<p>説明${hidden}です</p>`;
    await start({ lessons: [{ id: 1, type: 2, name: "第1回", children: [{ id: 2, type: 5, name: "", html }] }] });
    const { envelope } = await save(await idOf("第1回"));
    expect(envelope.warnings).toEqual([expect.stringContaining("画面で読めない文字")]);
    expect(await readFile((envelope.data as Data).savedPath, "utf8")).toBe("説明です\n");
  });

  it("危ない名前を直し、決めたフォルダーの外に書かない（SEC-05）", async () => {
    const names = [
      "..\\..\\外.txt",
      "../../外.txt",
      "CON.pdf",
      "a:b.txt",
      "領収書\u202Efdp.exe",
      "CLAUDE.md",
      ".mcp.json",
      "...",
      "x".repeat(300),
    ];
    await start({
      title: "..\\科目/A",
      resources: names.map((name, i) => ({
        file: file(SITE, name, `${i}`, { path: `group/${SITE}/${i}${/\.\w+$/.exec(name)?.[0] ?? ".bin"}` }),
      })),
    });
    for (const row of await list()) {
      const { envelope } = await save(row.materialId);
      expect(envelope.status, row.name).toBe("ok");
      const target = (envelope.data as Data).savedPath as string;
      expect(path.dirname(target)).toBe(path.join(app.materialsDir, "_科目_A"));
      expect(await readFile(target, "utf8")).toMatch(/^\d$/);
    }
    expect(await readdir(app.materialsDir)).toEqual(["_科目_A"]);
    expect((await saved("_科目_A")).sort()).toEqual(
      [
        "_.._外.txt",
        "_.._外 (2).txt",
        "_CON.pdf",
        "a_b.txt",
        "_領収書fdp.exe",
        "_CLAUDE.md",
        "_mcp.json",
        "bin",
        `${"x".repeat(120)}.bin`,
      ].sort(),
    );
  });

  it("科目のフォルダーが外を指すリンクに替わっていたら、書かない（SEC-05）", async () => {
    await start({ resources: [{ file: file(SITE, "a.pdf", "x") }] });
    const id = await idOf("a.pdf");
    const outside = await tempDir();
    try {
      await symlink(outside, path.join(app.materialsDir, "科目A"), "junction");
      expect((await save(id)).envelope.error?.code).toBe("save_failed");
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(path.join(app.materialsDir, "科目A"), { force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("許可を外した後は、前に見たIDでも保存しない（PRIV-04）", async () => {
    app = await startApp(fullWorld(), { config: allowed() });
    app.signIn();
    const material = await idOf("MARK-MATERIAL.pdf");
    const { homework } = fullCourse();
    const detail = await app.data("lms_get_assignment", { courseId: SITE, assignmentId: homework.id });
    const attachment = detail.attachments[0].materialId;
    await app.configure(allowed(true, false));
    expect((await save(material)).envelope.error?.code).toBe("not_allowed");
    expect((await save(attachment)).envelope.status).toBe("ok");
    await app.configure(allowed(false, true));
    expect((await save(material)).envelope.status).toBe("ok");
    expect((await save(attachment)).envelope.error?.code).toBe("not_allowed");
    // ログインし直した後や、作った値では、保存できない。
    app.signIn();
    for (const id of [material, "AAAAAAAAAAAAAAAA"]) expect((await save(id)).envelope.error?.code).toBe("not_found");
    expect(await saved("MARK-COURSE-NAME")).toHaveLength(2);
  });

  it("著作権の確認が要る教材は、同意せずに本人に任せる", async () => {
    await start({ resources: [{ file: file(SITE, "a.pdf", "x", { consent: true }) }] });
    const { envelope } = await save(await idOf("a.pdf"));
    expect(envelope.error).toMatchObject({
      code: "consent_required",
      nextStep: expect.stringContaining("sirius_open_in_browser"),
    });
    expect(app.mock.requests(/^\/access\/(?:require|accept)/)).toEqual([]);
    expect(await saved()).not.toContain("a.pdf");
  });

  it("保存先を決めていない、または使えなければ、その旨を返す", async () => {
    await start({ resources: [{ file: file(SITE, "a.pdf", "x") }] });
    const id = await idOf("a.pdf");
    await app.configure({ materialsDir: null });
    expect((await save(id)).envelope.error?.code).toBe("materials_dir_unset");
    await writeFile(path.join(app.dataDir, "ファイル"), "");
    await app.configure({ materialsDir: path.join(app.dataDir, "ファイル") });
    const { envelope, raw } = await save(id);
    expect(envelope.error?.code).toBe("save_failed");
    expect(raw + app.stderr()).not.toContain("ファイル\\");
  });

  it("終わるときに、途中のファイルを片付ける（OPS-01）", async () => {
    await start({ resources: [{ file: file(SITE, "a.bin", bytes) }] }, { limits: { chunkBytes: 20_000 } });
    const id = await idOf("a.bin");
    app.services.limits.maxRequests = 4;
    expect((await save(id)).envelope.status).toBe("in_progress");
    expect(await saved()).toEqual([expect.stringMatching(/\.part$/)]);
    await shutdown(app.services);
    expect(await saved()).toEqual([]);
  });

  it("強制終了で残った途中のファイルは、次に保存するときに消える", async () => {
    await start({ resources: [{ file: file(SITE, "a.pdf", "x") }] });
    await mkdir(path.join(app.materialsDir, "科目A"));
    const abandoned = "b.pdf.4294967.0a1b2c3d-0000-4000-8000-000000000000.part";
    for (const name of [abandoned, "本人の.part"]) await writeFile(path.join(app.materialsDir, "科目A", name), "x");
    await save(await idOf("a.pdf"));
    expect((await saved()).sort()).toEqual(["a.pdf", "本人の.part"].sort());
  });
});
