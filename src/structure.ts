import { createHash } from "node:crypto";
import * as z from "zod";
import { redact } from "./config.js";
import { checkEcho, limit, noteId, segment, string, tool } from "./fields.js";
import { type Api, Failure, type Fields } from "./http.js";
import { sanitize } from "./sanitize.js";
import { readInlineImage } from "./image.js";

export async function documentContent(api: Api, note_id: string, target_content_format: 0 | 2) {
  const data = await api.post("get_doc_content", { note_id, target_content_format });
  checkEcho(data.note_id, note_id);
  return string(data.content);
}

type Page = { offset: number; max_chars: number; revision?: string };
export const revision = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional()
  .describe("续读时可带上相同格式上次返回的 revision，脱敏内容变化时停止");

function checkRevision(content: string, expected?: string) {
  const actual = createHash("sha256").update(content).digest("hex");
  if (expected !== undefined && expected !== actual)
    throw new Failure("NOTE_CHANGED", "脱敏内容已变化，请从第一页重新读取。");
  return actual;
}

function checkOffset(offset: number, total: number) {
  if (offset > total) throw new Failure("OFFSET_RANGE", "偏移超过内容长度，请检查笔记是否变化。");
}

function countPoints(value: string, end = value.length) {
  let count = 0;
  for (let i = 0; i < end; count++) i += (value.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
  return count;
}

// Count code points without building a second, potentially huge array of strings.
export function contentPage(content: string, input: Page, digest = checkRevision(content, input.revision)) {
  const { offset, max_chars } = input;
  let total_chars = 0;
  let from = content.length;
  let to = content.length;
  for (let i = 0; i < content.length; total_chars++) {
    if (total_chars === offset) from = i;
    if (total_chars === offset + max_chars) to = i;
    i += (content.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
  }
  checkOffset(offset, total_chars);
  const next_offset = Math.min(total_chars, offset + max_chars);
  return {
    content: content.slice(from, to),
    offset,
    next_offset,
    is_end: next_offset === total_chars,
    total_chars,
    revision: digest,
  };
}

async function decoded(api: Api, note_id: string) {
  const content = await documentContent(api, note_id, 2);
  let root: unknown;
  try {
    // Preserve IDs encoded as JSON integers outside JavaScript's safe range.
    root = JSON.parse(content, (_key: string, value: unknown, ctx?: { source?: string }) => {
      if (
        typeof value === "number" &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      ) {
        if (!ctx?.source) throw new Error();
        return ctx.source;
      }
      return value;
    });
  } catch {
    throw new Failure("INVALID_NOTE_JSON", "格式 2 的 content 不是可安全解析的 JSON，可单独尝试纯文本。");
  }
  return root;
}
async function structured(api: Api, note_id: string) {
  return sanitize(await decoded(api, note_id), api.cfg);
}

// Use the same representation for batch reads and controlled file exports.
export async function noteBody(api: Api, note_id: string, format: "text" | "json") {
  return format === "json"
    ? JSON.stringify(await structured(api, note_id))
    : redact(await documentContent(api, note_id, 0), api.cfg);
}

// RFC 6901 addresses *only* the scrubbed tree. Never follow inherited fields,
// resolve remote references, or infer an undocumented block schema.
const pointer = z
  .string()
  .max(2048)
  .regex(/^(?:\/(?:[^~/]|~[01])*)*$/u)
  .default("")
  .describe("脱敏 JSON 的 RFC 6901 路径，根为留空，例 /0；斜杠转 ~1，波浪号转 ~0");

function childPath(path: string, key: string) {
  return path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1");
}

function select(root: unknown, path: string) {
  let value = root;
  for (const token of path.split("/").slice(1)) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      value === null ||
      typeof value !== "object" ||
      !Object.hasOwn(value, key) ||
      (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))
    )
      throw new Failure("POINTER_NOT_FOUND", "在脱敏后的 JSON 中找不到此路径。");
    value = (value as Fields)[key];
  }
  return value;
}

function kind(value: unknown) {
  return Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
}

