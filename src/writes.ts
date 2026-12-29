import { isDeepStrictEqual } from "node:util";
import * as z from "zod";
import { type Api, Failure, type Fields, invalid, record } from "./http.js";
import { baseId, findPage, folderId, id, notebookId, noteId, records, string, tool } from "./fields.js";
import { type Target, checkDestination, verifyMedia } from "./target.js";
import { listNotes, plaintext } from "./notes.js";
import { documentContent } from "./structure.js";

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

const headings = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
type TextBlock =
  | { type: "p" | (typeof headings)[number]; text: string }
  | { type: "table"; rows: string[][] }
  | { type: "code_block"; lang: string; lines: string[] };
type CloudBlock =
  TextBlock | { type: "cursor-side"; id: string; imageId: string; mediaType: number; isAttachment: boolean };

// Project only the observed block grammar. Never carry media URLs into evidence.
function children(block: Fields, type: string) {
  if (block.type !== type || "text" in block) invalid();
  return records(block.children);
}
function leaf(node: Fields | undefined) {
  if (!node || "children" in node || "type" in node) invalid();
  return string(node.text);
}
function emptyImageField(value: unknown) {
  // Live cloud_image blocks can contain an empty text node instead of [].
  if (!Array.isArray(value)) return false;
  return value.length === 0 || (value.length === 1 && leaf(record(value[0])) === "");
}
function line(block: Fields, type: string) {
  const parts = children(block, type);
  if (parts.length !== 1) invalid();
  return leaf(parts[0]);
}
function blockId(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value !== "string" || !value.trim()) invalid();
  return value;
}
function cloudBlock(block: Fields, index: number): CloudBlock {
  const { type } = block;
  switch (type) {
    case "p":
      if (Array.isArray(block.children) && !block.children.length && !("text" in block))
        return { type, text: "" };
      return { type, text: line(block, type) };
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      if (type === "h1" && index === 0 && block.meta !== true) invalid();
      return { type, text: line(block, type) };
    case "table": {
      const rows = children(block, type).map((row) =>
        children(row, "tr").map((cell) => {
          const parts = children(cell, "td");
          if (parts.length !== 1 || !parts[0]) invalid();
          return line(parts[0], "p");
        }),
      );
      return { type, rows };
    }
    case "code_block":
      return {
        type,
        lang: block.lang === undefined ? "" : string(block.lang),
        lines: children(block, type).map((item) => line(item, "code_line")),
      };
    case "cursor-side": {
      const parts = children(block, type);
      const image = parts[1];
      if (parts.length !== 3 || !image || leaf(parts[0]) !== "" || leaf(parts[2]) !== "") invalid();
      const { mediaType, isAttachment } = image;
      if (
        !emptyImageField(children(image, "cloud_image")) ||
        !emptyImageField(image.caption) ||
        !string(image.url).trim() ||
        mediaType !== 9 ||
        !Number.isSafeInteger(mediaType) ||
        typeof isAttachment !== "boolean"
      )
        invalid();
      return { type, id: blockId(block.id), imageId: blockId(image.id), mediaType, isAttachment };
    }
    default:
      invalid();
  }
}

export async function readBlocks(api: Api, note_id: string, expectedPlain?: string) {
  const raw = await documentContent(api, note_id, 2);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Failure("INVALID_NOTE_JSON", "格式 2 的正文无法解析。");
  }
  // The editor can add one empty paragraph after the submitted content.
  const blocks = records(value).map(cloudBlock);
  const end = blocks.at(-1);
  const trailing = end?.type === "p" && end.text === "";
  if (trailing) blocks.pop();
  if (expectedPlain !== undefined && joined(blocks).trimEnd() !== normalize(expectedPlain).trimEnd())
    throw new Failure("CONTENT_CONFLICT", "纯文本和结构化回读不一致。");
  return { blocks, trailing };
}

function joined(blocks: CloudBlock[]) {
  return blocks
    .map((block) => {
      if (block.type === "table") return block.rows.map((row) => row.join("")).join("");
      if (block.type === "code_block") return block.lines.join("");
      if (block.type === "cursor-side") return "";
      return block.text;
    })
    .join("");
}

