import * as z from "zod/v4";
import type { Config } from "../config/config.ts";
import type { LmsContext, Missing } from "../lms/context.ts";
import type { Call } from "../net/call.ts";
import type { Rule } from "../privacy/policy.ts";
import type { Services } from "../services.ts";

/** 応答の1項目。渡してよい条件と、値の形と説明を、必ず組で決める（LMS-11）。 */
export interface Field {
  rule: Rule;
  type: z.ZodType;
}

export function field(rule: Rule, type: z.ZodType, description?: string): Field {
  return { rule, type: description ? type.describe(description) : type };
}

export interface ToolOutput<R> {
  rows: R[];
  /** 本人の操作や保存がまだ途中のとき。 */
  inProgress?: boolean;
  fetchedAt?: Date | null;
  sourceUrl?: string | null;
  nextCursor?: string | null;
  missing?: Missing[];
  warnings?: string[];
}

export interface ToolContext {
  readonly services: Services;
  readonly call: Call;
  readonly config: Config;
  /** ログインを確かめてから、LMSを読む。 */
  lms<R>(read: (ctx: LmsContext) => Promise<ToolOutput<R>>): Promise<ToolOutput<R>>;
}

export interface Tool<I extends z.ZodObject = z.ZodObject, R extends object = Record<string, unknown>> {
  name: string;
  title: string;
  description: string;
  input: I;
  fields: Record<keyof R, Field>;
  /** true なら `data.items` に並べて返し、false なら `data` に1件だけ返す。 */
  list: boolean;
  /** 長くなり得る本文の項目。氏名などを伏せた後でページに分け、続きは `cursor` で読む。 */
  longText?: keyof R & string;
  /** MCPの注釈。実際の動作に合わせる（TOOL-02）。 */
  hints: { readOnly: boolean; idempotent: boolean };
  run(ctx: ToolContext, input: z.infer<I>): Promise<ToolOutput<R>>;
}

/** 型を確かめてから、種類の違うツールを1つの一覧に並べられる形にする。 */
export function defineTool<I extends z.ZodObject, R extends object>(tool: Tool<I, R>): Tool {
  return tool as unknown as Tool;
}

export function dataSchema(tool: Tool): z.ZodType {
  // 本人の設定で省かれることがある項目は、なくてもよい。
  const row = z.object(
    Object.fromEntries(
      Object.entries(tool.fields).map(([name, { rule, type }]) => [name, rule === "always" ? type : type.optional()]),
    ),
  );
  return tool.list ? z.object({ items: z.array(row) }) : row;
}
