import * as z from "zod";
import { type Api, type Fields, Failure, invalid, record } from "./http.js";
import {
  baseId,
  checkEcho,
  cursor,
  folderId,
  identifier,
  limit,
  mediaId,
  optionalId,
  page,
  query,
  records,
  segment,
  string,
  tool,
} from "./fields.js";
import { readNote } from "./notes.js";
import { typeName } from "./formats.js";
import { revision } from "./structure.js";

function metadata(item: Fields, keys: string[]) {
  const result: Fields = {};
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number")
      result[key] = value;
  }
  return result;
}

function alias(a: unknown, b: unknown) {
  const values = [a, b]
    .filter((v) => v !== undefined && v !== null)
    .map(string)
    .filter((s) => s.trim());
  if (new Set(values).size !== 1) invalid();
  return string(values[0]);
}
function base(item: Fields) {
  const id = identifier(alias(item.id, item.kb_id));
  checkEcho(item.knowledge_base_id, id);
  for (const key of ["is_public", "is_shared", "is_personal"]) {
    if (item[key] !== undefined && typeof item[key] !== "boolean") invalid();
  }
  for (const key of ["base_type", "role_type", "type", "member_count"]) {
    const v = item[key];
    if (v !== undefined && typeof v !== "string" && typeof v !== "number") invalid();
  }
  return {
    id,
    name: alias(item.name, item.kb_name),
    cover_url:
      typeof item.cover_url === "string" && /^https:\/\/[^\s?#@]+$/i.test(item.cover_url)
        ? item.cover_url
        : undefined,
    ...metadata(item, [
      "is_personal",
      "is_shared",
      "is_public",
      "role",
      "permission",
      "create_time",
      "modify_time",
      "role_type",
      "base_type",
      "type",
      "member_count",
      "content_count",
      "description",
    ]),
    recommended_questions: Array.isArray(item.recommended_questions)
      ? item.recommended_questions.map(string)
      : undefined,
  };
}
export async function bases(api: Api, { ids }: { ids: string[] }) {
  const data = await api.post("get_knowledge_base", { ids });
  const infos = record(data.infos);
  return {
    infos: ids
      .filter((id) => Object.hasOwn(infos, id))
      .map((id) => {
        const item = record(infos[id]);
        const info = base(item);
        if (info.id !== id) invalid();
        return { ...info, description: item.description ? string(item.description) : undefined };
      }),
    missing_ids: ids.filter((id) => !Object.hasOwn(infos, id)),
  };
}
export async function addable(api: Api, input: { cursor: string; limit: number }) {
  const data = await api.post("get_addable_knowledge_base_list", input);
  return {
    ...page(data, input.cursor),
    addable_knowledge_base_list: records(data.addable_knowledge_base_list).map(base),
  };
}

function checkBase(item: Fields, expected: string) {
  checkEcho(item.knowledge_base_id, expected);
  checkEcho(item.kb_id, expected);
}
function entry(item: Fields, expected: string, strictTags = false) {
  checkBase(item, expected);
  const tags =
    Array.isArray(item.tags) && item.tags.every((t) => typeof t === "string")
      ? (item.tags as string[])
      : undefined;
  if (strictTags && item.tags !== undefined && !tags) invalid();
  const type = item.media_type;
  if (type !== undefined && (typeof type !== "number" || !Number.isInteger(type))) invalid();
  const parent_folder_id = optionalId(item.parent_folder_id);
  const highlight_content = item.highlight_content === undefined ? undefined : string(item.highlight_content);
  const common = {
    parent_folder_id,
    highlight_content,
    media_type: type,
    tags,
    knowledge_base_id: optionalId(item.knowledge_base_id ?? item.kb_id),
    ...metadata(item, [
      "file_number",
      "folder_number",
      "is_top",
      "create_time",
      "modify_time",
      "file_size",
      "summary",
      "status",
    ]),
  };
  const explicitFolder = optionalId(item.folder_id);
  if (type === 99 || (explicitFolder !== undefined && item.name && type === undefined)) {
    const folder_id = alias(explicitFolder, optionalId(item.media_id));
    return { ...common, kind: "folder" as const, folder_id, name: alias(item.name, item.title) };
  }
  if (explicitFolder !== undefined && item.name) invalid();
  return {
    ...common,
    kind: "media" as const,
    media_id: identifier(item.media_id),
    title: string(item.title),
  };
}

export async function directory(
  api: Api,
  input: { knowledge_base_id: string; folder_id?: string; cursor: string; limit: number; tags?: string[] },
) {
  if (input.tags && !api.cfg.managementEnabled) throw new Failure("MANAGEMENT_DISABLED", "未开启标签扩展。");
  const data = await api.post("get_knowledge_list", input);
  checkBase(data, input.knowledge_base_id);
  return {
    ...page(data, input.cursor),
    knowledge_list: records(data.knowledge_list).map((item) =>
      entry(item, input.knowledge_base_id, !!input.tags),
    ),
    current_path:
      data.current_path === undefined
        ? undefined
        : records(data.current_path).map((item, index) => {
            // The live breadcrumb encodes the root's absent parent as "".
            // Never extend this exception to children or directory entries.
            const root =
              index === 0 && item.folder_id === input.knowledge_base_id && item.parent_folder_id === "";
            const folder = entry(
              root ? { ...item, parent_folder_id: undefined } : item,
              input.knowledge_base_id,
            );
            if (folder.kind !== "folder") invalid();
            return folder;
          }),
  };
}

export function mediaInfo(data: Fields, media_id: string) {
  const type = data.media_type;
  checkEcho(data.media_id, media_id);
  if (data.kb_id !== undefined && data.knowledge_base_id !== undefined)
    checkEcho(data.kb_id, identifier(data.knowledge_base_id));
  if (typeof type !== "number" || !Number.isInteger(type)) invalid();
  const note_id = type === 11 ? identifier(record(data.notebook_ext_info).notebook_id) : undefined;
  return {
    media_id,
    media_type: type,
    note_id,
    knowledge_base_id: optionalId(data.knowledge_base_id ?? data.kb_id),
    parent_folder_id: optionalId(data.parent_folder_id),
    type_name: typeName(type),
    ...metadata(data, [
      "title",
      "file_name",
      "file_size",
      "duration",
      "create_time",
      "modify_time",
      "summary",
      "status",
      "content_type",
    ]),
  };
}
export async function media(api: Api, { media_id }: { media_id: string }) {
  return mediaInfo(await api.post("get_media_info", { media_id }), media_id);
}

export const knowledge = {
  ima_search_knowledge_bases: tool(
    "搜索可见知识库，省略关键词列出可见库。可见不代表可添加。",
    z.strictObject({
      query: z.string().trim().max(512).default("").describe("库名关键词，默认空串"),
      knowledge_base_id: baseId.optional().describe("管理扩展可按库 ID 查角色，需留空 query"),
      cursor,
      limit: limit(20),
    }),
    async (api, input) => {
      if (input.knowledge_base_id && (!api.cfg.managementEnabled || input.query))
        throw new Failure(
          input.query ? "INVALID_INPUT" : "MANAGEMENT_DISABLED",
          "按 ID 查角色需要启用管理扩展并留空检索词。",
        );
      const data = await api.post("search_knowledge_base", input);
      const info_list = records(data.info_list).map(base);
      if (input.knowledge_base_id && info_list.some((row) => row.id !== input.knowledge_base_id))
        throw new Failure("IDENTITY_CONFLICT", "返回了非目标知识库。");
      return { ...page(data, input.cursor), info_list };
    },
  ),
  ima_get_knowledge_bases: tool(
    "按 1 到 20 个不重复的知识库 ID 批量查询详情。",
    z.strictObject({
      ids: z
        .array(baseId)
        .min(1)
        .max(20)
        .refine((ids) => new Set(ids).size === ids.length)
        .describe("唯一知识库 ID 数组"),
    }),
    bases,
  ),
  ima_list_addable_bases: tool(
    "仅查询上游允许添加内容的知识库。",
    z.strictObject({
      cursor,
      limit: limit(50),
    }),
    addable,
  ),
  ima_list_knowledge: tool(
    "浏览知识库根目录或子目录，返回媒体、文件夹与路径。",
    z.strictObject({
      knowledge_base_id: baseId,
      folder_id: folderId.optional(),
      tags: z
        .array(z.string().trim().min(1).max(50))
        .min(1)
        .max(10)
        .optional()
        .describe("可选标签名列表，需启用管理扩展"),
      cursor,
      limit: limit(50),
    }),
    directory,
  ),
  ima_search_knowledge: tool(
    "在指定库内检索，保留命中片段和父目录。片段不能作为全文。pagination=not_provided 时停止翻页，结果可能不完整。",
    z.strictObject({
      knowledge_base_id: baseId,
      query,
      cursor,
    }),
    async (api, input) => {
      const data = await api.post("search_knowledge", input);
      checkBase(data, input.knowledge_base_id);
      // Some search responses contain hits but no evidence of page boundaries.
      const pagination =
        !Object.hasOwn(data, "is_end") && !Object.hasOwn(data, "next_cursor")
          ? { pagination: "not_provided" }
          : page(data, input.cursor);
      return {
        ...pagination,
        info_list: records(data.info_list).map((item) => entry(item, input.knowledge_base_id)),
      };
    },
  ),
  ima_get_media_info: tool(
    "返回媒体类型、可用元数据及笔记 ID，省略下载链接和授权字段。",
    z.strictObject({
      media_id: mediaId,
    }),
    media,
  ),
  ima_read_knowledge_note: tool(
    "仅对类型 11 的知识库笔记按码点分段读取纯文本。结构化内容请用返回的 note_id 读取。",
    z.strictObject({
      media_id: mediaId,
      ...segment,
      revision,
    }),
    async (api, input) => {
      const info = await media(api, input);
      if (!info.note_id)
        throw new Failure(
          "UNSUPPORTED_MEDIA",
          info.type_name + " 无法在此读取全文，请使用 ima 客户端。",
          info,
        );
      return { ...info, ...(await readNote(api, { ...input, note_id: info.note_id })) };
    },
  ),
};
