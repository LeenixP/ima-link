import * as z from "zod";
import { baseId, folderId, identifier, notebookId, query, records, string, tool } from "./fields.js";
import { typeName } from "./formats.js";
import { type Api, Failure, type Fields } from "./http.js";
import { knowledge } from "./knowledge.js";
import { notes } from "./notes.js";

const scanLimit = 2000;
const shared = {
  folder_id: folderId.optional().describe("知识库起点目录，须限定一个知识库。max_depth 为 1 时仅查直属条目"),
  max_depth: z
    .int()
    .min(1)
    .max(12)
    .default(5)
    .describe("目录最大层数，起点直属条目为第 1 层，默认 5，最多 12"),
  max_pages: z
    .int()
    .min(1)
    .max(30)
    .default(10)
    .describe("全局最多请求页数，含可见库列表、目录及失败页。默认 10，最多 30"),
  max_results: z
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("本次匹配与待核对条目合计上限，默认 50，最多 200"),
  offset: z
    .int()
    .min(0)
    .max(scanLimit)
    .default(0)
    .describe("按相同参数重新扫描后跳过的条数。使用 next_offset，数据变化时可能漂移"),
  media_types: z
    .array(z.int().min(0).max(2147483647))
    .min(1)
    .max(32)
    .optional()
    .describe("本地按媒体类型筛选，个人笔记按 11、目录按 99 归类，支持未知数值"),
  time_field: z
    .enum(["create_time", "modify_time"])
    .default("modify_time")
    .describe("本地时间筛选及最近排序字段，默认修改时间"),
  from_ms: z.int().min(0).optional().describe("时间下界，含该 Unix 毫秒"),
  before_ms: z.int().min(1).optional().describe("时间上界，不含该 Unix 毫秒"),
  max_details: z
    .int()
    .min(0)
    .max(10)
    .optional()
    .describe("额外媒体详情请求上限。优先补筛选缺失字段，默认最多 5 个媒体 ID。显式指定还可补类型及笔记 ID"),
};

function validRange(input: { from_ms?: number; before_ms?: number }) {
  return input.from_ms === undefined || input.before_ms === undefined || input.from_ms < input.before_ms;
}

const treeSchema = z.strictObject({ knowledge_base_id: baseId, ...shared }).refine(validRange);
const searchSchema = z
  .strictObject({
    scope: z
      .enum(["all", "notes", "knowledge"])
      .default("all")
      .describe("all 联合检索，notes 仅个人笔记，knowledge 仅知识库"),
    query: query.optional().describe("检索词。省略时列举笔记、递归浏览知识库，再按已读条目时间倒序返回"),
    field: z
      .enum(["title", "content", "both"])
      .default("both")
      .describe("个人笔记按标题、正文或二者检索。知识库命中依据单独标注"),
    notebook_id: notebookId.optional().describe("只限制个人笔记的笔记本 ID，检索时按返回元数据过滤"),
    knowledge_base_ids: z
      .array(baseId)
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional()
      .describe("只限制知识库部分，1 到 20 个唯一 ID，省略则分页发现可见库"),
    ...shared,
  })
  .refine(validRange)
  .refine(
    (input) =>
      (!input.folder_id || input.knowledge_base_ids?.length === 1) &&
      (input.scope !== "notes" || !input.knowledge_base_ids) &&
      (input.scope !== "knowledge" || !input.notebook_id),
  );

type Input = z.output<typeof searchSchema>;
type Folder = { folder_id: string; name?: string };
type Base = { knowledge_base_id: string; knowledge_base_name?: string };
type Source =
  | { tool: "ima_search_notes"; field: "title" | "content" }
  | { tool: "ima_list_notes" }
  | { tool: "ima_search_knowledge_bases" }
  | ({ tool: "ima_search_knowledge" } & Base)
  | ({ tool: "ima_list_knowledge"; path: Folder[] } & Base);
