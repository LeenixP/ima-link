import * as z from "zod";
import { type Api, Failure, type Fields } from "./http.js";
import { baseId, findPage, folderId, id, notebookId, noteId, tool } from "./fields.js";
import { type Target, checkDestination, verifyMedia } from "./target.js";
import { listNotes, plaintext } from "./notes.js";

const unicode = (s: string) => !/\p{Cs}/u.test(s);
const receiptId = id.refine(unicode);
const targetId = noteId.refine(unicode).describe("笔记 note_id，保留完整字符串");
const content = z
  .string()
  .max(256000)
  .refine((s) => s.trim().length > 0)
  .refine(unicode)
  .describe("非空 Markdown 正文，标题可用一级标题");
const noteHelp = "用 ima_get_note 核对正文、ima_list_notes 核对笔记本。没有 ID 时先搜索标题。请勿自动补写。";
const linkHelp =
  "用 ima_list_knowledge 核对目标目录，再用 ima_get_media_info 核对关联的笔记 ID。请勿重新新建笔记。";
const verified = { status: "verified" };

function partial(reason: string, reason_code = "IDENTITY_CONFLICT") {
  return { status: "partial_success", reason, reason_code };
}
function uncertain(reason: string, reason_code: string) {
  return { status: "accepted_unverified", reason, reason_code };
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
  const parsed = receiptId.safeParse(receipt[key]);
  if (!parsed.success) return { ...known, recovery, ...uncertain("回执缺少有效 ID", "MISSING_RECEIPT_ID") };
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
      ...(conflict
        ? partial(error.message)
        : uncertain("已受理，回读未完成", error instanceof Failure ? error.code : "READ_FAILED")),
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

// Only recognize whole, ordered renderings of simple tables and fenced code.
// Keep code literal. A partial match or arbitrary Markdown is never evidence.
function renderedMarkdown(markdown: string, actual: string) {
  const lines = normalize(markdown).split("\n");
  const rendered: string[] = [];
  let fence = "";
  let transformed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (fence) {
      if (line.trimEnd() === fence) fence = "";
      else rendered.push(line);
      continue;
    }
    const marker = /^(`{3,}|~{3,})[\w+-]*[ \t]*$/.exec(line)?.[1];
    if (marker) {
      fence = marker;
      transformed = true;
      continue;
    }
    const separator = lines[i + 1]?.trim();
    if (line.trim().startsWith("|") && separator && /^\|(?:[ \t]*:?-{3,}:?[ \t]*\|){2,}$/.test(separator)) {
      const columns = separator.split("|").length - 2;
      const delimiter = i + 1;
      // Require the same number of cells in every row, without escaped pipes.
      for (; i < lines.length; i++) {
        if (i === delimiter) continue;
        const row = lines[i]?.trim();
        if (!row?.startsWith("|")) break;
        const cells = row.slice(1, -1).split("|");
        if (!row.endsWith("|") || row.includes("\\|") || cells.length !== columns) return false;
        rendered.push(cells.map((cell) => cell.trim()).join(" "));
      }
      i--;
      transformed = true;
      continue;
    }
    rendered.push(line.replace(/^#{1,6}[ \t]+/, ""));
  }
  const plain = (text: string) =>
    text
      .trim()
      .replace(/\n{2,}/g, "\n")
      .replaceAll("\t", " ");
  return transformed && !fence && plain(rendered.join("\n")) === plain(normalize(actual));
}

function textEvidence(actual: string, markdown: string, append: boolean, byName = false) {
  if (!actual.trim())
    return append
      ? uncertain("回读未见新增正文", "NO_APPEND_DELTA")
      : uncertain("回读正文为空", "EMPTY_READBACK");
  if (!matches(actual, markdown)) {
    if (!renderedMarkdown(markdown, actual))
      return uncertain(
        append ? "无法证实新增段落" : "纯文本与提交的 Markdown 无法完全比对",
        "CONTENT_MISMATCH",
      );
    return {
      ...uncertain(
        byName ? "格式已转换，需核对内容和笔记本 ID" : "格式已转换，需核对内容",
        "MARKDOWN_TRANSFORMED",
      ),
      readback: "plaintext",
    };
  }
  if (byName)
    return {
      ...uncertain("按名称创建，需核对目标笔记本 ID", "FOLDER_NAME_UNCONFIRMED"),
      readback: "plaintext",
    };
  return verified;
}

async function create(api: Api, input: { content: string; folder_id?: string; folder_name?: string }) {
  const { folder_id, folder_name } = input;
  return submit(
    api,
    "import_doc",
    { content_format: 1, ...input },
    { folder_id, folder_name },
    async (note_id) => {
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
        if (!found) return uncertain("目标笔记本中未查到新笔记", "FOLDER_UNCONFIRMED");
      }
      return textEvidence(after, input.content, false, !!folder_name && !folder_id);
    },
  );
}

async function append(api: Api, { note_id, content }: { note_id: string; content: string }) {
  const before = normalize(await plaintext(api, note_id));
  return submit(api, "append_doc", { note_id, content, content_format: 1 }, { note_id }, async () => {
    const after = normalize(await plaintext(api, note_id));
    if (!after.startsWith(before)) return partial("原有正文发生变化", "CONTENT_CONFLICT");
    return textEvidence(after.slice(before.length), content, true);
  });
}

async function link(api: Api, input: Target & { note_id: string; title: string }) {
  const { knowledge_base_id, folder_id, note_id, title } = input;
  const target = { knowledge_base_id, folder_id };
  const path = await checkDestination(api, target).catch((error) => {
    if (error instanceof Failure && error.code === "BASE_NOT_ALLOWED")
      throw new Failure(error.code, error.message, { note_id, ...target });
    throw error;
  });
  return submit(
    api,
    "add_knowledge",
    { media_type: 11, note_info: { content_id: note_id }, title, ...target },
    { note_id, ...target },
    (media_id) => verifyMedia(api, target, media_id, 11, title, note_id, path),
  );
}

export const writes = {
  ima_create_note: tool(
    "仅新建一篇 Markdown 笔记，不自动追加或挂库。仅限用户明确要求。",
    z.strictObject({
      content,
      // Only the target notebook of import_doc excludes "0". Other IDs remain opaque.
      folder_id: notebookId
        .refine((s) => s !== "0" && unicode(s))
        .optional()
        .describe("目标笔记本 ID，从 ima_list_notebooks 获取，不能为 0"),
      folder_name: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .refine(unicode)
        .optional()
        .describe("可选的笔记本名称，建议优先使用唯一 ID"),
    }),
    create,
    true,
  ),
  ima_append_note: tool(
    "向已确认 ID 的笔记末尾追加 Markdown，重复提交将重复追加。",
    z.strictObject({
      note_id: targetId,
      content,
    }),
    append,
    true,
  ),
  ima_add_note_to_knowledge: tool(
    "仅将已有笔记关联到明确授权的知识库，可能向其他成员公开。需单独确认共享。",
    z.strictObject({
      note_id: targetId,
      title: z.string().trim().min(1).max(512).refine(unicode).describe("知识库条目标题"),
      knowledge_base_id: baseId.refine(unicode).describe("知识库 ID，非笔记本 ID"),
      folder_id: folderId.refine(unicode).optional().describe("知识库子目录 ID，根目录省略"),
    }),
    link,
    true,
  ),
};
