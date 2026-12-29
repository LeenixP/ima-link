import * as z from "zod";
import { type Api, Failure, type Fields } from "./http.js";
import { baseId, findPage, folderId, id, notebookId, noteId, tool } from "./fields.js";
import { addable, bases, directory, media } from "./knowledge.js";
import { listNotes, plaintext } from "./notes.js";

const content = z
  .string()
  .max(256000)
  .refine((s) => s.trim().length > 0)
  .describe("非空 Markdown 正文，标题可用一级标题");
const noteHelp = "用 ima_get_note 核对正文、ima_list_notes 核对笔记本。没有 ID 时先搜索标题。请勿自动补写。";
const linkHelp =
  "用 ima_list_knowledge 核对目标目录，再用 ima_get_media_info 核对关联的笔记 ID。请勿重新新建笔记。";
const verified = { status: "verified" };

function partial(reason: string) {
  return { status: "partial_success", reason };
}
function uncertain(reason: string) {
  return { status: "accepted_unverified", reason };
}

// A receipt and its read-back have different failure semantics. Never resubmit.
async function submit(
  api: Api,
  endpoint: "import_doc" | "append_doc" | "add_knowledge",
  body: Fields,
  known: Fields,
  check: (receiptId: string) => Promise<Fields>,
) {
  const link = endpoint === "add_knowledge";
  const recovery = link ? linkHelp : noteHelp;
  const key = link ? "media_id" : "note_id";
  let receipt: Fields;
  try {
    receipt = await api.post(endpoint, body);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    throw new Failure(error.code, error.message, {
      ...error.details,
      ...known,
      recovery,
      status: error.code === "WRITE_OUTCOME_UNKNOWN" ? "unknown" : "failed",
    });
  }
  const parsed = id.safeParse(receipt[key]);
  if (!parsed.success) return { ...known, recovery, ...uncertain("回执缺少有效 ID") };
  const result = { ...known, [key]: parsed.data };
  const expected = { ...known };
  if (link) {
    expected.folder_id = known.folder_id ?? known.knowledge_base_id;
    expected.parent_folder_id = expected.folder_id;
    expected.media_type = 11;
  }
  for (const [field, value] of Object.entries(expected)) {
    if (value !== undefined && receipt[field] !== undefined && receipt[field] !== value)
      return { ...result, ...known, receipt_id: parsed.data, recovery, ...partial("回执与目标不符") };
  }
  try {
    const evidence = await check(parsed.data);
    return evidence.status === "verified" ? { ...result, ...evidence } : { ...result, ...evidence, recovery };
  } catch (error) {
    const conflict = error instanceof Failure && error.code === "IDENTITY_CONFLICT";
    return {
      ...result,
      recovery,
      ...(conflict ? partial(error.message) : uncertain("已受理，回读未完成")),
      reason_code: error instanceof Failure ? error.code : "READ_FAILED",
    };
  }
}

