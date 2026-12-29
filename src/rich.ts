import type { FileHandle } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import * as z from "zod";
import { findPage, tool } from "./fields.js";
import { openInput, temporary } from "./files.js";
import { type Api, Failure, type Fields } from "./http.js";
import { remoteBytes } from "./network.js";
import { listNotes, plaintext } from "./notes.js";
import { preflight } from "./preflight.js";
import { readBlocks, writes } from "./writes.js";

// The official note image limit is exclusive and applies before base64 encoding.
const imageLimit = 3 * 1024 * 1024;
const imageBudget = 4 * imageLimit;
const inputLimit = 18 * 1024 * 1024;
const maxImages = 16;
const markdown = z.string().min(1).max(inputLimit);
const image = z.strictObject({
  type: z.literal("image").describe("单张图片"),
  source: z
    .string()
    .min(1)
    .max(4 * 1024 * 1024 + 64)
    .describe("授权路径、file URI、公网 HTTPS 或图片 Data URL"),
  alt: z.string().max(1024).optional().describe("图片替代文字"),
});
const block = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("text").describe("Markdown 文本"),
    text: markdown.describe("Markdown 片段，支持标题、表格、代码块等"),
  }),
  image,
]);
const body = {
  content: markdown.optional().describe("含 ![说明](来源) 的 Markdown，与 blocks 二选一"),
  blocks: z.array(block).min(1).max(128).optional().describe("依次拼接文本和图片，段落换行写在 text 中"),
  verify_images: z
    .boolean()
    .optional()
    .describe("逐张核对格式 2 的新增图片结构，无法核验时停止。正文经结构核验后自动启用"),
};
type Block = z.output<typeof block>;
type Body = { content?: string; blocks?: Block[] };
function oneBody({ content, blocks }: Body) {
  return (content === undefined) !== (blocks === undefined);
}
const create = z
  .strictObject({
    ...body,
    folder_id: writes.ima_create_note.schema.shape.folder_id,
    folder_name: writes.ima_create_note.schema.shape.folder_name,
  })
  .refine(oneBody);
const targetId = writes.ima_append_note.schema.shape.note_id;
const append = z
  .strictObject({ ...body, note_id: targetId.describe("已确认的目标笔记 ID，追加到末尾") })
  .refine(oneBody);
type Input = z.output<typeof create> & { note_id?: string };

function invalid(message: string): never {
  throw new Failure("INVALID_INPUT", message);
}

function check(api: Api) {
  if (api.signal.aborted) throw new Failure("CANCELLED", "请求中止，未继续写入。");
  if (!api.cfg.configured) throw new Failure("NOT_CONFIGURED", "请先配置 ima 凭证。");
}

// Scan inline destinations once, keeping escaped examples and code literal.
// Do not interpret reference links or HTML as instructions to read files.
function* splitMarkdown(text: string): Generator<Block> {
  const tokens =
    /^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)|^(?: {4}|\t)[^\r\n]*|\\[\\!\x60]|\x60+|!\[([^\]\r\n]{0,1024})\]\(/gm;
  let start = 0,
    fence = "",
    inline = 0;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const marker = match[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && !match[2]?.trim()) fence = "";
      inline = 0;
      continue;
    }
    if (fence) continue;
    if (match[0].startsWith("\x60")) {
      if (!inline || inline === match[0].length) inline = inline ? 0 : match[0].length;
      continue;
    }
    if (inline || match[3] === undefined) continue;
    let end = tokens.lastIndex,
      depth = 1;
    for (; end < text.length; end++) {
      const ch = text[end];
      if (ch === "\n" || ch === "\r") break;
      if (ch === "(") depth++;
      if (ch === ")" && --depth === 0) break;
    }
    if (depth) invalid("图片引用缺少右括号，请使用完整的行内图片或 blocks。");
    let source = text.slice(tokens.lastIndex, end).trim();
    if (source.startsWith("<") && source.endsWith(">")) source = source.slice(1, -1);
    yield { type: "text", text: text.slice(start, match.index) };
    yield { type: "image", source, alt: match[3] };
    start = tokens.lastIndex = end + 1;
  }
  yield { type: "text", text: text.slice(start) };
}

