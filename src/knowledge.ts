import * as z from "zod";
import { type Api, type Fields, Failure, invalid, record } from "./http.js";
import {
  baseId,
  cursor,
  folderId,
  identifier,
  limit,
  mediaId,
  page,
  query,
  records,
  segment,
  string,
  tool,
} from "./fields.js";
import { readNote } from "./notes.js";

function alias(a: unknown, b: unknown) {
  const values = [a, b]
    .filter((v) => v !== undefined && v !== null)
    .map(string)
    .filter((s) => s.trim());
  if (new Set(values).size !== 1) invalid();
  return string(values[0]);
}
function base(item: Fields) {
  return { id: identifier(alias(item.id, item.kb_id)), name: alias(item.name, item.kb_name) };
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

function entry(item: Fields) {
  const type = item.media_type;
  if (type !== undefined && (typeof type !== "number" || !Number.isInteger(type))) invalid();
  const parent_folder_id = item.parent_folder_id ? identifier(item.parent_folder_id) : undefined;
  const highlight_content = item.highlight_content === undefined ? undefined : string(item.highlight_content);
  const common = { parent_folder_id, highlight_content, media_type: type };
  if (type === 99 || (item.folder_id && item.name && type === undefined)) {
    const folder_id = identifier(alias(item.folder_id, item.media_id));
    return { ...common, kind: "folder" as const, folder_id, name: alias(item.name, item.title) };
  }
  if (item.folder_id && item.name) invalid();
  return {
    ...common,
    kind: "media" as const,
    media_id: identifier(item.media_id),
    title: string(item.title),
  };
}

export async function directory(
  api: Api,
  input: { knowledge_base_id: string; folder_id?: string; cursor: string; limit: number },
) {
  const data = await api.post("get_knowledge_list", input);
  if (data.knowledge_base_id !== undefined && data.knowledge_base_id !== input.knowledge_base_id) invalid();
  return {
    ...page(data, input.cursor),
    knowledge_list: records(data.knowledge_list).map(entry),
    current_path:
      data.current_path === undefined
        ? undefined
        : records(data.current_path).map((item) => {
            const folder = entry(item);
            if (folder.kind !== "folder") invalid();
            return folder;
          }),
  };
}

export async function media(api: Api, { media_id }: { media_id: string }) {
  const data = await api.post("get_media_info", { media_id });
  const type = data.media_type;
  if (
    (data.media_id !== undefined && data.media_id !== media_id) ||
    typeof type !== "number" ||
    !Number.isInteger(type)
  )
    invalid();
  const note_id = type === 11 ? identifier(record(data.notebook_ext_info).notebook_id) : undefined;
  return {
    media_id,
    media_type: type,
    note_id,
    knowledge_base_id: data.knowledge_base_id === undefined ? undefined : identifier(data.knowledge_base_id),
    parent_folder_id: data.parent_folder_id === undefined ? undefined : identifier(data.parent_folder_id),
    type_name:
      type === 11 ? "笔记" : type === 1 ? "PDF" : type === 2 ? "网页" : type === 6 ? "微信文章" : "其他媒体",
  };
}

export const knowledge = {
  ima_search_knowledge_bases: tool(
    "搜索可见知识库，省略关键词列出可见库。可见不代表可添加。",
    z.strictObject({
      query: z.string().trim().max(512).default("").describe("库名关键词，默认空串"),
      cursor,
      limit: limit(20),
    }),
    async (api, input) => {
      const data = await api.post("search_knowledge_base", input);
      return { ...page(data, input.cursor), info_list: records(data.info_list).map(base) };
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
      // Some search responses contain hits but no evidence of page boundaries.
      const pagination =
        !Object.hasOwn(data, "is_end") && !Object.hasOwn(data, "next_cursor")
          ? { pagination: "not_provided" }
          : page(data, input.cursor);
      return { ...pagination, info_list: records(data.info_list).map(entry) };
    },
  ),
  ima_get_media_info: tool(
    "仅返回媒体类型及可用的笔记 ID，省略下载链接和授权字段。",
    z.strictObject({
      media_id: mediaId,
    }),
    media,
  ),
  ima_read_knowledge_note: tool(
    "仅对类型 11 的知识库笔记按码点分段读取纯文本。",
    z.strictObject({
      media_id: mediaId,
      ...segment,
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