function normalize(s: string) {
  return s.replaceAll("\r\n", "\n");
}
function matches(actual: string, markdown: string) {
  // Plaintext has no guaranteed lossless Markdown representation. Only accept
  // exact text or the common ATX heading conversion, never a substring.
  const text = normalize(markdown).trim();
  const plain = /^(?: {0,3}(?:```|~~~)| {4}|\t)/m.test(markdown)
    ? text
    : text.replace(/^#{1,6}[ \t]+/gm, "").trim();
  const observed = normalize(actual).trim();
  return observed.length > 0 && (observed === text || observed === plain);
}

async function create(api: Api, input: { content: string; folder_id?: string }) {
  const { folder_id } = input;
  return submit(api, "import_doc", { content_format: 1, ...input }, { folder_id }, async (note_id) => {
    const after = await plaintext(api, note_id);
    if (folder_id) {
      let conflict = false;
      const found = await findPage(
        (cursor) => listNotes(api, { folder_id, cursor, limit: 20 }),
        (page) => {
          const items = page.note_book_list.filter((n) => n.note_id === note_id);
          conflict = items.some((n) => n.folder_id !== undefined && n.folder_id !== folder_id);
          return items.length > 0;
        },
      );
      if (conflict) return partial("笔记本位置冲突");
      if (!found) return uncertain("目标笔记本中未查到新笔记");
    }
    return matches(after, input.content) ? verified : uncertain("纯文本与提交的 Markdown 无法完全比对");
  });
}

async function append(api: Api, { note_id, content }: { note_id: string; content: string }) {
  const before = normalize(await plaintext(api, note_id));
  return submit(api, "append_doc", { note_id, content, content_format: 1 }, { note_id }, async () => {
    const after = normalize(await plaintext(api, note_id));
    if (!after.startsWith(before)) return partial("原有正文发生变化");
    return matches(after.slice(before.length), content) ? verified : uncertain("无法证实新增段落");
  });
}

type Target = { knowledge_base_id: string; folder_id?: string };
type Listing = Awaited<ReturnType<typeof directory>>;
function location(page: Listing, target: Target) {
  const root = target.knowledge_base_id;
  const parent = target.folder_id ?? root;
  if (!page.current_path) return undefined;
  const path = page.current_path;
  if (path.length === 0) return parent === root ? [root] : undefined;
  const ids = path.map((p) => p.folder_id);
  if (
    ids[0] !== root ||
    ids.at(-1) !== parent ||
    new Set(ids).size !== ids.length ||
    path.some((p, i) => i > 0 && p.parent_folder_id !== undefined && p.parent_folder_id !== ids[i - 1])
  )
    return undefined;
  return ids;
}

function titleEvidence(expected: string, observed: string) {
  if (observed === expected) return undefined;
  const text = observed.trim().normalize();
  const prefix = text.replace(/(?:\.{2,3}|…)$/, "");
  if (
    !text ||
    text === expected.normalize() ||
    (prefix !== text && expected.startsWith(prefix)) ||
    (text.startsWith(expected) && /^_\d{12}_\d+\.?$/.test(text.slice(expected.length)))
  )
    return uncertain("目录标题为空或可能经过转换，无法确认完整标题");
  return partial("目录标题与提交标题冲突");
}

async function link(api: Api, input: Target & { note_id: string; title: string }) {
  const { knowledge_base_id, folder_id, note_id, title } = input;
  const target = { knowledge_base_id, folder_id };
  const denied = () =>
    new Failure("BASE_NOT_ALLOWED", "未确认目标库的挂库权限或目录归属。", { note_id, ...target });
  if (!api.cfg.allowed.has(knowledge_base_id)) throw denied();
  const allowed = await findPage(
    (cursor) => addable(api, { cursor, limit: 50 }),
    (page) => page.addable_knowledge_base_list.some((b) => b.id === knowledge_base_id),
  );
  if (!allowed || !(await bases(api, { ids: [knowledge_base_id] })).infos.length) throw denied();
  const list = (cursor: string) => directory(api, { ...target, cursor, limit: 50 });
  const path = location(await list(""), target);
  if (!path) throw denied();
  return submit(
    api,
    "add_knowledge",
    { media_type: 11, note_info: { content_id: note_id }, title, ...target },
    { note_id, ...target },
    async (media_id) => {
      const info = await media(api, { media_id });
      if (info.note_id !== note_id) return partial("媒体与笔记 ID 不匹配");
      if (
        (info.knowledge_base_id !== undefined && info.knowledge_base_id !== knowledge_base_id) ||
        (info.parent_folder_id !== undefined && info.parent_folder_id !== (folder_id ?? knowledge_base_id))
      )
        return partial("媒体归属与目标位置冲突");
      let issue: ReturnType<typeof titleEvidence>;
      const found = await findPage(list, (page) => {
        if (!page.current_path) {
          issue = uncertain("目录缺少路径信息");
          return true;
        }
        const current = location(page, target);
        if (!current || JSON.stringify(current) !== JSON.stringify(path)) {
          issue = partial("目录路径与挂库目标冲突");
          return true;
        }
        let matched = false;
        for (const item of page.knowledge_list) {
          if (item.kind !== "media" || item.media_id !== media_id) continue;
          matched = true;
          if (
            (item.parent_folder_id !== undefined &&
              item.parent_folder_id !== (folder_id ?? knowledge_base_id)) ||
            (item.media_type !== undefined && item.media_type !== 11)
          ) {
            issue = partial("父目录或媒体类型冲突");
            return true;
          }
          const titleIssue = titleEvidence(title, item.title);
          if (titleIssue?.status === "partial_success") {
            issue = titleIssue;
            return true;
          }
          issue ??= titleIssue;
          if (item.parent_folder_id === undefined) issue ??= uncertain("未返回条目的父目录");
        }
        return matched;
      });
      if (issue) return issue;
      return found ? { ...verified, path } : uncertain("目录内尚未查到返回的媒体 ID");
    },
  );
}

export const writes = {
  ima_create_note: tool(
    "仅新建一篇 Markdown 笔记，不自动追加或挂库。仅限用户明确要求。",
    z.strictObject({
      content,
      folder_id: notebookId.optional(),
    }),
    create,
    true,
  ),
  ima_append_note: tool(
    "向已确认 ID 的笔记末尾追加 Markdown，重复提交将重复追加。",
    z.strictObject({
      note_id: noteId,
      content,
    }),
    append,
    true,
  ),
  ima_add_note_to_knowledge: tool(
    "仅将已有笔记关联到明确授权的知识库，可能向其他成员公开。需单独确认共享。",
    z.strictObject({
      note_id: noteId,
      title: z.string().trim().min(1).max(512).describe("知识库条目标题"),
      knowledge_base_id: baseId,
      folder_id: folderId.optional(),
    }),
    link,
    true,
  ),
};