function plan(input: Input) {
  const batches: Block[] = [];
  let text = "",
    count = 0,
    length = 0;
  function add(part: Block) {
    if (part.type === "text") {
      if (part.text.length > 256000) invalid("连续文字超过 256000 字符，请拆分笔记。");
      if (part.text.trim()) batches.push(part);
      return;
    }
    if (++count > maxImages) invalid("单篇最多 16 张图片。");
    if (!part.source.trim() || /[\p{Cc}]/u.test(part.source) || /[\p{Cc}]/u.test(part.alt ?? ""))
      invalid("图片来源或说明无效。");
    batches.push(part);
  }
  function flush() {
    for (const part of splitMarkdown(text)) add(part);
    text = "";
  }
  const parts: Block[] = input.blocks ?? [{ type: "text", text: input.content ?? "" }];
  for (const part of parts) {
    const fields = part.type === "text" ? [part.text] : [part.source, part.alt ?? ""];
    for (const value of fields) {
      length += value.length;
      if (length > inputLimit || /\p{Cs}/u.test(value)) invalid("内容过大或存在无效 Unicode 字符。");
    }
    if (part.type === "text") text += part.text;
    else {
      flush();
      add(part);
    }
  }
  flush();
  if (!batches.length) invalid("笔记内容为空。");
  return batches;
}

function size(n: number) {
  if (n >= imageLimit) throw new Failure("IMAGE_TOO_LARGE", "每张原图必须严格小于 3 MiB。");
}

// The leading byte only selects a parser. Require the same structural checks as
// knowledge-base uploads, even for a correctly declared MIME or a Data URL.
async function inspectImage(api: Api, handle: FileHandle, data: Buffer) {
  const name = data[0] === 137 ? "image.png" : data[0] === 255 ? "image.jpg" : "image.webp";
  const checked = await preflight(handle, name, api.signal);
  if (checked.size !== data.length) throw new Failure("FILE_CHANGED", "图片预检期间长度发生变化。");
  return { type: checked.mime };
}

async function local(api: Api, path: string) {
  if (!api.cfg.uploadRoot) throw new Failure("LOCAL_READ_DISABLED", "未启用本地图片读取。");
  if (/^file:/i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname || url.search || url.hash) invalid("仅支持本机文件。");
      path = fileURLToPath(url);
    } catch {
      invalid("无效的本机文件 URI。");
    }
  }
  if (/^[\\/]{2}/.test(path) || (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)))
    invalid("不支持此图片来源。");
  const handle = await openInput(api, path);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) invalid("图片必须是普通文件。");
    size(stat.size);
    // Bound the read even if the file grows after stat().
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      check(api);
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const bytes = data.subarray(0, offset);
    const { type } = await inspectImage(api, handle, bytes);
    const after = await handle.stat();
    if (
      offset !== stat.size ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs
    )
      throw new Failure("FILE_CHANGED", "读取期间图片发生变化。");
    return { data: bytes, type };
  } finally {
    await handle.close();
  }
}

async function readImage(api: Api, source: string) {
  let data: Buffer, declared: string | undefined;
  if (/^data:/i.test(source)) {
    const prefix = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(source);
    if (!prefix) invalid("仅支持 PNG、JPEG、WebP 的 Base64 Data URL。");
    declared = prefix[1]?.toLowerCase();
    const encoded = source.slice(prefix[0].length);
    if (encoded.length > (4 * imageLimit) / 3) size(imageLimit);
    data = Buffer.from(encoded, "base64");
    if (data.toString("base64") !== encoded) invalid("图片 Base64 编码无效。");
  } else if (/^http:/i.test(source)) {
    throw new Failure("URL_DENIED", "远程图片仅允许公网 HTTPS。");
  } else if (/^https:\/\//i.test(source)) {
    if (!api.cfg.remote) throw new Failure("REMOTE_DISABLED", "未启用远程图片读取。");
    data = await remoteBytes(api, source, imageLimit - 1, true);
  } else {
    return local(api, source);
  }
  size(data.length);
  const checked = await temporary(async (file) => {
    await file.writeFile(data, { signal: api.signal });
    return inspectImage(api, file, data);
  });
  if ("cleanup_failed" in checked && checked.cleanup_failed)
    throw new Failure("CLEANUP_FAILED", "图片预检临时文件未能清理，未开始写入。");
  const { type } = checked;
  if (declared && type !== declared) throw new Failure("INVALID_IMAGE", "图片 MIME 与文件签名不符。");
  return { data, type };
}

type Batch = { type: "text" | "image"; content: string };
async function prepare(api: Api, input: Input) {
  const batches: Batch[] = [];
  let bytes = 0;
  for (const part of plan(input)) {
    check(api);
    if (part.type === "text") {
      batches.push({ type: "text", content: part.text });
      continue;
    }
    const { data, type } = await readImage(api, part.source).catch((error) => {
      if (api.signal.aborted) throw new Failure("CANCELLED", "图片预检已取消。");
      if (error instanceof Failure && (error.code === "INVALID_FILE" || error.code === "IMAGE_MIME"))
        throw new Failure("INVALID_IMAGE", "图片格式、结构或 MIME 声明无效，仅支持 PNG、JPEG、WebP。");
      if (error instanceof Failure) throw error;
      throw new Failure("IMAGE_READ_FAILED", "无法读取图片，请检查来源及权限。");
    });
    bytes += data.length;
    if (bytes > imageBudget) invalid("单篇原图合计不得超过 12 MiB。");
    const alt = (part.alt ?? "").replace(/[\\[\]]/g, "\\$&");
    batches.push({
      type: "image",
      content: "![" + alt + "](data:" + type + ";base64," + data.toString("base64") + ")",
    });
  }
  return batches;
}

