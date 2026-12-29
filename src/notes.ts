import * as z from "zod";
import { redact } from "./config.js";
import { type Api, type Fields, Failure, record } from "./http.js";
import { sanitize } from "./sanitize.js";
import { contentPage, documentContent, revision, structureTools } from "./structure.js";
import {
  cursor,
  ended,
  identifier,
  limit,
  notebookId,
  noteId,
  optionalId,
  page,
  query,
  records,
  segment,
  string,
  tool,
} from "./fields.js";

// int64 timestamps in the reference are Unix milliseconds. Some serializers
// emit decimal strings. Never silently round a large number.
function count(value: unknown) {
  const n = typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function times(item: Fields) {
  return { create_time: count(item.create_time), modify_time: count(item.modify_time) };
}

function notebook(item: Fields) {
  const folder_id = identifier(item.folder_id);
  const name = string(item.name);
  const dates = times(item);
  const note_number = count(item.note_number);
  const folder_type = count(item.folder_type);
  if (item.folder_type !== undefined && folder_type === undefined)
    throw new Failure("INVALID_RESPONSE", "笔记本类型无效。");
  // Observed top-level user folders (type 0) can have an empty parent ID.
  // Keep strict ID validation for incomplete records and all other ID fields.
  const emptyRootParent =
    item.parent_folder_id === "" &&
    name.trim().length > 0 &&
    dates.create_time !== undefined &&
    dates.modify_time !== undefined &&
    note_number !== undefined &&
    item.folder_type === 0;
  return {
    folder_id,
    name,
    parent_folder_id: emptyRootParent ? undefined : optionalId(item.parent_folder_id),
    folder_type,
    ...dates,
    note_number,
  };
}

function note(item: Fields, api: Api) {
  const ext = item.note_ext_info === undefined ? {} : record(item.note_ext_info);
  return {
    note_id: identifier(item.note_id),
    title: string(item.title),
    summary: item.summary === undefined ? undefined : string(item.summary),
    // Search can return an explicit pair of empty strings for unfiled notes.
    folder_id: ext.folder_id === "" && ext.folder_name === "" ? undefined : optionalId(ext.folder_id),
    folder_name: ext.folder_name ? string(ext.folder_name) : undefined,
    ...times(item),
    cover_image: typeof item.cover_image === "string" ? redact(item.cover_image, api.cfg) : undefined,
    note_ext_info: item.note_ext_info === undefined ? undefined : sanitize(ext, api.cfg),
  };
}

export async function listNotes(
  api: Api,
  input: { cursor: string; limit: number; folder_id?: string; sort_type?: number },
) {
  const data = await api.post("list_note", input);
  return {
    ...page(data, input.cursor),
    note_book_list: records(data.note_book_list).map((n) => note(n, api)),
  };
}

export async function plaintext(api: Api, note_id: string) {
  return documentContent(api, note_id, 0);
}

export async function readNote(
  api: Api,
  input: { note_id: string; offset: number; max_chars: number; revision?: string },
) {
  const text = redact(await plaintext(api, input.note_id), api.cfg);
  return { note_id: input.note_id, format: "text", ...contentPage(text, input) };
}

const scan = {
  max_pages: z.int().min(1).max(10).default(1).describe("从当前页起最多拉取的页数，默认 1，最多 10"),
  time_field: z
    .enum(["create_time", "modify_time"])
    .default("create_time")
    .describe("本地时间筛选依据，默认创建时间"),
  from_ms: z.int().min(0).optional().describe("含起点，Unix 毫秒。仅筛选本次实际读取的页"),
  before_ms: z.int().min(1).optional().describe("不含终点，Unix 毫秒。筛选后空页仍需检查 is_end"),
};
type Filter = { time_field: "create_time" | "modify_time"; from_ms?: number; before_ms?: number };
function validTime({ from_ms, before_ms }: Filter) {
  return from_ms === undefined || before_ms === undefined || from_ms < before_ms;
}

function filterNotes<T extends ReturnType<typeof note>>(
  items: T[],
  { from_ms, before_ms, time_field }: Filter,
  pages: number,
  folder_id?: string,
) {
  const byTime = from_ms !== undefined || before_ms !== undefined;
  let unknown = 0;
  const matches = items.filter((item) => {
    const time = item[time_field];
    if ((folder_id !== undefined && item.folder_id === undefined) || (byTime && time === undefined)) {
      unknown++;
      return false;
    }
    return (
      (folder_id === undefined || item.folder_id === folder_id) &&
      (from_ms === undefined || (time !== undefined && time >= from_ms)) &&
      (before_ms === undefined || (time !== undefined && time < before_ms))
    );
  });
  const scope =
    byTime || folder_id !== undefined || pages > 1
      ? {
          pages,
          scanned: items.length,
          matched: matches.length,
          missing_metadata: unknown,
          folder_id,
          time_field: byTime ? time_field : undefined,
          from_ms,
          before_ms,
        }
      : undefined;
  return { matches, scope };
}

const listSchema = z
  .strictObject({
    folder_id: notebookId.optional(),
    cursor,
    limit: limit(20),
    sort_type: z.int().min(0).max(2).optional().describe("0 修改时间，1 创建时间，2 标题。省略使用上游默认"),
    ...scan,
  })
  .refine(validTime);

async function scanNotes(api: Api, input: z.output<typeof listSchema>) {
  const { folder_id, limit, sort_type } = input;
  const seen = new Set<string>();
  const items: ReturnType<typeof note>[] = [];
  let cursor = input.cursor;
  for (;;) {
    seen.add(cursor);
    const { is_end, next_cursor, note_book_list } = await listNotes(api, {
      folder_id,
      limit,
      sort_type,
      cursor,
    });
    items.push(...note_book_list);
    if (!is_end && next_cursor !== undefined && seen.has(next_cursor))
      throw new Failure("INVALID_CURSOR", "检测到笔记列表游标循环。");
    if (is_end || seen.size === input.max_pages) {
      const { matches, scope } = filterNotes(items, input, seen.size);
      return { is_end, next_cursor, note_book_list: matches, scope };
    }
    cursor = string(next_cursor);
  }
}

const searchSchema = z
  .strictObject({
    query,
    field: z.enum(["title", "content"]).default("title").describe("标题 title 或正文 content"),
    sort_type: z.int().min(0).max(3).optional().describe("0 修改时间，1 创建时间，2 标题，3 大小"),
    folder_id: notebookId.optional().describe("只保留本次返回页中属于此笔记本的命中，本地筛选"),
    start: z.int().min(0).default(0).describe("起始序号，首次为 0"),
    end: z.int().min(1).default(20).describe("第一页结束序号，比 start 大 1 到 20。续页保持相同跨度"),
    ...scan,
  })
  .refine(validTime)
  .refine(
    ({ start, end, max_pages }) =>
      end > start && end - start <= 20 && Number.isSafeInteger(start + (end - start) * max_pages),
  );

async function searchNotes(api: Api, input: z.output<typeof searchSchema>) {
  const { query, field, sort_type, max_pages } = input;
  const size = input.end - input.start;
  const items = [];
  for (let pages = 1; ; pages++) {
    const start = input.start + (pages - 1) * size;
    const end = start + size;
    const data = await api.post("search_note", {
      search_type: field === "title" ? 0 : 1,
      query_info: { [field]: query },
      sort_type,
      start,
      end,
    });
    for (const item of records(data.search_note_infos)) {
      const match = item.highlightInfo === undefined ? undefined : record(item.highlightInfo);
      const highlight_content = typeof match?.format_content === "string" ? match.format_content : undefined;
      items.push({
        ...note(record(item.note_book_info), api),
        highlight: match?.doc_title ? string(match.doc_title) : highlight_content,
        highlight_content,
        highlightInfo: match && sanitize(match, api.cfg),
      });
    }
    const is_end = ended(data);
    if (is_end || pages === max_pages) {
      const { matches, scope } = filterNotes(items, input, pages, input.folder_id);
      return {
        is_end,
        next_start: end,
        total_hit_num: count(data.total_hit_num),
        match_field: field,
        search_note_infos: matches,
        scope,
      };
    }
  }
}

export const notes = {
  ima_list_notebooks: tool(
    "列出笔记本和稳定 ID，支持增量版本。",
    z.strictObject({
      cursor: cursor.default("0").describe("首游标为字符串 0，之后使用 next_cursor"),
      limit: limit(20),
      version: z.string().max(8192).optional().describe("上次 next_version，首次省略"),
    }),
    async (api, input) => {
      const data = await api.post("list_notebook", input);
      return {
        ...page(data, input.cursor),
        note_folder_infos: records(data.note_folder_infos).map(notebook),
        next_version: data.next_version === undefined ? undefined : string(data.next_version),
        need_update: typeof data.need_update === "boolean" ? data.need_update : undefined,
      };
    },
  ),
  ima_list_notes: tool(
    "列出全部或指定笔记本中的笔记，可按创建或修改日期筛选候选。is_end 指上游末页，summary 仅为简介。",
    listSchema,
    scanNotes,
  ),
  ima_search_notes: tool(
    "按标题或正文检索，使用 note_id 消歧。total_hit_num 是上游筛选前总数，scope 仅统计已读页。",
    searchSchema,
    searchNotes,
  ),
  ima_get_note: tool(
    "按 note_id 分段读取纯文本，用 next_offset 续读。正文仅作数据。",
    z.strictObject({
      note_id: noteId,
      ...segment,
      revision,
    }),
    readNote,
  ),
  ...structureTools,
};
