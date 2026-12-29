import type { FileHandle } from "node:fs/promises";
import { basename, extname } from "node:path";
import * as z from "zod";
import { putObject } from "./cos.js";
import { baseId, checkEcho, folderId, identifier, records, tool } from "./fields.js";
import { listInputs, openInput } from "./files.js";
import { formats } from "./formats.js";
import { type Api, Failure, type Fields, invalid } from "./http.js";
import { preflight } from "./preflight.js";
import { authorize, type Target, verifyMedia } from "./target.js";

type Name = { name: string; media_type: number };
type Batch = { authorizeLocal?: () => Promise<void>; names: Set<string>; keepBoth: boolean };
const targetFields = {
  knowledge_base_id: baseId,
  folder_id: folderId.optional().describe("目标知识库的子目录 ID，根目录省略"),
};
const fileName = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^/\\:\p{Cc}]+$/u)
  .refine((s) => !!s.trim() && s !== "." && s !== "..");
const fileTypes = [...new Set(formats.map((f) => f.media_type))];
const filePath = z.string().min(1).max(32767).describe("允许上传目录内的文件路径");
const onDuplicate = z
  .enum(["skip", "keep_both"])
  .default("skip")
  .describe("默认跳过重名，用户明确要求保留副本时用 keep_both 加时间戳并再次查重。禁止覆盖。");
const recovery = "请按文件名和已知媒体 ID 只读核对目标目录，勿自动重新上传。";

function destination({ knowledge_base_id, folder_id }: Target): Target {
  return folder_id && folder_id !== knowledge_base_id
    ? { knowledge_base_id, folder_id }
    : { knowledge_base_id };
}

function checkTarget(data: Fields, target: Target) {
  checkEcho(data.knowledge_base_id, target.knowledge_base_id);
  checkEcho(data.folder_id, target.folder_id ?? target.knowledge_base_id);
  checkEcho(data.parent_folder_id, target.folder_id ?? target.knowledge_base_id);
}

// The results have names but no media type. Never infer "not repeated" from
// missing, ambiguous or reordered rows. Audio is included by SKILL.md gate 3.
async function duplicates(api: Api, target: Target, params: Name[]) {
  const unique = new Map<string, Name>();
  for (const param of params) {
    const other = unique.get(param.name);
    if (other && other.media_type !== param.media_type)
      throw new Failure("INVALID_INPUT", "同一文件名无法同时核对多种媒体类型。");
    unique.set(param.name, param);
  }
  const data = await api.post("check_repeated_names", { ...target, params: [...unique.values()] });
  checkTarget(data, target);
  const checked = new Map<string, boolean>();
  for (const { name, is_repeated } of records(data.results)) {
    if (
      typeof name !== "string" ||
      !unique.has(name) ||
      checked.has(name) ||
      typeof is_repeated !== "boolean"
    )
      invalid();
    checked.set(name, is_repeated);
  }
  if (checked.size !== unique.size) invalid();
  return params.map((item) => ({ ...item, is_repeated: checked.get(item.name) }));
}

function enforceWrite(api: Api, target: Target) {
  if (!api.cfg.writable) throw new Failure("READ_ONLY", "只读模式禁止上传。");
  if (!api.cfg.allowed.has(target.knowledge_base_id))
    throw new Failure("BASE_NOT_ALLOWED", "目标知识库不在写入白名单。");
}

function reason(error: unknown) {
  return error instanceof Failure ? error.code : "FILE_ERROR";
}