// Image payloads can exceed the plain Markdown tools' input bound. Only
// internally constructed, preflighted single images use this write path.
async function writeImage(
  api: Api,
  content: string,
  target: string | undefined,
  folder: Pick<Input, "folder_id" | "folder_name">,
  verifyImages: boolean,
): Promise<Fields> {
  const { folder_id, folder_name } = folder;
  const before = target ? await plaintext(api, target) : "";
  const prior =
    verifyImages && target ? await readBlocks(api, target, before) : { blocks: [], trailing: false };
  const body = { content, content_format: 1 };
  const receipt = target
    ? await api.post("append_doc", { ...body, note_id: target })
    : await api.post("import_doc", { ...body, folder_id, folder_name });
  const parsed = targetId.safeParse(receipt.note_id);
  if (!parsed.success) return { status: "accepted_unverified", reason_code: "MISSING_RECEIPT_ID" };
  const note_id = target ?? parsed.data;
  if (
    parsed.data !== note_id ||
    (folder_id && receipt.folder_id !== undefined && receipt.folder_id !== folder_id) ||
    (folder_name && receipt.folder_name !== undefined && receipt.folder_name !== folder_name)
  )
    return { status: "partial_success", note_id, reason_code: "IDENTITY_CONFLICT" };
  try {
    const after = await plaintext(api, note_id);
    const delta = after.slice(before.length).trim();
    if (!after.startsWith(before) || (delta && delta !== content))
      return { status: "partial_success", note_id, reason_code: "CONTENT_CONFLICT" };
    if (folder_id) {
      const found = await findPage(
        (cursor) => listNotes(api, { folder_id, cursor, limit: 20 }),
        (page) => {
          const items = page.note_book_list.filter((item) => item.note_id === note_id);
          if (items.some((item) => item.folder_id !== undefined && item.folder_id !== folder_id))
            throw new Failure("IDENTITY_CONFLICT", "笔记本位置冲突。");
          return items.length > 0;
        },
      );
      if (!found) return { status: "accepted_unverified", note_id, reason_code: "FOLDER_UNCONFIRMED" };
    }
    if (verifyImages) {
      const { blocks } = await readBlocks(api, note_id);
      const added = blocks.at(-1);
      if (isDeepStrictEqual(blocks, prior.blocks))
        return { note_id, status: "accepted_unverified", reason_code: "NO_IMAGE_DELTA" };
      const prefix = blocks.slice(0, -1);
      const previous = prefix.at(-1);
      // The new block may replace the editor's empty paragraph or follow it.
      if (
        prior.trailing &&
        prefix.length === prior.blocks.length + 1 &&
        previous?.type === "p" &&
        previous.text === ""
      )
        prefix.pop();
      if (
        after !== before ||
        added?.type !== "cursor-side" ||
        !isDeepStrictEqual(prefix, prior.blocks) ||
        prior.blocks.some(
          (item) => item.type === "cursor-side" && (item.imageId === added.imageId || item.id === added.id),
        )
      )
        return { note_id, status: "partial_success", reason_code: "IMAGE_STRUCTURE_CONFLICT" };
    }
    // A new cloud_image block proves insertion, not pixel identity or rendering.
    return {
      note_id,
      status: "accepted_unverified",
      reason_code: "IMAGE_RENDER_UNVERIFIED",
      reason:
        (verifyImages ? "已核对新增图片结构。" : "已回读正文。") +
        (folder_name && !folder_id ? "请核对笔记本 ID 和图片渲染。" : "请在客户端核对图片渲染。"),
      readback: verifyImages ? "cloud_image" : "plaintext",
    };
  } catch (error) {
    const reason_code = error instanceof Failure ? error.code : "READ_FAILED";
    return {
      note_id,
      reason_code,
      status: reason_code === "IDENTITY_CONFLICT" ? "partial_success" : "accepted_unverified",
    };
  }
}

const recovery = "请按笔记 ID 回读并在客户端核对图片，缺少 ID 时先搜索标题。不要自动重试或重放已受理批次。";
const limitHelp = "单篇笔记超限，停止向本篇追加。请先核对已写内容，经确认后将剩余内容拆分到多篇新笔记。";