// A separator-free rendering is ambiguous. Use it only to decide whether to
// request format 2, never to verify content or advance a dependent batch.
function renderedMarkdown(markdown: string) {
  const lines = normalize(markdown).split("\n");
  const rendered: string[] = [];
  const blocks: TextBlock[] = [];
  let transformed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const marker = /^(`{3,}|~{3,})([\w+-]*)[ \t]*$/.exec(line);
    if (marker) {
      const code: string[] = [];
      while (++i < lines.length && lines[i]?.trimEnd() !== marker[1]) {
        const literal = lines[i] ?? "";
        code.push(literal);
        rendered.push(literal);
      }
      if (i === lines.length) return;
      blocks.push({ type: "code_block", lang: marker[2] ?? "", lines: code });
      transformed = true;
      continue;
    }
    const separator = lines[i + 1]?.trim();
    if (line.trim().startsWith("|") && separator && /^\|(?:[ \t]*:?-{3,}:?[ \t]*\|){2,}$/.test(separator)) {
      const columns = separator.split("|").length - 2;
      const delimiter = i + 1;
      const rows: string[][] = [];
      // Require the same number of cells in every row, without escaped pipes.
      for (; i < lines.length; i++) {
        if (i === delimiter) continue;
        const row = lines[i]?.trim();
        if (!row?.startsWith("|")) break;
        const cells = row.slice(1, -1).split("|");
        if (!row.endsWith("|") || row.includes("\\|") || cells.length !== columns) return;
        const values = cells.map((cell) => cell.trim());
        rows.push(values);
        rendered.push(values.join(" "));
      }
      blocks.push({ type: "table", rows });
      i--;
      transformed = true;
      continue;
    }
    const heading = /^(#{1,6})[ \t]+/.exec(line);
    const text = heading ? line.slice(heading[0].length) : line;
    rendered.push(text);
    const type = heading?.[1] ? headings[heading[1].length - 1] : "p";
    if (line.trim()) blocks.push({ type: type ?? "p", text: text.trimEnd() });
  }
  return { blocks, spaced: transformed ? rendered.join("\n") : undefined };
}

async function textEvidence(
  api: Api,
  note_id: string,
  actual: string,
  markdown: string,
  before?: string,
  byName = false,
) {
  const append = before !== undefined;
  if (!actual.trim())
    return append
      ? uncertain("回读未见新增正文", "NO_APPEND_DELTA")
      : uncertain("回读正文为空", "EMPTY_READBACK");
  let readback = "plaintext";
  if (!matches(actual, markdown)) {
    const view = renderedMarkdown(markdown);
    const mismatch = uncertain(
      append ? "无法证实新增段落" : "纯文本与提交的 Markdown 无法完全比对",
      "CONTENT_MISMATCH",
    );
    if (!view) return mismatch;
    const plain = (s: string) =>
      normalize(s)
        .trim()
        .replace(/\n{2,}/g, "\n")
        .replaceAll("\t", " ");
    if (joined(view.blocks).trimEnd() !== normalize(actual).trimEnd()) {
      if (!view.spaced || plain(view.spaced) !== plain(actual)) return mismatch;
      return {
        ...uncertain(
          byName ? "格式已转换，需核对内容和笔记本 ID" : "格式已转换，需核对内容",
          "MARKDOWN_TRANSFORMED",
        ),
        readback: "plaintext",
      };
    }
    const { blocks } = await readBlocks(api, note_id);
    const start = blocks.length - view.blocks.length;
    if (start < 0 || !isDeepStrictEqual(blocks.slice(start), view.blocks)) return mismatch;
    if (!append && start !== 0) return mismatch;
    if (append && joined(blocks.slice(0, start)) !== before)
      return partial("原有正文与结构化回读不一致", "CONTENT_CONFLICT");
    readback = "json";
  }
  if (byName)
    return {
      ...uncertain("按名称创建，需核对目标笔记本 ID", "FOLDER_NAME_UNCONFIRMED"),
      readback,
    };
  return readback === "json" ? { ...verified, readback } : verified;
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
      return textEvidence(api, note_id, after, input.content, undefined, !!folder_name && !folder_id);
    },
  );
}

async function append(api: Api, { note_id, content }: { note_id: string; content: string }) {
  const before = normalize(await plaintext(api, note_id));
  return submit(api, "append_doc", { note_id, content, content_format: 1 }, { note_id }, async () => {
    const after = normalize(await plaintext(api, note_id));
    if (!after.startsWith(before)) return partial("原有正文发生变化", "CONTENT_CONFLICT");
    return textEvidence(api, note_id, after.slice(before.length), content, before);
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
