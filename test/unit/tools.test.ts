import { describe, expect, it } from "vitest";
import * as z from "zod/v4";
import { COMMANDS } from "../../src/cli/run-cli.ts";
import { PACKAGE_NAME } from "../../src/constants.ts";
import { ERROR_TEXT, type ErrorCode } from "../../src/errors.ts";
import { envelopeSchema } from "../../src/mcp/envelope.ts";
import { TOOLS } from "../../src/mcp/server.ts";
import { dataSchema } from "../../src/mcp/tool.ts";

const names = TOOLS.map((tool) => tool.name);

describe("MCPツールの一覧", () => {
  it("段階1のツールだけがある", () => {
    expect(names).toEqual([
      "sirius_status",
      "sirius_login",
      "sirius_open_in_browser",
      "lms_list_courses",
      "lms_list_assignments",
      "lms_get_assignment",
      "lms_list_announcements",
      "lms_get_announcement",
      "lms_list_materials",
      "lms_download_material",
      "lms_list_events",
    ]);
  });

  it("注釈が、動作の表と同じ（TOOL-02）", () => {
    const changing = TOOLS.filter((tool) => !tool.hints.readOnly).map((tool) => tool.name);
    expect(changing).toEqual(["sirius_login", "sirius_open_in_browser", "lms_download_material"]);
  });

  it("入力と出力の形式をJSON Schemaに直せて、知らない引数を受け付けない（TOOL-01）", () => {
    for (const tool of TOOLS) {
      const input = z.toJSONSchema(tool.input, { io: "input" });
      expect(input, tool.name).toMatchObject({ type: "object", additionalProperties: false });
      const output = z.toJSONSchema(envelopeSchema(dataSchema(tool)));
      expect(output.required, tool.name).toContain("data");
      expect(tool.input.safeParse({ unknown: 1 }).success, tool.name).toBe(false);
    }
  });

  it("説明やエラーの文に出てくるツールとコマンドが、実在する", () => {
    const texts = [
      ...TOOLS.map((tool) => JSON.stringify([tool.description, z.toJSONSchema(tool.input), tool.fields])),
      JSON.stringify(ERROR_TEXT),
    ].join("\n");
    const known = [...names, ...Object.keys(ERROR_TEXT)];
    for (const [name] of texts.matchAll(/\b(?:sirius|lms|portal)_[a-z_]+/g)) expect(known).toContain(name);
    const commands = [...texts.matchAll(new RegExp(`npx -y ${PACKAGE_NAME} ([a-z-]+)`, "g"))];
    expect(commands).not.toHaveLength(0);
    for (const [, command = ""] of commands) expect(Object.keys(COMMANDS)).toContain(command);
  });

  it("対象外の操作をするツールとコマンドがない（要件定義書3.3節）", () => {
    const forbidden = /submit|proceed|draft|attend|answer|survey|enrol|register|message|post|send|delete|logout|start/;
    for (const name of names) expect(name).not.toMatch(forbidden);
    expect(Object.keys(COMMANDS)).toEqual([
      "setup",
      "login",
      "logout",
      "allow",
      "deny",
      "auto-login",
      "doctor",
      "forget",
    ]);
  });

  it("長い説明でクライアントに途中で切られない", () => {
    for (const tool of TOOLS) expect(Buffer.byteLength(tool.description), tool.name).toBeLessThan(2_000);
  });
});

it("すべてのエラーに、種類、次にすること、再試行してよいかがある（COM-06）", () => {
  for (const code of Object.keys(ERROR_TEXT) as ErrorCode[]) {
    const { message, nextStep, retryable } = ERROR_TEXT[code];
    expect(message.endsWith("。"), code).toBe(true);
    expect(nextStep.endsWith("。"), code).toBe(true);
    expect(typeof retryable).toBe("boolean");
  }
});