function canContinue(type: Batch["type"], result: Fields) {
  if (result.status === "verified") return true;
  if (result.status !== "accepted_unverified") return false;
  if (type === "image")
    return (
      result.reason_code === "IMAGE_RENDER_UNVERIFIED" &&
      (result.readback === "plaintext" || result.readback === "cloud_image")
    );
  if (result.reason_code === "FOLDER_NAME_UNCONFIRMED")
    return result.readback === "plaintext" || result.readback === "json";
  return result.readback === "plaintext" && result.reason_code === "MARKDOWN_TRANSFORMED";
}

async function write(api: Api, input: Input) {
  check(api);
  const planned = await prepare(api, input);
  const batches: Fields[] = [];
  let note_id = input.note_id;
  let verifyImages = input.verify_images === true;
  const folder = { folder_id: input.folder_id, folder_name: input.folder_name };
  let completed = 0;
  const progress = () => ({
    note_id,
    folder_id: input.folder_id,
    total_batches: planned.length,
    completed_batches: completed,
    accepted_batches: batches.filter((b) => b.status !== "failed" && b.status !== "unknown").length,
    verified_batches: batches.filter((b) => b.status === "verified").length,
    batches,
  });
  for (const [i, { type, content }] of planned.entries()) {
    const index = i + 1;
    let result: Fields;
    try {
      check(api);
      if (type === "image")
        result = await writeImage(api, content, note_id, note_id ? {} : folder, verifyImages);
      else if (note_id) result = await writes.ima_append_note.run(api, { note_id, content });
      else result = await writes.ima_create_note.run(api, { ...folder, content });
    } catch (error) {
      const code = error instanceof Failure ? error.code : "WRITE_OUTCOME_UNKNOWN";
      const upstream_code = error instanceof Failure ? error.details.upstream_code : undefined;
      const unknown = code === "WRITE_OUTCOME_UNKNOWN";
      const full = upstream_code === 210009 || upstream_code === 100009;
      batches.push({ index, type, status: unknown ? "unknown" : "failed", reason_code: code, upstream_code });
      throw new Failure(code, full ? limitHelp : "写入停止，请核对各批次状态。", {
        ...progress(),
        stopped_at: index,
        upstream_code,
        status: unknown ? "unknown" : completed ? "partial_success" : "failed",
        recovery: full ? limitHelp : recovery,
      });
    }
    const { status, reason, reason_code, readback } = result;
    batches.push({ index, type, status, reason, reason_code, readback });
    if (readback === "json") verifyImages = true;
    if (!note_id) note_id = targetId.safeParse(result.note_id).data;
    if (!note_id || !canContinue(type, result))
      return { ...progress(), status: completed ? "partial_success" : status, stopped_at: index, recovery };
    completed++;
  }
  const details = progress();
  return details.verified_batches === planned.length
    ? { ...details, status: "verified" }
    : { ...details, status: "accepted_unverified", recovery };
}

async function createMany(api: Api, { notes }: { notes: Input[] }) {
  check(api);
  const results: Fields[] = [];
  for (const [i, input] of notes.entries()) {
    if (api.signal.aborted) break;
    try {
      results.push({ index: i + 1, ...(await write(api, input)) });
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      results.push({ index: i + 1, status: "failed", ...error.details, code: error.code });
    }
  }
  const states = new Set(results.map((result) => result.status));
  let status = "partial_success";
  if (states.has("unknown")) status = "unknown";
  else if (results.length === notes.length) {
    if (states.size === 1) status = String(results[0]?.status);
    else if (states.size === 2 && states.has("verified") && states.has("accepted_unverified"))
      status = "accepted_unverified";
  }
  return {
    status,
    total: notes.length,
    not_started: notes.length - results.length,
    results,
    recovery: status === "verified" ? undefined : recovery,
  };
}

const help =
  "正文用 content 或 blocks。全篇预检后按顺序写入，PNG/JPEG/WebP 单图小于 3 MiB，最多 16 张、合计 12 MiB。图片需在客户端核对。禁止自动重试。";
export const rich = {
  ima_create_rich_note: tool(
    "明确要求新建一篇图文笔记时使用，首批新建，后续追加。" + help,
    create,
    write,
    true,
  ),
  ima_append_rich_note: tool("向指定 note_id 末尾追加图文，重复调用会重复写入。" + help, append, write, true),
  ima_create_notes: tool(
    "逐篇新建最多 10 篇笔记，按输入顺序独立返回结果。" + help,
    z.strictObject({
      notes: z.array(create).min(1).max(10).describe("按顺序新建的笔记，每篇可单独指定笔记本和图文内容"),
    }),
    createMany,
    true,
  ),
};