const structureInput = z.strictObject({
  note_id: noteId,
  pointer,
  view: z
    .enum(["json", "blocks", "text", "image"])
    .default("json")
    .describe(
      "json 分段导出脱敏 JSON，blocks 浏览子项，text 读取字符串，image 读取指定 cloud_image 图片节点",
    ),
  ...segment,
  offset: segment.offset.describe("json 和 text 按码点，blocks 按子项编号。首次为 0"),
  block_limit: limit(50).describe("blocks 每页最多 50 个子项，默认 20"),
  revision,
});

async function structure(api: Api, input: z.output<typeof structureInput>) {
  const { note_id, pointer, view, offset, block_limit } = input;
  if (view === "image" && !api.cfg.mediaRead) throw new Failure("REMOTE_DISABLED", "未授权读取媒体原件。");
  const raw = await decoded(api, note_id);
  const root = sanitize(raw, api.cfg);
  const json = JSON.stringify(root);
  const digest = checkRevision(json, input.revision);
  const node = select(root, pointer);
  const info = { note_id, pointer, target_content_format: 2, node_type: kind(node), revision: digest };
  if (view === "image") {
    if (offset !== 0) throw new Failure("OFFSET_RANGE", "图片不支持文本偏移。");
    return { ...info, format: view, ...(await readInlineImage(api, select(raw, pointer), node)) };
  }
  if (view === "blocks") {
    if (node === null || typeof node !== "object")
      throw new Failure("NOT_CONTAINER", "此路径没有子项，请切换到 json 或 text 读取。");
    const keys = Object.keys(node);
    checkOffset(offset, keys.length);
    const blocks = keys.slice(offset, offset + block_limit).map((key) => {
      const path = childPath(pointer, key);
      const value = (node as Fields)[key];
      const preview =
        typeof value === "string" ? value.slice(0, 160).replace(/[\uD800-\uDBFF]$/, "") : undefined;
      return {
        pointer: path.length <= 2048 ? path : undefined,
        pointer_too_long: path.length > 2048 || undefined,
        node_type: kind(value),
        preview,
        preview_truncated: typeof value === "string" && preview !== value,
      };
    });
    const next_offset = offset + blocks.length;
    return {
      ...info,
      format: view,
      blocks,
      total_blocks: keys.length,
      offset,
      next_offset,
      is_end: next_offset === keys.length,
    };
  }
  if (view === "text") {
    if (typeof node !== "string") throw new Failure("NOT_STRING", "此路径不是字符串，使用 json 读取。");
    return { ...info, format: view, ...contentPage(node, input, digest) };
  }
  const part = contentPage(pointer ? JSON.stringify(node) : json, input, digest);
  const complete = offset === 0 && part.is_end;
  return { ...info, format: view, ...part, fragment: !complete, value: complete ? node : undefined };
}

// Failures specific to one object or representation should not hide other
// results. Account-wide failures and cancellation stop the whole request.
function isolatedError(error: unknown) {
  if (
    !(error instanceof Failure) ||
    ["CANCELLED", "NOT_CONFIGURED", "AUTH_FAILED", "RATE_LIMITED", "IDENTITY_CONFLICT"].includes(error.code)
  )
    throw error;
  return { code: error.code, message: error.message };
}

const batchInput = z.strictObject({
  note_ids: z
    .array(noteId)
    .min(1)
    .max(10)
    .refine((ids) => new Set(ids).size === ids.length)
    .describe("1 到 10 个不同的笔记 ID，按输入顺序逐篇读取"),
  format: z.enum(["text", "json"]).default("text").describe("纯文本 text 或脱敏 JSON 字符串 json"),
  ...segment,
});

async function readBatch(api: Api, input: z.output<typeof batchInput>) {
  const items = [];
  const { format } = input;
  for (const note_id of input.note_ids) {
    try {
      const body = await noteBody(api, note_id, format);
      const part = contentPage(body, input);
      items.push({ note_id, format, ...part, fragment: input.offset > 0 || !part.is_end });
    } catch (error) {
      items.push({ note_id, error: isolatedError(error) });
    }
  }
  return { items, failed: items.filter((item) => "error" in item).length };
}

