// Set IMA_LIVE_CLI to the installed entry, IMA_LIVE_WRITE=true and optionally
// IMA_LIVE_EXTENSIONS=pdf,txt. --read-only (or IMA_LIVE_READ_ONLY=true)
// still needs local write access for the journal and private download directory.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CheckError,
  check,
  complete,
  extensions,
  failure,
  marker,
  mustStop,
  pages,
  reporter,
  safeCode,
  sha256,
  strings,
  validId,
} from "./live-checks.mjs";
import { childEnv } from "./live.mjs";
import { verifiedScope } from "./setup.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const group = (type) => (type === 9 ? "images" : type === 15 ? "audio" : "documents");
const tools = [
  "get_capabilities",
  "get_supported_formats",
  "validate_file",
  "list_knowledge",
  "get_media_info",
  "download_files",
  "read_media",
  "check_duplicates",
  "search_knowledge",
];
const statuses = [
  "pending",
  "unknown",
  "failed",
  "cancelled",
  "skipped_duplicate",
  "partial_success",
  "accepted_unverified",
  "verified",
];
const stages = [
  "intent",
  "open",
  "preflight",
  "authorize",
  "check_repeated_names",
  "create_media",
  "create_receipt",
  "cos",
  "add_knowledge",
  "verify",
];
const receiptErrors = ["INVALID_RECEIPT", "CLEANUP_FAILED", "TRANSPORT_FAILED"];
const uncertainWrites = ["WRITE_OUTCOME_UNKNOWN", "COS_OUTCOME_UNKNOWN", "COS_TIMEOUT"];
const uploadCode = (code) => (receiptErrors.includes(code) ? code : safeCode(code));
const rejected = ["skipped_duplicate", "failed", "cancelled"];
const infoFields = [
  "title",
  "file_name",
  "file_size",
  "duration",
  "create_time",
  "modify_time",
  "summary",
  "status",
  "content_type",
  "knowledge_base_id",
  "parent_folder_id",
  "media_id",
  "media_type",
];

async function regular(path, max, consume) {
  const stat = await lstat(path, { bigint: true });
  check(
    stat.isFile() &&
      stat.nlink === 1n &&
      stat.size > 0n &&
      stat.size <= max &&
      !relative(path, await realpath(path)),
    "UNSAFE_FILE",
  );
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const current = await file.stat({ bigint: true });
    check(
      current.ino === stat.ino &&
        current.nlink === 1n &&
        current.isFile() &&
        current.size === stat.size &&
        !relative(path, await realpath(path)),
      "FILE_CHANGED",
    );
    const result = await consume(file, Number(current.size));
    const end = await file.stat({ bigint: true });
    check(
      end.size === current.size && end.ctimeNs === current.ctimeNs && end.mtimeNs === current.mtimeNs,
      "FILE_CHANGED",
    );
    return result;
  } finally {
    await file.close();
  }
}

function digest(path, size) {
  return regular(path, size, async (file, actual) => {
    check(actual === size, "SIZE_MISMATCH");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  });
}

// Publish a non-empty lock atomically. Reclaim only the exact dead owner's
// marker, never a replacement lock or an arbitrary stale directory.
async function acquire(dir) {
  const lock = join(dir, "media.lock");
  const token = process.pid + "-" + randomUUID();
  const candidate = join(dir, token);
  await mkdir(candidate, { mode: 0o700 });
  await mkdir(join(candidate, token), { mode: 0o700 });
  try {
    const existing = await lstat(lock).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (existing) {
      check(existing.isDirectory(), "MEDIA_BUSY");
      const owners = await readdir(lock);
      check(owners.length === 1 && /^[1-9]\d{0,9}-[0-9a-f-]{36}$/.test(owners[0]), "MEDIA_BUSY");
      try {
        process.kill(Number(owners[0].split("-")[0]), 0);
        throw new CheckError("MEDIA_BUSY");
      } catch (error) {
        check(error.code === "ESRCH", "MEDIA_BUSY");
      }
      await rmdir(join(lock, owners[0]));
      await rmdir(lock);
    }
    await rename(candidate, lock);
  } catch {
    await rmdir(join(candidate, token));
    await rmdir(candidate);
    throw new CheckError("MEDIA_BUSY");
  }
  return async () => {
    await rmdir(join(lock, token));
    await rmdir(lock);
  };
}

