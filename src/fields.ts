import * as z from "zod";
import { invalid, record, Failure, type Fields } from "./http.js";

export const id = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\s\p{Cc}]+$/u);
export const noteId = id.describe("笔记 note_id，保留完整字符串");
export const notebookId = id.describe("笔记本 folder_id，来自 ima_list_notebooks");
export const baseId = id.describe("知识库 ID，非笔记本 ID");
export const folderId = id.describe("知识库子目录 ID，根目录省略");
export const mediaId = id.describe("知识库媒体 ID，非笔记 ID");
export const cursor = z.string().max(8192).default("").describe("原样传入上一页 next_cursor，首次省略");
export const limit = (max: number) =>
  z
    .int()
    .min(1)
    .max(max)
    .default(20)
    .describe("每页数量，最大 " + max);
export const query = z.string().trim().min(1).max(512).describe("检索词");
export const segment = {
  offset: z.int().min(0).default(0).describe("脱敏后 Unicode 码点偏移，首次为 0"),
  max_chars: z.int().min(1).max(32000).default(4000).describe("最多返回的 Unicode 码点数"),
};
export function string(value: unknown) {
  if (typeof value !== "string") invalid();
  return value;
}
export function identifier(value: unknown) {
  const result = id.safeParse(value);
  if (!result.success) invalid();
  return result.data;
}
export function optionalId(value: unknown) {
  return value === undefined ? undefined : identifier(value);
}
// The API need not echo the requested ID. A different valid ID is affirmative
// evidence of a conflict, unlike a missing or malformed response.
export function checkEcho(value: unknown, expected: string) {
  const actual = optionalId(value);
  if (actual !== undefined && actual !== expected)
    throw new Failure("IDENTITY_CONFLICT", "回读对象 ID 与请求不一致，请按原 ID 核对。");
}
export function records(value: unknown) {
  if (!Array.isArray(value)) invalid();
  return value.map(record);
}
export function ended(data: Fields) {
  if (typeof data.is_end !== "boolean") invalid();
  return data.is_end;
}
export function page(data: Fields, current: string) {
  const is_end = ended(data);
  const next_cursor = data.next_cursor === undefined ? undefined : string(data.next_cursor);
  if (!is_end && (!next_cursor?.trim() || next_cursor.length > 8192 || next_cursor === current))
    throw new Failure("INVALID_CURSOR", "上游未提供可用的新游标，已停止翻页。");
  return { is_end, next_cursor };
}
// Bound all server-driven scans, including non-adjacent cursor cycles.
export async function findPage<T extends { is_end: boolean; next_cursor?: string }>(
  read: (cursor: string) => Promise<T>,
  match: (page: T) => boolean,
) {
  const seen = new Set<string>();
  let next = "";
  for (let i = 0; i < 10; i++) {
    if (seen.has(next)) throw new Failure("INVALID_CURSOR", "检测到游标循环。");
    seen.add(next);
    const result = await read(next);
    if (match(result)) return true;
    if (result.is_end) return false;
    next = result.next_cursor ?? "";
  }
  throw new Failure("PAGE_LIMIT", "超过单次核对的 10 页上限。");
}

export function tool<S extends z.ZodObject>(
  description: string,
  schema: S,
  run: (api: import("./http.js").Api, input: z.output<S>) => Promise<Fields>,
  write = false,
) {
  return {
    description,
    schema,
    write,
    run: (api: import("./http.js").Api, raw: unknown) => {
      if (write && !api.cfg.writable) throw new Failure("READ_ONLY", "只读模式禁止写入。");
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new Failure("INVALID_INPUT", "请按工具参数说明检查输入、类型和范围。");
      return run(api, parsed.data);
    },
  };
}