const evidenceInput = z.strictObject({
  note_id: noteId,
  source: z.enum(["both", "text", "json"]).default("both").describe("对照两种格式，或单独检查 text 或 json"),
  markers: z
    .array(z.string().trim().min(1).max(128))
    .min(1)
    .max(10)
    .default(["速记", "录音", "原文", "转写", "逐字稿", "纪要", "说话人"])
    .describe("最多 10 个字面定位词，可传手机原文和纪要独有短句。命中仅为线索"),
  start: z.int().min(0).default(0).describe("跳过每种格式的前几个命中项，续查建议用单一 source"),
  limit: limit(50),
});

// Match literal labels or user-selected control phrases. A hit has no semantic
// authority, even if it occurs in a key. A missing hit proves nothing about the app.
function locate(root: unknown, input: z.output<typeof evidenceInput>) {
  const markers = Array.from(new Set(input.markers));
  const hits: Fields[] = [];
  let count = 0;
  function check(value: string, path: string, location: "key" | "value") {
    for (const marker of markers) {
      const index = value.indexOf(marker);
      if (index < 0 || count++ < input.start) continue;
      if (hits.length === input.limit) return true;
      const offset = countPoints(value, index);
      hits.push({
        marker,
        location,
        pointer: path.length > 2048 ? undefined : path,
        pointer_too_long: path.length > 2048 || undefined,
        offset,
      });
    }
    return false;
  }
  function visit(value: unknown, path: string): boolean {
    if (typeof value === "string") return check(value, path, "value");
    if (value && typeof value === "object") {
      for (const key of Object.keys(value)) {
        const child = childPath(path, key);
        if ((!Array.isArray(value) && check(key, child, "key")) || visit((value as Fields)[key], child))
          return true;
      }
    }
    return false;
  }
  const more = visit(root, "");
  return {
    hits,
    start: input.start,
    is_end: !more,
    next_start: more ? input.start + hits.length : undefined,
  };
}

async function evidence(api: Api, input: z.output<typeof evidenceInput>) {
  const { note_id, source } = input;
  const sources: Fields = {};
  let successes = 0;
  let lastError: ReturnType<typeof isolatedError> | undefined;
  for (const format of ["text", "json"] as const) {
    if (source !== "both" && format !== source) continue;
    const target_content_format = format === "text" ? 0 : 2;
    try {
      const root =
        format === "text"
          ? redact(await documentContent(api, note_id, 0), api.cfg)
          : await structured(api, note_id);
      const serialized = format === "text" ? string(root) : JSON.stringify(root);
      const revision = checkRevision(serialized);
      const total_chars = countPoints(serialized);
      sources[format] = { target_content_format, total_chars, revision, ...locate(root, input) };
      successes++;
    } catch (error) {
      lastError = isolatedError(error);
      sources[format] = { target_content_format, error: lastError };
    }
  }
  if (!successes && lastError) throw new Failure(lastError.code, lastError.message, { note_id, sources });
  return {
    note_id,
    sources,
    partial: !!lastError,
    interpretation: "仅列出每个键或字符串中各定位词的首次命中。无法据此确认速记身份、逐字稿或纪要完整性。",
  };
}

export const structureTools = {
  ima_get_notes: tool(
    "批量分段读取笔记。各项分别检查 error 和 next_offset，长篇可按 ID 单独续读。",
    batchInput,
    readBatch,
  ),
  ima_get_note_structure: tool(
    "读取格式 2 的脱敏 JSON。按 pointer 浏览子项、提取文本或授权读取内嵌图片。fragment 为真时须拼接全部 content 后再解析。",
    structureInput,
    structure,
  ),
  ima_get_recording_evidence: tool(
    "检查候选笔记的纯文本和 JSON，定位速记线索。仅匹配字面词，不推断录音类型或纪要，结果须与手机核对。",
    evidenceInput,
    evidence,
  ),
};