async function journal(dir, { base, book }) {
  const path = join(dir, "media.json");
  async function snapshot() {
    try {
      return await regular(path, 1024 * 1024, (file) => file.readFile("utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  let previous = await snapshot();
  let state;
  try {
    state = previous === undefined ? { base, book } : JSON.parse(previous.replace(/^\uFEFF/, ""));
  } catch {
    throw new CheckError("INVALID_MEDIA_STATE");
  }
  check(object(state) && state.base === base && state.book === book, "STATE_SCOPE_MISMATCH");
  const ids = new Set();
  for (const { extension } of extensions()) {
    const row = state[extension];
    if (row === undefined) continue;
    check(object(row), "INVALID_MEDIA_STATE");
    if (row.id != null) {
      check(validId(row.id) && !ids.has(row.id), "INVALID_MEDIA_ID");
      ids.add(row.id);
    }
  }
  async function unchanged() {
    check((await snapshot()) === previous, "STATE_CHANGED");
  }
  async function save() {
    const temp = join(dir, randomUUID() + ".tmp");
    const data = JSON.stringify(state, null, 2) + "\n";
    const file = await open(temp, "wx", 0o600);
    try {
      try {
        await file.writeFile(data);
        await file.sync();
      } finally {
        await file.close();
      }
      await unchanged();
      await rename(temp, path);
      previous = data;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  return { state, save, unchanged };
}

async function start(entry, env) {
  const client = new Client({ name: "ima-link-cloud-media", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entry],
        env,
        stderr: "ignore",
      }),
    );
    return client;
  } catch {
    await client.close();
    throw new CheckError("CONNECT_FAILED");
  }
}

async function openTools(client, enabled) {
  const list = await client.listTools();
  check(
    !list.nextCursor &&
      list.tools.length === enabled.length &&
      enabled.every((name) =>
        list.tools.some(
          (t) =>
            t.name === "ima_" + name &&
            t.annotations?.readOnlyHint === !["upload_files", "download_files"].includes(name),
        ),
      ),
    "TOOL_SCOPE_MISMATCH",
  );
  async function call(name, args = {}) {
    check(enabled.includes(name), "TOOL_SCOPE_MISMATCH");
    let response;
    try {
      response = await client.callTool({ name: "ima_" + name, arguments: args }, { timeout: 600000 });
    } catch {
      throw new CheckError("TRANSPORT_FAILED");
    }
    const data = response?.structuredContent;
    if (response?.isError || !object(data) || data.error) throw new CheckError(safeCode(data?.error?.code));
    if (name === "read_media" && data.mime) {
      const images = response.content?.filter((block) => block.type === "image");
      check(
        images?.length === 1 && images[0].mimeType === data.mime && typeof images[0].data === "string",
        "INVALID_IMAGE_BLOCK",
      );
      const bytes = Buffer.from(images[0].data, "base64");
      check(bytes.length === data.size && bytes.length > 0, "INVALID_IMAGE_BLOCK");
      return { ...data, imageDigest: sha256(bytes) };
    }
    return data;
  }
  const caps = await call("get_capabilities");
  check(
    caps.configured === true &&
      caps.remote === false &&
      caps.readOnly === false &&
      caps.localUpload === true &&
      caps.localDownload === true &&
      caps.mediaRead === true &&
      caps.allowedBaseCount === 1,
    "PERMISSION_MISMATCH",
  );
  return call;
}

async function poll(wait, read) {
  for (const delay of [0, 1000, 3000, 6000]) {
    if (delay) await wait(delay);
    const value = await read();
    if (value) return value;
  }
}

function identity(ctx, row, id) {
  check(
    row.media_id === id &&
      validId(id) &&
      [undefined, ctx.type].includes(row.media_type) &&
      [undefined, ctx.target.knowledge_base_id].includes(row.knowledge_base_id) &&
      [undefined, ctx.target.folder_id].includes(row.parent_folder_id),
    "IDENTITY_CONFLICT",
  );
}

async function lookup(ctx, id) {
  const { call, target, name, folder, scope } = ctx;
  const items = await pages(
    async (tool, args) => {
      const page = await call(tool, args);
      const path = page.current_path;
      check(
        Array.isArray(path) &&
          path.length === 2 &&
          path[0]?.name === scope.name &&
          path[1]?.name === folder &&
          path.every((p) => p.kind === "folder"),
        "IDENTITY_CONFLICT",
      );
      return page;
    },
    "list_knowledge",
    target,
    "knowledge_list",
  );
  const matches = items.filter(
    (item) => (id && item.media_id === id) || (item.title ?? item.name)?.toLowerCase() === name.toLowerCase(),
  );
  if (!matches.length) return;
  const item = matches[0];
  check(
    matches.length === 1 &&
      item.kind === "media" &&
      item.title === name &&
      item.parent_folder_id === target.folder_id,
    "IDENTITY_CONFLICT",
  );
  identity(ctx, item, id ?? item.media_id);
  if (!id) check(item.media_type === ctx.type, "IDENTITY_CONFLICT");
  return item.media_id;
}

async function duplicate({ call, target, name, type }) {
  const result = await call("check_duplicates", { ...target, params: [{ name, media_type: type }] });
  const row = result.results?.[0];
  check(
    result.knowledge_base_id === target.knowledge_base_id &&
      result.folder_id === target.folder_id &&
      result.results?.length === 1 &&
      row?.name === name &&
      row.media_type === type &&
      typeof row.is_repeated === "boolean",
    "INVALID_DUPLICATE_RESULT",
  );
  return row.is_repeated;
}

async function indexed(ctx, id) {
  const rows = await pages(
    ctx.call,
    "search_knowledge",
    { knowledge_base_id: ctx.scope.base, query: ctx.name },
    "info_list",
  );
  const found = rows.filter((row) => row.media_id === id);
  for (const row of found) {
    identity(ctx, row, id);
    check(row.kind === "media", "IDENTITY_CONFLICT");
  }
  return found.length > 0;
}

async function download(ctx, media_id, result) {
  const { call, output, name, type, size, hash } = ctx;
  const batch = await call("download_files", { files: [{ name, media_id, sha256: hash }] });
  const file = batch.results?.[0];
  check(batch.cancelled === false && batch.results?.length === 1 && file?.index === 0, "INVALID_DOWNLOAD");
  check(file.status === "saved", safeCode(file.code));
  identity(ctx, file, media_id);
  const path = join(output, name);
  check(file.media_type === type && file.path === path && file.size === size, "INVALID_DOWNLOAD");
  result.download = "saved";
  result.hash = (await digest(path, size)) === hash && file.sha256 === hash;
  check(result.hash, "INTEGRITY_ERROR");
  check(!file.cleanup_failed, "CLEANUP_FAILED");
}

async function probe(ctx, media_id, source) {
  const { call, type, extension, hash, mime } = ctx;
  const args = { media_id, source };
  const original = source === "original";
  const binary = ![7, 9, 13, 20].includes(type) && extension !== "csv";
  let first;
  try {
    first = await call("read_media", { ...args, offset: 0, max_chars: 32000 });
  } catch (error) {
    const { reason } = failure(error);
    if (!original && reason === "FIELD_UNAVAILABLE") return "unavailable";
    if (original && binary && reason === "BINARY_MEDIA") return "download_only";
    throw error;
  }
  identity(ctx, first, media_id);
  check(first.source === source && first.media_type === type, "IDENTITY_CONFLICT");
  if (original && type === 9) {
    check(first.mime === mime && first.imageDigest === hash, "IMAGE_MISMATCH");
    return "image";
  }
  const field = original ? undefined : source === "summary" ? "summary" : "parsed_content";
  check(
    first.field === field &&
      (original
        ? first.format === (type === 20 ? "html" : "text")
        : first.format === "text" || (source === "parsed" && first.format === "json")),
    "FIELD_MISMATCH",
  );
  const part = await complete(
    call,
    "read_media",
    args,
    { field, media_type: type, format: first.format },
    32000,
    first,
  );
  if (original) {
    check(!binary && (part.revision === hash || sha256("\uFEFF" + part.body) === hash), "ORIGINAL_MISMATCH");
  } else if (!strings(part.body).some(Boolean)) return "empty";
  return first.format;
}

async function upload(ctx) {
  const { call, log, target, name, extension, type, size } = ctx;
  // A pending row is a durable one-shot reservation, even if the process
  // dies before it can store the server's ID. Never retry an existing row.
  const row = { at: Date.now(), status: "pending", stage: "intent", valid: true };
  log.state[extension] = row;
  await log.save();
  await log.unchanged();
  try {
    const batch = await call("upload_files", { ...target, files: [name], on_duplicate: "skip" });
    const item = batch.results?.[0];
    check(
      batch.knowledge_base_id === ctx.scope.base &&
        batch.folder_id === target.folder_id &&
        batch.results?.length === 1 &&
        item?.index === 0 &&
        statuses.includes(item.status) &&
        stages.includes(item.stage),
      "INVALID_RECEIPT",
    );
    check(
      [undefined, ctx.scope.base].includes(item.knowledge_base_id) &&
        [undefined, target.folder_id].includes(item.folder_id) &&
        [undefined, name].includes(item.file_name) &&
        [undefined, type].includes(item.media_type) &&
        [undefined, size].includes(item.file_size),
      "IDENTITY_CONFLICT",
    );
    row.stage = item.stage;
    row.status = item.status;
    row.cos = typeof item.cos_uploaded === "boolean" ? item.cos_uploaded : null;
    if (item.reason_code) row.reason = uploadCode(item.reason_code);
    if (item.receipt !== undefined) {
      check(["received", "missing_id", "unknown"].includes(item.receipt), "INVALID_RECEIPT");
      row.receipt = item.receipt;
    }
    if (item.media_id !== undefined) {
      check(
        validId(item.media_id) &&
          item.knowledge_base_id === ctx.scope.base &&
          item.folder_id === target.folder_id &&
          item.file_name === name &&
          item.media_type === type &&
          item.file_size === size,
        "INVALID_RECEIPT",
      );
      row.id = item.media_id;
    }
    check(item.status !== "verified" || (row.id && row.cos && item.stage === "verify"), "INVALID_RECEIPT");
    check(!item.close_failed, "CLEANUP_FAILED");
    check(batch.cancelled === false, "CANCELLED");
  } catch (error) {
    row.status = "unknown";
    // A secondary error (e.g. handle cleanup) cannot replace an uncertain PUT.
    if (uncertainWrites.includes(row.reason)) row.receipt_error = failure(error).reason;
    else row.reason = failure(error).reason;
  }
  await log.save();
  return row;
}

// Only the original upload can attest to the PUT. A recovered ID and matching
// bytes establish current state, never the outcome of an earlier request.
function uploadEvidence(row) {
  const upload = statuses.includes(row.status) ? row.status : "unknown";
  const stage = stages.includes(row.stage) ? row.stage : "unknown";
  const cos = typeof row.cos === "boolean" ? row.cos : null;
  const reason = row.reason ? uploadCode(row.reason) : undefined;
  const evidence = { upload, stage, cos, upload_reason: reason };
  if (["received", "missing_id", "unknown"].includes(row.receipt)) evidence.receipt = row.receipt;
  if (row.receipt_error) evidence.receipt_error = uploadCode(row.receipt_error);
  function outcome(status, cause, stop = true) {
    return { evidence, status, reason: cause, stop };
  }
  if (uncertainWrites.includes(reason)) return outcome("unverified", reason);
  if (mustStop(reason) || receiptErrors.includes(reason)) return outcome("failed", reason);
  if (evidence.receipt_error) return outcome("failed", evidence.receipt_error);
  if (
    (row.status !== undefined && !statuses.includes(row.status)) ||
    (row.stage !== undefined && stage === "unknown") ||
    (row.receipt !== undefined && !evidence.receipt) ||
    (row.cos != null && cos === null)
  )
    return outcome("failed", "INVALID_RECEIPT");
  if (upload === "cancelled") return outcome("failed", "CANCELLED");
  if (rejected.includes(upload)) return outcome("failed", "UPLOAD_FAILED", false);
  if (upload === "pending" || upload === "unknown" || row.receipt === "unknown")
    return outcome("unverified", reason ?? "RECONCILE_REQUIRED");
  if (cos !== true) return outcome("unverified", "COS_UPLOAD_UNCONFIRMED");
  if (upload !== "verified" || stage !== "verify" || !row.id || row.id_recovered || reason)
    return outcome("unverified", reason ?? "UPLOAD_UNCONFIRMED");
  return outcome("passed", undefined, false);
}

async function verify(ctx, result) {
  const { call, log, extension, type, name, wait, readOnly } = ctx;
  const format = ctx.formats.filter((f) => f.extension === extension);
  check(
    format.length === 1 &&
      format[0].media_type === type &&
      typeof format[0].mime === "string" &&
      format[0].mime.includes("/") &&
      Number.isSafeInteger(format[0].maxBytes),
    "FORMAT_INVENTORY_MISMATCH",
  );
  const local = await call("validate_file", { path: name });
  check(
    local.media_type === type &&
      local.extension === extension &&
      local.mime === format[0].mime &&
      Number.isSafeInteger(local.size) &&
      local.size > 0 &&
      local.size <= format[0].maxBytes &&
      (type !== 15 || (Number.isFinite(local.duration) && local.duration > 0 && local.duration <= 7200)),
    "PREFLIGHT_MISMATCH",
  );
  ctx.size = local.size;
  ctx.mime = local.mime;
  ctx.hash = await digest(join(ctx.samples, name), local.size);
  result.valid = true;

  let row = log.state[extension];
  const fresh = !row;
  result.action = fresh ? "missing" : "recheck";
  if (!row) {
    const present = await lookup(ctx);
    check(!present && !(await duplicate(ctx)), "UNTRACKED_DUPLICATE");
    check(!readOnly, "NO_UPLOAD_RECORD", "missing");
    result.action = "upload";
    row = await upload(ctx);
  }
  if (
    row.reason === "IDENTITY_CONFLICT" ||
    (fresh &&
      ["AUTH_FAILED", "BASE_NOT_ALLOWED", "PERMISSION_DENIED", "RATE_LIMITED", "CANCELLED"].includes(
        row.reason,
      ))
  )
    throw new CheckError(row.reason);

  if (!row.id && rejected.includes(row.status)) throw new CheckError("UPLOAD_FAILED");
  result.readback = "pending";
  const id = await poll(wait, () => lookup(ctx, row.id));
  check(id, row.id ? "NOT_IN_DIRECTORY" : "RECONCILE_REQUIRED", "unverified");
  // Never claim an untracked name. Lost receipts require a recorded intent,
  // an unambiguous test path and type, then a byte-for-byte match before binding.
  check(
    row.id ||
      (Number.isSafeInteger(row.at) && row.at > 0) ||
      (typeof row.at === "string" && Number.isFinite(Date.parse(row.at))),
    "RECONCILE_REQUIRED",
    "unverified",
  );
  check(
    !extensions().some((f) => f.extension !== extension && log.state[f.extension]?.id === id),
    "IDENTITY_CONFLICT",
  );
  result.directory = true;
  const info = await call("get_media_info", { media_id: id });
  identity(ctx, info, id);
  check(
    info.media_type === type &&
      [undefined, name].includes(info.file_name) &&
      [undefined, name].includes(info.title) &&
      (info.file_size === undefined || Number(info.file_size) === local.size),
    "IDENTITY_CONFLICT",
  );
  result.detail = true;
  result.fields = infoFields.filter((key) => Object.hasOwn(info, key));

  async function observe(key, task) {
    try {
      await task();
    } catch (error) {
      const { reason } = failure(error);
      result.errors[key] = reason;
      if (mustStop(reason)) throw error;
    }
  }
  await observe("download", () => download(ctx, id, result));
  if (!row.id && result.hash) {
    row.id = id;
    row.id_recovered = true;
    result.action = "reconciled";
    await log.save();
  }
  if (row.id) {
    for (const source of ["summary", "parsed", "original"]) {
      await observe(source, async () => {
        result[source] = await probe(ctx, id, source);
      });
    }
  }
  await observe("duplicate", async () => {
    result.duplicate = !!(await poll(wait, () => duplicate(ctx)));
  });
  await observe("index", async () => {
    result.index = !!(await poll(wait, () => indexed(ctx, id)));
  });
  check(!Object.keys(result.errors).length, "MEDIA_CHECK_FAILED");
  check(result.hash && row.id, "INTEGRITY_ERROR");
  check(result.index && result.duplicate, "INDEX_OR_DUPLICATE_UNCONFIRMED", "unverified");
  result.readback = "passed";
}

async function runFormat(shared, format, report) {
  const { extension, media_type: type } = format;
  const folder = group(type);
  const target = { knowledge_base_id: shared.scope.base, folder_id: shared.scope.folders[folder] };
  const result = {
    readback: "not_run",
    readback_reason: undefined,
    valid: false,
    directory: false,
    detail: false,
    fields: [],
    summary: null,
    parsed: null,
    download: null,
    hash: false,
    original: null,
    index: null,
    duplicate: null,
    errors: {},
  };
  let status = "passed",
    reason;
  try {
    await verify({ ...shared, target, folder, type, extension, name: marker + "." + extension }, result);
  } catch (error) {
    ({ status, reason } = failure(error));
    if (result.readback !== "not_run") {
      result.readback = status;
      result.readback_reason = reason;
    }
  }
  let stop = mustStop(reason) || ["STATE_CHANGED", "LIVE_CHECK_FAILED"].includes(reason);
  const row = shared.log.state[extension];
  const history = row && uploadEvidence(row);
  if (row) {
    result.upload_verification = history.status;
    result.upload_verification_reason = history.reason;
    if (history.status !== "passed") {
      if (status !== "failed") status = history.status;
      reason = history.reason;
    }
    stop ||= history.stop;
    const { action, ...checks } = result;
    Object.assign(row, checks, { verification: status, verification_reason: reason });
    await shared.log.save();
  }
  report.record("format", status, { extension, folder, ...history?.evidence, ...result, reason });
  return stop;
}

// Only the CLI uses the project root. Tests inject an isolated temporary
// workspace, a synthetic verified scope and a closed-world SDK client.
export async function runCloud(
  env,
  emit,
  { root = project, scope = verifiedScope, connect = start, wait = sleep, args = [] } = {},
) {
  const report = reporter(emit);
  let release, output, client;
  try {
    check(!env.CI && !env.GITHUB_ACTIONS && !env.NODE_TEST_CONTEXT, "ISOLATED_RUN_REQUIRED");
    check(env.IMA_LIVE_WRITE === "true", "LIVE_WRITE_REQUIRED");
    check(args.length === 0 || (args.length === 1 && args[0] === "--read-only"), "INVALID_ARGUMENTS");
    check([undefined, "true", "false"].includes(env.IMA_LIVE_READ_ONLY), "INVALID_READ_MODE");
    const readOnly = args.length === 1 || env.IMA_LIVE_READ_ONLY === "true";
    const selected = extensions(env.IMA_LIVE_EXTENSIONS);
    const cli = env.IMA_LIVE_CLI ?? join(root, "dist", "cli.js");
    check(cli.trim(), "LIVE_CLI_REQUIRED");
    const requested = resolve(cli);
    check(!/^[/\\]{2}/.test(requested), "INVALID_LIVE_CLI");
    const entry = await realpath(requested);
    check(
      !/^[/\\]{2}/.test(entry) && (await lstat(entry)).isFile() && /\.[cm]?js$/i.test(entry),
      "INVALID_LIVE_CLI",
    );
    const confirmed = await scope({ ...env, IMA_LIVE_CLI: entry });
    const { base, book, folders } = confirmed;
    const ids = [base, book, folders?.documents, folders?.images, folders?.audio];
    check(ids.every(validId) && new Set(ids).size === ids.length, "INVALID_SCOPE");
    const dir = join(root, ".tmp", "round2", "private");
    const samples = join(root, ".tmp", "full-api", "samples");
    for (const path of [dir, samples]) {
      check((await lstat(path)).isDirectory() && !relative(path, await realpath(path)), "PATH_DENIED");
    }
    release = await acquire(dir);
    const log = await journal(dir, confirmed);
    // The local download tool counts as a write. Enforce cloud read-only
    // through both the registered tool list and the call-site allowlist.
    const enabled = readOnly ? tools : [...tools, "upload_files"];
    output = await mkdtemp(join(await realpath(tmpdir()), "ima-cloud-"));
    client = await connect(
      entry,
      childEnv(
        env,
        {
          mode: "media",
          auto: true,
          mutation: true,
          base,
          samples,
          tools: enabled,
        },
        output,
      ),
    );
    const call = await openTools(client, enabled);
    const { formats } = await call("get_supported_formats");
    check(Array.isArray(formats), "FORMAT_INVENTORY_MISMATCH");
    report.observe("scope", { selected: selected.length, cloud_read_only: readOnly });
    for (const format of selected) {
      if (
        await runFormat(
          { call, formats, log, scope: confirmed, samples, output, readOnly, wait },
          format,
          report,
        )
      )
        break;
    }
  } catch (error) {
    const { status, reason } = failure(error);
    report.record("stopped", status, { reason });
  } finally {
    for (const close of [
      () => client?.close(),
      () => output && rm(output, { recursive: true, force: true, maxRetries: 3 }),
      () => release?.(),
    ]) {
      try {
        await close();
      } catch {
        report.record("cleanup", "failed", { reason: "CLEANUP_FAILED" });
      }
    }
  }
  return report.finish();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runCloud(process.env, (row) => console.log(JSON.stringify(row)), {
    args: process.argv.slice(2),
  });
}