type Job = { source: Source; seen: Set<string>; cursor: string; start: number };
type Hit = Fields & { source: "notes" | "knowledge"; match_basis: string[] };
type Issue = {
  code: string;
  knowledge_base_id?: string;
  folder_id?: string;
  media_id?: string;
  note_id?: string;
  tool?: string;
};

function locationKey(item: Fields) {
  return JSON.stringify([item.kind, item.media_id ?? item.folder_id]);
}

function position({ source, cursor, start }: Job) {
  return {
    tool: source.tool,
    knowledge_base_id: "knowledge_base_id" in source ? source.knowledge_base_id : undefined,
    folder_id: "path" in source ? source.path.at(-1)?.folder_id : undefined,
    field: "field" in source ? source.field : undefined,
    ...(source.tool === "ima_search_notes" ? { start } : { cursor }),
  };
}

function time(value: unknown) {
  const number = typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

function basis(item: Fields, query: string) {
  const reasons = [];
  const title = string(item.title ?? item.name);
  if (title.toLowerCase().includes(query.toLowerCase())) reasons.push("title_contains");
  if (typeof item.highlight_content === "string" && item.highlight_content.trim())
    reasons.push("highlight_content");
  return reasons.length ? reasons : ["knowledge_search_unspecified"];
}

function partial(error: unknown) {
  if (
    !(error instanceof Failure) ||
    ["CANCELLED", "AUTH_FAILED", "NOT_CONFIGURED", "RATE_LIMITED", "INVALID_INPUT"].includes(error.code)
  )
    throw error;
  return error.code;
}

// Each turn reads one page. Long note or folder cursors rejoin the tail of
// the same queue so no individual source owns the entire request budget.
async function fetchPage(api: Api, input: Input, { source, cursor, start }: Job) {
  switch (source.tool) {
    case "ima_search_notes":
      return notes.ima_search_notes.run(api, {
        query: input.query,
        field: source.field,
        start,
        end: start + 20,
      });
    case "ima_list_notes":
      return notes.ima_list_notes.run(api, {
        folder_id: input.notebook_id,
        cursor,
        limit: 20,
        sort_type: input.time_field === "modify_time" ? 0 : 1,
      });
    case "ima_search_knowledge_bases":
      return knowledge.ima_search_knowledge_bases.run(api, { cursor, limit: 20 });
    case "ima_search_knowledge":
      return knowledge.ima_search_knowledge.run(api, {
        knowledge_base_id: source.knowledge_base_id,
        query: input.query,
        cursor,
      });
    case "ima_list_knowledge": {
      const folder_id = source.path.at(-1)?.folder_id;
      return knowledge.ima_list_knowledge.run(api, {
        knowledge_base_id: source.knowledge_base_id,
        folder_id: folder_id === source.knowledge_base_id ? undefined : folder_id,
        cursor,
        limit: 50,
      });
    }
  }
}

function filtered(hit: Hit, input: Input, folders: Set<string>, incomplete: boolean) {
  const missing = [];
  if (input.media_types) {
    const type = hit.kind === "note" ? 11 : hit.kind === "folder" ? 99 : hit.media_type;
    if (typeof type !== "number") missing.push("media_type");
    else if (!input.media_types.includes(type)) return;
  }
  if (input.from_ms !== undefined || input.before_ms !== undefined) {
    const timestamp = time(hit[input.time_field]);
    if (timestamp === undefined) missing.push(input.time_field);
    else if (
      (input.from_ms !== undefined && timestamp < input.from_ms) ||
      (input.before_ms !== undefined && timestamp >= input.before_ms)
    )
      return;
  }
  if (input.notebook_id && hit.source === "notes") {
    if (hit.folder_id === undefined) {
      if (input.query) missing.push("folder_id");
    } else if (hit.folder_id !== input.notebook_id) return;
  }
  if (input.folder_id && hit.source === "knowledge" && input.query) {
    const parent = hit.parent_folder_id ?? hit.listed_folder_id;
    if (typeof parent !== "string") missing.push("parent_folder_id");
    else if (!folders.has(parent)) {
      if (incomplete && input.max_depth > 1) missing.push("folder_membership");
      else return;
    }
  }
  return missing;
}

function conflicts(hit: Fields, info: Fields) {
  return ["media_id", "knowledge_base_id", "parent_folder_id", "media_type", "note_id", "folder_id"].some(
    (key) => info[key] !== undefined && hit[key] !== undefined && info[key] !== hit[key],
  );
}

function supplement(hit: Hit, info: Fields, source: "ima_list_knowledge" | "ima_get_media_info") {
  if (conflicts(hit, info)) return "IDENTITY_CONFLICT";
  if (hit.listed_folder_id && info.parent_folder_id && hit.listed_folder_id !== info.parent_folder_id)
    return "IDENTITY_CONFLICT";
  // Keep the listed location separate from the parent echoed by search/detail.
  const keys =
    source === "ima_list_knowledge" ? ["media_type"] : ["parent_folder_id", "media_type", "note_id"];
  for (const key of keys) if (hit[key] === undefined && info[key] !== undefined) hit[key] = info[key];
  for (const key of ["create_time", "modify_time"])
    if (time(hit[key]) === undefined && time(info[key]) !== undefined) hit[key] = info[key];
  hit.metadata_source = source;
}

// get_media_info takes only a media ID. Share the sanitized reply for this
// request, but never reuse the identity decision across bases or directories.
async function loadDetails(api: Api, required: Set<string>, optional: Set<string>, limit: number) {
  const replies = new Map<string, Fields | string>();
  for (const media_id of [...required, ...optional]) {
    if (replies.size >= limit) break;
    if (replies.has(media_id)) continue;
    try {
      replies.set(media_id, await knowledge.ima_get_media_info.run(api, { media_id }));
    } catch (error) {
      replies.set(media_id, partial(error));
    }
  }
  return replies;
}

async function retrieve(api: Api, input: Input, tree = false) {
  const queue: Job[] = [];
  const pages: Fields[] = [];
  const issues: Issue[] = [];
  const limits = new Set<string>();
  const hits = new Map<string, Hit>();
  const bases = new Set<string>();
  const directories = new Set<string>();
  const folders = new Set<string>();
  const conflictingFolders = new Set<string>();
  // A subtree filter always refers to exactly one base. Multiple observed
  // locations for the same ID cannot prove a unique parent.
  const locations = new Map<string, { path: Folder[]; item: Fields } | null>();
  let scanned = 0,
    duplicates = 0,
    examined = 0;

  function enqueue(source: Source) {
    queue.push({ source, seen: new Set(), cursor: "", start: 0 });
  }
  function hasFolderConflict(hit: Hit) {
    if (!conflictingFolders.size || hit.source !== "knowledge") return false;
    const parent = hit.parent_folder_id ?? hit.listed_folder_id;
    return conflictingFolders.has(JSON.stringify([hit.knowledge_base_id, parent]));
  }
  function visit(base: Base, path: Folder[]) {
    const id = path.at(-1)?.folder_id;
    if (!id) return;
    const key = JSON.stringify([base.knowledge_base_id, id]);
    if (directories.has(key)) {
      issues.push({
        tool: "ima_list_knowledge",
        code: "REPEATED_FOLDER",
        knowledge_base_id: base.knowledge_base_id,
        folder_id: id,
      });
      return;
    }
    directories.add(key);
    folders.add(id);
    enqueue({ tool: "ima_list_knowledge", ...base, path });
  }
  function addBase(base: Base) {
    if (bases.has(base.knowledge_base_id)) return;
    bases.add(base.knowledge_base_id);
    if (input.query) enqueue({ tool: "ima_search_knowledge", ...base });
    if (!input.query) {
      visit(base, [
        {
          folder_id: input.folder_id ?? base.knowledge_base_id,
          name: input.folder_id ? undefined : base.knowledge_base_name,
        },
      ]);
    }
  }
  function flagConflict(hit: Hit, tool: Source["tool"]) {
    if (hit.source_error) return;
    const code = "IDENTITY_CONFLICT";
    hit.source_error = code;
    issues.push({
      tool,
      code,
      knowledge_base_id: typeof hit.knowledge_base_id === "string" ? hit.knowledge_base_id : undefined,
      media_id: typeof hit.media_id === "string" ? hit.media_id : undefined,
      note_id: typeof hit.note_id === "string" ? hit.note_id : undefined,
    });
  }
  function remember(hit: Hit, tool: Source["tool"]) {
    const key = JSON.stringify([
      hit.source,
      hit.knowledge_base_id,
      hit.kind,
      hit.note_id ?? hit.media_id ?? hit.folder_id,
      hit.listed_folder_id ?? hit.parent_folder_id,
    ]);
    const previous = hits.get(key);
    if (!previous) {
      hits.set(key, hit);
      return;
    }
    duplicates++;
    previous.match_basis = [...new Set([...previous.match_basis, ...hit.match_basis])];
    if (previous.source_error || conflicts(previous, hit)) {
      flagConflict(previous, tool);
      return;
    }
    for (const [key, value] of Object.entries(hit)) previous[key] ??= value;
  }

  function consume(source: Source, item: Fields) {
    if (source.tool === "ima_search_knowledge_bases") {
      addBase({ knowledge_base_id: identifier(item.id), knowledge_base_name: string(item.name) });
      return;
    }
    if (source.tool === "ima_list_notes" || source.tool === "ima_search_notes") {
      scanned++;
      remember(
        {
          ...item,
          source: "notes",
          kind: "note",
          match_basis: [source.tool === "ima_list_notes" ? "listed" : "note_" + source.field],
        },
        source.tool,
      );
      return;
    }
    const { knowledge_base_id, knowledge_base_name } = source;
    const base = { knowledge_base_id, knowledge_base_name };
    if (source.tool === "ima_search_knowledge") {
      scanned++;
      // A subtree listing is useful only once there is a keyword hit to locate.
      if (input.folder_id && input.max_depth > 1 && !directories.size)
        visit(base, [{ folder_id: input.folder_id }]);
      remember(
        { ...item, ...base, source: "knowledge", match_basis: basis(item, string(input.query)) },
        source.tool,
      );
      return;
    }
    const { path } = source;
    const parent = path.at(-1)?.folder_id;
    if (item.parent_folder_id !== undefined && item.parent_folder_id !== parent) {
      issues.push({ tool: source.tool, code: "PARENT_CONFLICT", knowledge_base_id, folder_id: parent });
      return;
    }
    if (item.kind === "folder") {
      const child = { folder_id: identifier(item.folder_id), name: string(item.name) };
      if (path.length < input.max_depth) visit(base, [...path, child]);
      else if (!input.query) limits.add("max_depth");
    }
    // A keyword search may borrow location and metadata from a matching ID.
    // A listed filename must never be promoted to a full-text hit.
    if (input.query) {
      const key = locationKey(item);
      const existing = locations.get(key);
      if (existing === undefined) locations.set(key, { path, item });
      else if (existing && (existing.path.at(-1)?.folder_id !== parent || conflicts(item, existing.item)))
        locations.set(key, null);
      return;
    }
    scanned++;
    remember(
      {
        ...item,
        ...base,
        source: "knowledge",
        path,
        depth: path.length,
        listed_folder_id: parent,
        match_basis: ["listed"],
      },
      source.tool,
    );
  }

  if (input.scope !== "knowledge" && (!input.media_types || input.media_types.includes(11))) {
    if (!input.query) enqueue({ tool: "ima_list_notes" });
    else
      for (const field of ["title", "content"] as const)
        if (input.field === "both" || input.field === field) enqueue({ tool: "ima_search_notes", field });
  }
  if (input.scope !== "notes") {
    if (input.folder_id) folders.add(input.folder_id);
    if (input.knowledge_base_ids) {
      for (const knowledge_base_id of input.knowledge_base_ids) addBase({ knowledge_base_id });
    } else enqueue({ tool: "ima_search_knowledge_bases" });
  }

  while (queue.length && pages.length < input.max_pages && examined < scanLimit) {
    const job = queue.shift();
    if (!job) break;
    const { source, cursor } = job;
    const context = position(job);
    const progress: Fields = { ...context };
    pages.push(progress);
    try {
      const data = await fetchPage(api, input, job);
      if (data.current_path !== undefined && source.tool === "ima_list_knowledge") {
        const path = records(data.current_path);
        const ids = path.map((item) => item.folder_id);
        const overlap = Math.min(ids.length, source.path.length);
        const expected = source.path.slice(-overlap);
        if (
          path.length &&
          (ids.at(-1) !== context.folder_id ||
            new Set(ids).size !== ids.length ||
            (ids.length > source.path.length && ids[0] !== source.knowledge_base_id) ||
            ids.slice(-overlap).some((id, i) => id !== expected[i]?.folder_id) ||
            path.some(
              (item, i) => i && item.parent_folder_id !== undefined && item.parent_folder_id !== ids[i - 1],
            ))
        )
          throw new Failure("IDENTITY_CONFLICT", "返回的目录与查询范围不一致。");
      }
      const rows = records(
        data.search_note_infos ?? data.note_book_list ?? data.knowledge_list ?? data.info_list,
      );
      progress.count = rows.length;
      progress.total_hit_num = data.total_hit_num;
      const count = Math.min(rows.length, scanLimit - examined);
      for (let i = 0; i < count; i++) {
        const row = rows[i];
        if (row) consume(source, row);
      }
      examined += count;
      if (count < rows.length) {
        limits.add("scan_limit");
        progress.processed = count;
      }
      if (data.pagination === "not_provided") {
        progress.pagination = "not_provided";
        limits.add("pagination_not_provided");
        continue;
      }
      progress.is_end = data.is_end;
      if (data.is_end) continue;
      if (source.tool === "ima_search_notes") {
        job.start = Number(data.next_start);
        progress.next_start = job.start;
      } else {
        job.seen.add(cursor);
        job.cursor = string(data.next_cursor);
        if (job.seen.has(job.cursor)) throw new Failure("INVALID_CURSOR", "检测到跨页游标循环。");
        progress.next_cursor = job.cursor;
      }
      queue.push(job);
    } catch (error) {
      const code = partial(error);
      if (source.tool === "ima_list_knowledge" && code === "IDENTITY_CONFLICT")
        conflictingFolders.add(JSON.stringify([source.knowledge_base_id, context.folder_id]));
      progress.error = code;
      issues.push({ ...context, code });
    }
  }
  if (queue.length && pages.length >= input.max_pages) limits.add("max_pages");
  if (queue.length && examined >= scanLimit) limits.add("scan_limit");
  const pagination_complete = !issues.length && !limits.size;
  const incompleteTree =
    queue.some((job) => job.source.tool === "ima_list_knowledge") ||
    issues.some((issue) => issue.tool === "ima_list_knowledge") ||
    pages.some((page) => page.tool === "ima_list_knowledge" && page.processed !== undefined);
  const matches: Hit[] = [],
    unknown: Hit[] = [];
  const required = new Set<string>();
  const optional = new Set<string>();
  const candidates: Hit[] = [];
  for (const hit of hits.values()) {
    if (input.folder_id && input.query && hit.source === "knowledge" && !hit.source_error) {
      const location = locations.get(locationKey(hit));
      if (location) {
        const parent = location.path.at(-1)?.folder_id;
        if (
          (hit.parent_folder_id !== undefined && hit.parent_folder_id !== parent) ||
          supplement(hit, location.item, "ima_list_knowledge")
        ) {
          flagConflict(hit, "ima_list_knowledge");
        } else {
          hit.path = location.path;
          hit.listed_folder_id = parent;
          hit.depth = location.path.length;
        }
      }
    }
    if (hasFolderConflict(hit)) hit.source_error = "IDENTITY_CONFLICT";
    const missing = filtered(hit, input, folders, incompleteTree);
    if (!missing) continue;
    candidates.push(hit);
    if (hit.kind !== "media" || hit.source_error || input.max_details === 0) continue;
    const id = string(hit.media_id);
    if (missing.some((key) => key !== "folder_membership")) required.add(id);
    else if (input.max_details && (hit.media_type === undefined || hit.media_type === 11)) optional.add(id);
  }
  const details = await loadDetails(api, required, optional, input.max_details ?? 5);
  for (const hit of candidates) {
    const reply = hit.kind === "media" ? details.get(string(hit.media_id)) : undefined;
    if (reply !== undefined && !hit.source_error) {
      const code = typeof reply === "string" ? reply : supplement(hit, reply, "ima_get_media_info");
      if (code) {
        issues.push({
          tool: "ima_get_media_info",
          code,
          knowledge_base_id: identifier(hit.knowledge_base_id),
          media_id: identifier(hit.media_id),
        });
        hit.detail_error = code;
      }
      if (hasFolderConflict(hit)) hit.source_error = "IDENTITY_CONFLICT";
    }
    if (typeof hit.media_type === "number") hit.type_name = typeName(hit.media_type);
    const remaining = filtered(hit, input, folders, incompleteTree);
    if (!remaining) continue;
    if (hit.detail_error === "IDENTITY_CONFLICT" || hit.source_error === "IDENTITY_CONFLICT")
      remaining.push("identity");
    if (remaining.length) unknown.push({ ...hit, missing_fields: remaining });
    else matches.push(hit);
  }

  if (tree) {
    const byDepth = (a: Hit, b: Hit) => Number(a.depth) - Number(b.depth);
    matches.sort(byDepth);
    unknown.sort(byDepth);
  } else if (!input.query) {
    const recent = (a: Hit, b: Hit) => (time(b[input.time_field]) ?? -1) - (time(a[input.time_field]) ?? -1);
    matches.sort(recent);
    unknown.sort(recent);
  }
  const { offset, max_results } = input;
  const end = offset + max_results;
  const items = matches.slice(offset, end);
  const unverified = unknown.slice(Math.max(0, offset - matches.length), Math.max(0, end - matches.length));
  const hasMore = end < matches.length + unknown.length;
  if (hasMore) limits.add("max_results");
  return {
    scope: input,
    order: tree ? "directory" : input.query ? "source_pages" : "time_desc",
    pages,
    pages_read: pages.length,
    pending_sources: queue.length,
    pending: queue.slice(0, 30).map(position),
    bases_discovered: bases.size,
    details_read: details.size,
    pagination_complete,
    permission_denied: issues.some((issue) => issue.code === "PERMISSION_DENIED"),
    issues: issues.slice(0, 50),
    issue_count: issues.length,
    scanned,
    duplicates,
    matched: matches.length,
    missing_metadata: unknown.length,
    total: pagination_complete && !unknown.length ? matches.length : null,
    truncated: !pagination_complete || hasMore || offset > 0,
    limits: [...limits],
    returned: items.length + unverified.length,
    items,
    unverified,
    next_offset: hasMore ? end : undefined,
  };
}

export const retrieval = {
  ima_search_all: tool(
    "联合检索个人笔记和指定或可见知识库。省略查询词获取已扫描页中的最近内容。match_basis 区分标题、正文、片段与未知依据，片段仅供定位。unverified 为身份冲突或缺少筛选证据的条目，total 为 null 表示总量未知。",
    searchSchema,
    (api, input) => retrieve(api, input),
  ),
  ima_get_tree: tool(
    "按层分页浏览指定库的目录树。items 用 path、depth 和 listed_folder_id 表达相对起点的层级，保留上游父目录字段。筛选不阻断子目录遍历，检查 limits 和 issues 判断范围。",
    treeSchema,
    (api, { knowledge_base_id, ...input }) =>
      retrieve(
        api,
        {
          ...input,
          scope: "knowledge",
          field: "both",
          knowledge_base_ids: [knowledge_base_id],
        },
        true,
      ),
  ),
};