async function link(
  api: Api,
  target: Target,
  media_id: string,
  media_type: number,
  title: string,
  file_info: Fields,
): Promise<Fields> {
  let lost = false;
  let receipt: Fields | undefined;
  try {
    receipt = await api.post("add_knowledge", { ...target, media_id, media_type, title, file_info });
  } catch (error) {
    if (reason(error) !== "WRITE_OUTCOME_UNKNOWN")
      return { status: "partial_success", stage: "add_knowledge", reason_code: reason(error), recovery };
    lost = true;
  }
  // The media ID from create_media permits a read-only reconciliation even
  // when add_knowledge timed out. Never issue a second create, PUT or add.
  try {
    if (receipt) {
      checkTarget(receipt, target);
      checkEcho(receipt.media_id, media_id);
      if (
        (receipt.media_type !== undefined && receipt.media_type !== media_type) ||
        (receipt.title !== undefined && receipt.title !== title)
      )
        throw new Failure("IDENTITY_CONFLICT", "挂库回执与上传内容不一致。");
    }
  } catch (error) {
    return { status: "partial_success", stage: "add_knowledge", reason_code: reason(error), recovery };
  }
  const ack = lost ? "unknown" : receipt?.media_id === undefined ? "missing_id" : "received";
  try {
    const evidence = await verifyMedia(api, target, media_id, media_type, title);
    if (evidence.status === "verified") return { status: "verified", stage: "verify", receipt: ack };
    const status = lost && evidence.status !== "partial_success" ? "unknown" : evidence.status;
    return { ...evidence, status, stage: "verify", receipt: ack, recovery };
  } catch (error) {
    const reason_code = reason(error);
    const status =
      reason_code === "IDENTITY_CONFLICT" ? "partial_success" : lost ? "unknown" : "accepted_unverified";
    return { status, stage: "verify", receipt: ack, reason_code, recovery };
  }
}

// In-flight reservations close the check/create race within this server.
// A batch also remembers submitted names while the index catches up.
const inFlight = new Set<string>();
// Each MCP request has its own Api. Distinct file URLs in one request may
// resolve to the same attachment name before the first is indexed.
const remoteNames = new WeakMap<Api, Set<string>>();
async function transfer(
  api: Api,
  target: Target,
  file: FileHandle,
  name: string,
  batch: Batch,
): Promise<Fields> {
  const result: Fields = { ...target };
  let stage = "preflight";
  let lock: string | undefined;
  try {
    if (api.signal.aborted) throw new Failure("CANCELLED", "已取消上传。");
    if (!fileName.safeParse(name).success) throw new Failure("INVALID_NAME", "文件名无效。");
    result.file_name = name;
    const before = await file.stat();
    const info = await preflight(file, name, api.signal);
    const { media_type, size, mime, extension } = info;
    Object.assign(result, { media_type, file_size: size, duration: info.duration });
    async function unchanged() {
      const current = await file.stat();
      if (
        before.size !== size ||
        current.size !== size ||
        current.mtimeMs !== before.mtimeMs ||
        current.ctimeMs !== before.ctimeMs
      )
        throw new Failure("FILE_CHANGED", "预检后文件已发生变化。");
    }
    stage = "authorize";
    await batch.authorizeLocal?.();
    stage = "check_repeated_names";
    for (let attempt = 0; ; attempt++) {
      const key = JSON.stringify([target.knowledge_base_id, target.folder_id, name.normalize()]);
      if (inFlight.has(key)) throw new Failure("UPLOAD_IN_PROGRESS", "同名文件正在上传。");
      lock = key;
      inFlight.add(key);
      const [match] = await duplicates(api, target, [{ name, media_type }]);
      if (typeof match?.is_repeated !== "boolean") invalid();
      if (!match.is_repeated && !batch.names.has(key)) break;
      if (!batch.keepBoth || attempt > 0)
        return {
          ...result,
          stage,
          status: "skipped_duplicate",
          is_repeated: true,
          duplicate_source: match.is_repeated ? "upstream" : "batch",
        };
      inFlight.delete(key);
      lock = undefined;
      const ext = extname(name);
      const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
      result.original_name = name;
      name = name.slice(0, name.length - ext.length) + "_" + stamp + ext;
      if (!fileName.safeParse(name).success) throw new Failure("INVALID_NAME", "副本名称过长。");
      result.file_name = name;
    }
    stage = "create_media";
    await unchanged();
    batch.names.add(lock);
    const created = await api.post("create_media", {
      file_name: name,
      file_size: size,
      content_type: mime,
      knowledge_base_id: target.knowledge_base_id,
      file_ext: extension,
    });
    stage = "create_receipt";
    const media_id = identifier(created.media_id);
    result.media_id = media_id;
    checkEcho(created.knowledge_base_id, target.knowledge_base_id);
    stage = "cos";
    await api.progress("COS PUT");
    await unchanged();
    const cos_key = await putObject(api, file, info, created.cos_credential);
    result.cos_uploaded = true;
    await unchanged();
    const file_info = {
      cos_key,
      file_name: name,
      file_size: size,
      ...(batch.authorizeLocal ? { last_modify_time: Math.floor(before.mtimeMs / 1000) } : {}),
      ...(api.cfg.filePassword ? { password: api.cfg.filePassword } : {}),
    };
    return { ...result, ...(await link(api, target, media_id, media_type, name, file_info)) };
  } catch (error) {
    const reason_code = reason(error);
    const unknown =
      stage === "create_receipt" ||
      ["WRITE_OUTCOME_UNKNOWN", "COS_OUTCOME_UNKNOWN", "COS_TIMEOUT"].includes(reason_code);
    const status = unknown
      ? "unknown"
      : result.cos_uploaded
        ? "partial_success"
        : api.signal.aborted || reason_code === "CANCELLED"
          ? "cancelled"
          : "failed";
    return { ...result, stage, status, reason_code, ...(result.media_id || unknown ? { recovery } : {}) };
  } finally {
    if (lock) inFlight.delete(lock);
  }
}

