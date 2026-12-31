import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NAME, PACKAGE_NAME, VERSION } from "../../src/constants.ts";
import { SUBMISSION_STATES } from "../../src/lms/assignments-page.ts";
import { TOOLS } from "../../src/mcp/server.ts";

const ROOT = "plugins/tuat-sirius";
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const skill = readFileSync(`${ROOT}/skills/tuat-sirius/SKILL.md`, "utf8");
const inCode = (pattern: RegExp) => new Set([...skill.matchAll(pattern)].map((match) => match[1]));

describe("版の番号", () => {
  it("package-lock.json の版が、package.json と同じ", () => {
    expect(readJson("package-lock.json")).toMatchObject({ version: VERSION, packages: { "": { version: VERSION } } });
  });

  it("READMEのコマンドとリンクが、すべてこの版を指す", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(new Set(readme.match(/\d+\.\d+\.\d+/g))).toEqual(new Set([VERSION]));
    // Skillとプラグインの設定は、版のタグから配る。
    expect(readme).toMatch(new RegExp(`^claude plugin marketplace add [\\w-]+/${NAME}#v${VERSION}$`, "m"));
    expect(readme).toMatch(new RegExp(`^codex plugin marketplace add [\\w-]+/${NAME}@v${VERSION}$`, "m"));
    expect(readme).toContain(`/${NAME}/archive/refs/tags/v${VERSION}.zip`);
    expect(readme).not.toContain("refs/heads/");
  });
});

describe("npmで配る名前", () => {
  it("package-lock.json の名前が、package.json と同じ", () => {
    expect(readJson("package-lock.json")).toMatchObject({
      name: PACKAGE_NAME,
      packages: { "": { name: PACKAGE_NAME } },
    });
  });

  // アカウント名の付かない名前は、ほかの人が登録できる。書き間違えると、別のプログラムを動かしてしまう。
  it("文書、Skill、エラーの文のコマンドが、すべてこの名前を使う", () => {
    const documents = ["README.md", "PRIVACY.md", "SECURITY.md", ...readdirSync("docs").map((file) => `docs/${file}`)];
    const sources = [`${ROOT}/skills/tuat-sirius/SKILL.md`, "src/errors.ts", "src/privacy/policy.ts"];
    const wrong = [...documents, ...sources].flatMap((file) => {
      const names = [...readFileSync(file, "utf8").matchAll(/npx -y (@?[^\s@`]+)/g)].map((match) => match[1]);
      if (file !== "docs/開発者向け資料.md") expect(names, file).not.toHaveLength(0);
      return names.filter((name) => name !== PACKAGE_NAME).map((name) => `${file}: ${name}`);
    });
    expect(wrong).toEqual([]);
  });
});

describe("3つのクライアントに配るプラグイン（COMPAT-02）", () => {
  it.each(["plugin.json", ".claude-plugin/plugin.json"])("%s の版が、npmで配る版と同じ", (file) => {
    expect(readJson(`${ROOT}/${file}`)).toMatchObject({ name: "tuat-sirius", version: VERSION });
  });

  it.each(["mcp.json", "mcp_config.json", ".claude-plugin/plugin.json"])("%s は、npmで配る本ツールを動かす", (file) => {
    const { mcpServers } = readJson(`${ROOT}/${file}`);
    expect(mcpServers).toEqual({
      "tuat-sirius": expect.objectContaining({ command: "npx", args: ["-y", PACKAGE_NAME] }),
    });
  });

  it("2つの一覧が、同じプラグインを指す", () => {
    const claude = readJson(".claude-plugin/marketplace.json");
    const agents = readJson(".agents/plugins/marketplace.json");
    expect([claude.name, agents.name]).toEqual([NAME, NAME]);
    expect(claude.plugins).toEqual([expect.objectContaining({ name: "tuat-sirius", source: `./${ROOT}` })]);
    expect(agents.plugins).toEqual([
      expect.objectContaining({ name: "tuat-sirius", source: { source: "local", path: `./${ROOT}` } }),
    ]);
  });
});

describe("Skill（SKILL-01からSKILL-03）", () => {
  it("名前がフォルダーと同じで、説明が長すぎない", () => {
    const [, name, description] = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill) ?? [];
    expect(name).toBe("tuat-sirius");
    expect(description?.length).toBeLessThanOrEqual(1024);
  });

  it("すべてのMCPツールを、実在する名前で挙げている", () => {
    expect(inCode(/`((?:sirius|lms)_\w+)/g)).toEqual(new Set(TOOLS.map((tool) => tool.name)));
  });

  it("提出済みと言える提出状態を、実在する名前で挙げている", () => {
    const states: ReadonlySet<string> = new Set(SUBMISSION_STATES);
    const submitted = [...states].filter((state) => /submitted/.test(state) && !/^not_/.test(state));
    const line = /提出済みと伝えてよいのは(.+?)だけ。/.exec(skill)?.[1] ?? "";
    expect([...line.matchAll(/`(\w+)`/g)].map((match) => match[1])).toEqual(["state", ...submitted]);
    for (const name of ["returned", "commented", "graded", "unknown"]) {
      expect(states).toContain(name);
      expect(skill).toContain(`\`${name}\``);
    }
  });
});