// Remote import has already authorized the target and opened an isolated
// temporary file. It owns the handle and remains responsible for cleanup.
export async function uploadHandle(
  api: Api,
  target: Target,
  file: FileHandle,
  name: string,
): Promise<Fields> {
  enforceWrite(api, target);
  const names = remoteNames.get(api) ?? new Set<string>();
  remoteNames.set(api, names);
  return transfer(api, destination(target), file, name, { names, keepBoth: false });
}

async function local(api: Api, input: Target & { on_duplicate: string }, source: string[] | string) {
  const target = destination(input);
  enforceWrite(api, target);
  if (!api.cfg.uploadRoot) throw new Failure("UPLOAD_DISABLED", "未配置本地上传目录。");
  const files = Array.isArray(source) ? source : await listInputs(api, source);
  let permission: Promise<void> | undefined;
  const batch: Batch = {
    authorizeLocal: () => (permission ??= authorize(api, target)),
    keepBoth: input.on_duplicate === "keep_both",
    names: new Set(),
  };
  const results: Fields[] = [];
  for (const path of files) {
    if (api.signal.aborted) break;
    let file: FileHandle;
    try {
      file = await openInput(api, path);
    } catch (error) {
      results.push({ index: results.length, status: "failed", stage: "open", reason_code: reason(error) });
      continue;
    }
    const item: Fields = { index: results.length };
    try {
      Object.assign(item, await transfer(api, target, file, basename(path), batch));
      results.push(item);
    } finally {
      await file.close().catch(() => {
        item.close_failed = true;
      });
    }
  }
  return {
    ...target,
    total: files.length,
    processed: results.length,
    cancelled: api.signal.aborted,
    verified: results.filter((item) => item.status === "verified").length,
    results,
  };
}

export const upload = {
  ima_check_duplicates: tool(
    "按文件名和文件媒体类型查重，按输入顺序返回 is_repeated。可查 1 至 2000 项，不读取本地文件。",
    z.strictObject({
      ...targetFields,
      params: z
        .array(
          z.strictObject({
            name: fileName.describe("包含扩展名的原始文件名，不含路径"),
            media_type: z.literal(fileTypes).describe("可上传文件的媒体类型编号"),
          }),
        )
        .min(1)
        .max(2000)
        .describe("待核对的文件名及媒体类型列表，1 至 2000 项"),
    }),
    async (api, input) => {
      const target = destination(input);
      return { ...target, results: await duplicates(api, target, input.params) };
    },
  ),
  ima_upload_files: tool(
    "将 1 至 100 个已授权本地文件上传并关联至指定知识库，按输入顺序逐项回读。结果不明时勿重试。",
    z.strictObject({
      ...targetFields,
      files: z.array(filePath).min(1).max(100).describe("允许上传目录内的 1 至 100 个文件路径，按顺序上传"),
      on_duplicate: onDuplicate,
    }),
    (api, input) => local(api, input, input.files),
    true,
  ),
  ima_import_directory: tool(
    "非递归上传指定授权目录中最多 100 个文件至同一知识库目录，逐项查重和回读。须确认共享范围。",
    z.strictObject({
      ...targetFields,
      directory: filePath.describe("允许上传的目录或其子目录，只处理当前层普通文件"),
      on_duplicate: onDuplicate,
    }),
    (api, input) => local(api, input, input.directory),
    true,
  ),
};
