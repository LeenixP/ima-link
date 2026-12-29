// Opt-in only. Importing this module never starts a session or reads credentials.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifiedScope } from "./setup.mjs";
import {
  CheckError,
  check,
  comparePhone,
  complete,
  extensions,
  failure,
  marker,
  mustStop,
  pages,
  phoneVerdict,
  publicUrls,
  references,
  reporter,
  safeCode,
  sha256,
  strings,
  validId,
} from "./live-checks.mjs";

const writes = new Set([
  "create_note",
  "append_note",
  "create_rich_note",
  "add_note_to_knowledge",
  "upload_files",
  "download_files",
  "import_urls",
]);
const common = [
  "check_connection",
  "get_capabilities",
  "list_notebooks",
  "list_addable_bases",
  "search_knowledge_bases",
  "get_knowledge_bases",
  "list_knowledge",
  "search_notes",
];
const toolsByMode = {
  read: [],
  recording: [
    "list_notes",
    "get_recording_evidence",
    "get_note",
    "get_note_structure",
    "get_media_info",
    "read_knowledge_note",
  ],
  write: [
    "list_notes",
    "get_note",
    "get_note_structure",
    "create_note",
    "append_note",
    "validate_file",
    "create_rich_note",
    "add_note_to_knowledge",
    "get_media_info",
  ],
  media: [
    "get_supported_formats",
    "validate_file",
    "upload_files",
    "get_media_info",
    "download_files",
    "read_media",
    "search_knowledge",
    "check_duplicates",
  ],
  urls: ["import_urls", "get_media_info", "read_media"],
};

async function loadReference(path) {
  check(path, "PHONE_REFERENCE_REQUIRED", "missing");
  const stat = await lstat(path).catch(() => undefined);
  check(stat?.isFile() && stat.nlink === 1 && stat.size <= 16 * 1024 * 1024, "INVALID_REFERENCE_FILE");
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  } catch {
    throw new CheckError("INVALID_REFERENCE_FILE");
  }
}

const autoFolders = {
  read: "notes",
  write: "notes",
  urls: "websites",
  media: "documents",
  recording: "recordings",
};

async function plan(mode, env, load, scope) {
  check(Object.hasOwn(toolsByMode, mode), "UNKNOWN_MODE");
  check(!env.CI && !env.GITHUB_ACTIONS && !env.NODE_TEST_CONTEXT, "ISOLATED_RUN_REQUIRED");
  const mutation = ["write", "media", "urls"].includes(mode);
  if (mutation) check(env.IMA_LIVE_WRITE === "true", "ISOLATED_WRITE_SCOPE_REQUIRED");
  check(
    env.IMA_OPENAPI_CLIENTID?.trim() && env.IMA_OPENAPI_APIKEY?.trim(),
    "CREDENTIALS_REQUIRED",
    "missing",
  );
  const auto = env.IMA_LIVE_AUTO === "true";
  // Resolve the entire scope together. Never fall back to manual IDs or the
  // root if setup is incomplete, and never provision from a business test.
  const state = auto ? await scope(env) : undefined;
  const name = auto ? state?.name : env.IMA_LIVE_NAME || "ima-link-test";
  const folderName = auto ? autoFolders[mode] : env.IMA_LIVE_FOLDER_NAME || name;
  const book = auto ? state?.book : env.IMA_LIVE_NOTEBOOK_ID;
  const base = auto ? state?.base : env.IMA_LIVE_BASE_ID;
  const folder = auto ? state?.folders?.[folderName] : env.IMA_LIVE_FOLDER_ID;
  check(
    [base, book, folder].every((id) => (!auto && id === undefined) || validId(id)) &&
      typeof name === "string" &&
      name.trim() &&
      folderName.trim() &&
      (!folder || (base && folder !== base && (auto || env.IMA_LIVE_ROOT !== "true"))),
    "INVALID_SCOPE",
  );
  if (mutation) {
    check(base, "ISOLATED_WRITE_SCOPE_REQUIRED");
    check(folder || env.IMA_LIVE_ROOT === "true", "TEST_FOLDER_REQUIRED");
  }
  if (mode === "recording" || mode === "write") check(book, "TEST_NOTEBOOK_REQUIRED", "missing");
  const refs = mode === "recording" ? references(await load(env.IMA_LIVE_REFERENCE)) : [];
  if (refs.some(([, r]) => ["linked", "audio"].includes(r.kind)))
    check(base, "TEST_BASE_REQUIRED", "missing");
  const formats = mode === "media" ? extensions(env.IMA_LIVE_EXTENSIONS) : [];
  const urls = mode === "urls" ? publicUrls(env.IMA_LIVE_URLS) : [];
  const samples = ["media", "write"].includes(mode)
    ? resolve(env.IMA_LIVE_SAMPLES || ".tmp/full-api/samples")
    : "";
  return {
    mode,
    auto,
    mutation,
    base,
    book,
    folder,
    name,
    folderName,
    samples,
    refs,
    formats,
    urls,
    target: { knowledge_base_id: base, folder_id: folder },
    tools: [...common, ...toolsByMode[mode]],
  };
}

export function childEnv(env, p, downloadRoot) {
  return {
    IMA_OPENAPI_CLIENTID: env.IMA_OPENAPI_CLIENTID,
    IMA_OPENAPI_APIKEY: env.IMA_OPENAPI_APIKEY,
    IMA_READ_ONLY: String(!p.mutation),
    IMA_ALLOWED_BASE_IDS: p.mutation ? p.base : "",
    ...(p.auto ? { IMA_PRIVATE_BASE_ONLY: "true" } : {}),
    IMA_ALLOW_REMOTE: String(p.mode === "urls" && p.mutation),
    IMA_ALLOW_MEDIA_READ: String(["media", "urls"].includes(p.mode)),
    IMA_UPLOAD_ROOT: p.samples,
    IMA_DOWNLOAD_ROOT: downloadRoot,
    IMA_TOOLS: p.tools.map((tool) => "ima_" + tool).join(","),
  };
}

async function connect(env, p) {
  const entry = await realpath(env.IMA_LIVE_CLI || "dist/cli.js");
  const client = new Client({ name: "ima-link-live", version: "1.0.0" });
  const output = p.mode === "media" ? await mkdtemp(join(await realpath(tmpdir()), "ima-live-")) : "";
  async function close() {
    try {
      await client.close();
    } finally {
      if (output) await rm(output, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  try {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: childEnv(env, p, output),
      stderr: "ignore",
    });
    await client.connect(transport);
    return { client, output, close };
  } catch {
    await close();
    throw new CheckError("CONNECT_FAILED");
  }
}

async function openTools({ client }, p, report) {
  const { tools } = await client.listTools();
  const protocol = client.getNegotiatedProtocolVersion();
  check(
    /^\d{4}-\d\d-\d\d$/.test(protocol) &&
      typeof protocol === "string" &&
      tools.length === p.tools.length &&
      p.tools.every((tool) =>
        tools.some((t) => t.name === "ima_" + tool && t.annotations?.readOnlyHint === !writes.has(tool)),
      ),
    "TOOL_SCOPE_MISMATCH",
  );
  async function call(tool, args = {}) {
    check(p.tools.includes(tool), "TOOL_SCOPE_MISMATCH");
    let response;
    try {
      response = await client.callTool({ name: "ima_" + tool, arguments: args }, { timeout: 600000 });
    } catch {
      throw new CheckError(writes.has(tool) ? "RECONCILE_BEFORE_CONTINUING" : "TRANSPORT_FAILED");
    }
    const data = response?.structuredContent;
    if (response?.isError || !data || typeof data !== "object" || data.error) {
      const code = safeCode(data?.error?.code);
      if (mustStop(code)) throw new CheckError(code);
      if (writes.has(tool) && (data?.error?.status !== "failed" || code === "TOOL_FAILED"))
        throw new CheckError("RECONCILE_BEFORE_CONTINUING");
      throw new CheckError(code);
    }
    if (tool === "read_media" && data.mime) {
      const image = response.content?.find((block) => block.type === "image");
      check(image?.mimeType === data.mime && typeof image.data === "string", "INVALID_IMAGE_BLOCK");
      const bytes = Buffer.from(image.data, "base64");
      check(bytes.length > 0 && bytes.length === data.size, "INVALID_IMAGE_BLOCK");
      return { ...data, imageDigest: sha256(bytes) };
    }
    return data;
  }
  const caps = await call("get_capabilities");
  check(
    caps.configured === true &&
      caps.readOnly === !p.mutation &&
      (!p.auto || caps.privateBaseOnly === true) &&
      caps.allowedBaseCount === Number(p.mutation) &&
      caps.localUpload === !!p.samples &&
      caps.localDownload === (p.mode === "media") &&
      caps.remote === (p.mode === "urls" && p.mutation) &&
      caps.mediaRead === ["media", "urls"].includes(p.mode),
    "PERMISSION_MISMATCH",
  );
  report.record("mcp", "passed", { mode: p.mode, protocol, tools: tools.length });
  return call;
}

const listing = (call, target) => pages(call, "list_knowledge", target, "knowledge_list");
const notes = (call, book) => pages(call, "list_notes", { folder_id: book, sort_type: 1 }, "note_book_list");
const inBook = (row, book) => row.folder_id === book && row.title?.includes(marker);
const exact = (items, key, id, name) => items.some((x) => x[key] === id && x.name === name);

async function locate({ call, p, report }) {
  const { base, book, folder, name, folderName, mutation, target } = p;
  const connection = await call("check_connection", { knowledge_base_id: base });
  check(connection.authenticated === true && connection.notebooks_readable === true, "AUTH_FAILED");
  const books = await pages(call, "list_notebooks", {}, "note_folder_infos", "0");
  const addable = await pages(call, "list_addable_bases", { limit: 50 }, "addable_knowledge_base_list");
  const visible = await pages(call, "search_knowledge_bases", { query: name }, "info_list");
  const count = (rows) => rows.filter((row) => row.name === name).length;
  const latest =
    typeof connection.latest_version === "string" &&
    /^\d{1,4}(?:\.\d{1,4}){2}$/.test(connection.latest_version)
      ? connection.latest_version
      : undefined;
  report.record("read", "passed", {
    authenticated: true,
    latest,
    books: count(books),
    visible: count(visible),
    addable: count(addable),
  });
  if (book) check(exact(books, "folder_id", book, name), "TEST_NOTEBOOK_MISMATCH");
  let dir = [];
  if (base) {
    if (mutation)
      check(
        connection.locally_allowed === true &&
          connection.addable === true &&
          exact(addable, "id", base, name),
        "TEST_BASE_MISMATCH",
      );
    const details = await call("get_knowledge_bases", { ids: [base] });
    check(details.infos.length === 1 && exact(details.infos, "id", base, name), "TEST_BASE_MISMATCH");
    check(
      ![
        details.infos[0],
        ...visible.filter((b) => b.id === base),
        ...addable.filter((b) => b.id === base),
      ].some(
        (b) =>
          [b.is_shared, b.is_public].some((flag) => [true, "true", "1", 1].includes(flag)) ||
          (p.auto &&
            (b.is_personal === false ||
              (b.member_count !== undefined && String(b.member_count) !== "1") ||
              (b.base_type !== undefined && b.base_type !== "个人知识库") ||
              (b.role_type !== undefined && b.role_type !== "创建者"))),
      ),
      "SHARED_BASE_DENIED",
    );
    const root = await listing(call, { knowledge_base_id: base });
    if (folder)
      check(
        exact(
          root.filter((x) => x.kind === "folder" && (!x.parent_folder_id || x.parent_folder_id === base)),
          "folder_id",
          folder,
          folderName,
        ),
        "TEST_FOLDER_MISMATCH",
      );
    dir = folder ? await listing(call, target) : root;
  }
  if (book || base)
    report.record("test_scope", "passed", { notebook: !!book, base: !!base, subfolder: !!folder });
  if (p.mode === "read" && book) {
    for (const field of ["title", "content"]) {
      const hits = await call("search_notes", {
        folder_id: book,
        field,
        query: marker,
        sort_type: 1,
        max_pages: 10,
      });
      report.observe("search_" + field, {
        matches_in_book: hits.search_note_infos.filter((row) => row.folder_id === book).length,
        complete_page: hits.is_end === true,
      });
    }
  }
  return dir;
}

async function verifyMedia({ call, p }, media_id, media_type, dir, title) {
  check(validId(media_id) && Number.isSafeInteger(media_type), "INVALID_RECEIPT");
  const parent = p.folder ?? p.base;
  const matches = dir.filter((item) => item.kind === "media" && item.media_id === media_id);
  check(matches.length === 1, "MEDIA_NOT_IN_TEST_DIRECTORY");
  const item = matches[0];
  check(
    item.parent_folder_id === parent &&
      (item.media_type === undefined || item.media_type === media_type) &&
      (title === undefined ? item.title?.includes(marker) : title === null || item.title === title),
    "IDENTITY_CONFLICT",
  );
  const info = await call("get_media_info", { media_id });
  check(
    info.media_id === media_id &&
      info.media_type === media_type &&
      (info.knowledge_base_id === undefined || info.knowledge_base_id === p.base) &&
      (info.parent_folder_id === undefined || info.parent_folder_id === parent),
    "IDENTITY_CONFLICT",
  );
  return info;
}

async function searchNote({ call, p }, note_id, query, field, time = {}, title) {
  // An empty filtered page need not be the end of the upstream search.
  let start = 0;
  for (let page = 0; page < 10; page++) {
    const hits = await call("search_notes", {
      field,
      query,
      folder_id: p.book,
      sort_type: 1,
      start,
      end: start + 20,
      max_pages: 1,
      ...time,
    });
    check(
      Array.isArray(hits.search_note_infos) &&
        typeof hits.is_end === "boolean" &&
        (hits.match_field === undefined || hits.match_field === field),
      "INVALID_PAGE",
    );
    for (const row of hits.search_note_infos) {
      if (row.note_id !== note_id) continue;
      check(inBook(row, p.book) && (title === undefined || row.title === title), "IDENTITY_CONFLICT");
      if (
        time.from_ms === undefined ||
        (Number.isSafeInteger(row.create_time) &&
          row.create_time >= time.from_ms &&
          row.create_time < time.before_ms)
      )
        return true;
    }
    if (hits.is_end) return false;
    check(hits.next_start === start + 20, "INVALID_CURSOR");
    start = hits.next_start;
  }
  return false;
}

async function phone(ctx, row, ref, index) {
  const { call, report, dir } = ctx;
  const { note_id, create_time } = row;
  const day = Math.floor(create_time / 86400000) * 86400000;
  const time = { from_ms: ref.from_ms ?? day, before_ms: ref.before_ms ?? day + 86400000 };
  const dated =
    Number.isSafeInteger(create_time) &&
    create_time > 0 &&
    create_time >= time.from_ms &&
    create_time < time.before_ms;
  const found = dated && (await searchNote(ctx, note_id, marker, "title", time));
  report.record("phone_lookup", found ? "passed" : "failed", {
    index,
    dated,
    found,
    explicit_window: !!ref.before_ms,
  });
  if (ref.before_ms && !dated) return;
  const data = await call("get_recording_evidence", { note_id });
  check(data.note_id === note_id, "IDENTITY_CONFLICT");
  const results = [];
  let textRevision;
  for (const source of ["text", "json"]) {
    const evidence = data.sources?.[source];
    const json = source === "json";
    if (evidence?.error) {
      const reason = safeCode(evidence.error.code);
      check(!mustStop(reason), reason);
      report.record("source_unavailable", "unverified", { index, source, reason });
      continue;
    }
    check(
      evidence?.target_content_format === (json ? 2 : 0) &&
        Array.isArray(evidence.hits) &&
        typeof evidence.revision === "string" &&
        Number.isSafeInteger(evidence.total_chars),
      "INVALID_EVIDENCE",
    );
    const part = await complete(call, json ? "get_note_structure" : "get_note", { note_id }, evidence);
    if (!json) textRevision = part.revision;
    const result = comparePhone(part.body, ref, json);
    results.push(result);
    report.observe("phone_comparison", {
      index,
      source,
      pages: part.pages,
      literal_hits: evidence.hits.length,
      first_hit_page_complete: evidence.is_end === true,
      ...result,
    });
  }
  const { status, ...comparison } = phoneVerdict(ref, results);
  report.record("phone_sample", status, { index, kind: ref.kind, ...comparison });
  if (ref.kind === "linked") {
    const info = await verifyMedia(ctx, ref.media_id, 11, dir);
    check(info.note_id === note_id, "IDENTITY_CONFLICT");
    const linked = await complete(call, "read_knowledge_note", { media_id: ref.media_id }, { note_id });
    check(textRevision && linked.revision === textRevision, "LINKED_TEXT_MISMATCH");
    report.record("linked_media", "passed", { index, matched_note: true, same_text: true });
  }
}

async function recordings(ctx) {
  const { p, call, report, dir } = ctx;
  const rows = await notes(call, p.book);
  const count = (kind) => p.refs.filter(([, ref]) => ref.kind === kind).length;
  report.observe("recording_scope", {
    phone: count("phone"),
    linked: count("linked"),
    multi: count("multi"),
    audio: count("audio"),
    markdown: count("markdown"),
  });
  for (const [index, [id, ref]] of p.refs.entries()) {
    try {
      if (ref.kind === "audio") {
        await verifyMedia(ctx, id, 15, dir);
        report.record("audio_control", "passed", { index });
        continue;
      }
      const matches = rows.filter((row) => row.note_id === id);
      check(matches.length, "SAMPLE_NOT_FOUND", "missing");
      check(matches.length === 1 && inBook(matches[0], p.book), "IDENTITY_CONFLICT");
      if (ref.kind === "markdown") {
        const note = await complete(call, "get_note", { note_id: id });
        check(note.body.includes(marker), "CONTROL_MISMATCH");
        report.record("markdown_control", "passed", { index });
        continue;
      }
      await phone(ctx, matches[0], ref, index);
    } catch (error) {
      const { status, reason } = failure(error);
      report.record("recording_error", status, { index, reason });
      if (mustStop(reason)) break;
    }
  }
}

function receipt(row) {
  const reason = safeCode(row?.reason_code ?? row?.code);
  check(!mustStop(reason), reason);
  check(!row?.cleanup_failed && !row?.close_failed, "RECONCILE_BEFORE_CONTINUING");
  if (row?.status === "skipped_duplicate") throw new CheckError("SKIPPED_DUPLICATE", "unverified");
  if (row?.status === "failed") throw new CheckError(reason);
  check(
    row?.status === "verified",
    "RECONCILE_BEFORE_CONTINUING",
    row?.status === "accepted_unverified" ? "unverified" : "failed",
  );
}

// Only the CLI supplies the repository root. Two immutable files per step:
// an exclusive claim before sending, then a receipt after independent checks.
// A crash, concurrent run or missing receipt must never trigger a second POST.
const noteSteps = ["create", "append1", "append2", "rich", "link"];
const urlStep = (raw) => sha256(new URL(raw).href);
const digestPattern = /^[a-f0-9]{64}$/;

async function savedRecord(path) {
  const stat = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return;
  check(stat.isFile() && stat.nlink === 1 && stat.size <= 128 * 1024, "UNSAFE_LIVE_RECORD");
  const file = await open(path, "r");
  try {
    const current = await file.stat();
    check(
      current.isFile() && current.ino === stat.ino && current.nlink === 1 && current.size === stat.size,
      "UNSAFE_LIVE_RECORD",
    );
    const value = JSON.parse(await file.readFile("utf8"));
    check(value && typeof value === "object" && !Array.isArray(value), "INVALID_LIVE_RECORD");
    return value;
  } finally {
    await file.close();
  }
}

async function exclusiveRecord(path, value) {
  const file = await open(path, "wx", 0o600).catch((error) => {
    if (error.code === "EEXIST") throw new CheckError("LIVE_STEP_ALREADY_CLAIMED", "unverified");
    throw error;
  });
  try {
    await file.writeFile(JSON.stringify(value) + "\n");
    await file.sync();
  } finally {
    await file.close();
  }
}

async function liveJournal(root, p, env) {
  let dir = root;
  for (const part of [".tmp", "live-intents"]) {
    dir = join(dir, part);
    await mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    const stat = await lstat(dir);
    check(
      stat.isDirectory() &&
        (process.platform === "win32" ||
          part === ".tmp" ||
          ((stat.mode & 0o077) === 0 && stat.uid === process.getuid())),
      "UNSAFE_LIVE_DIRECTORY",
    );
  }
  const notes = p.mode === "write";
  // A changed target must not silently recreate notes in the same book.
  const key = sha256(
    JSON.stringify([env.IMA_OPENAPI_CLIENTID.trim(), p.mode, notes ? p.book : [p.base, p.folder]]),
  );
  const scope = sha256(JSON.stringify([key, p.base, p.folder, p.book, p.name]));
  const steps = notes ? noteSteps : p.urls.map(urlStep);
  const records = new Map();
  let token = randomBytes(4).toString("hex").slice(0, 7);
  let gap = false;
  for (const step of steps) {
    const path = join(dir, sha256(key + step));
    const intent = await savedRecord(path + ".intent");
    const done = await savedRecord(path + ".verified");
    if (intent) {
      if (step === "create") token = intent.token;
      check(
        intent.scope === scope &&
          intent.step === step &&
          Array.isArray(intent.before) &&
          intent.before.every((id) => typeof id === "string" && digestPattern.test(id)) &&
          (!notes ||
            (!gap && typeof token === "string" && /^[a-f0-9]{7}$/.test(token) && intent.token === token)),
        "LIVE_SCOPE_CONFLICT",
      );
    }
    if (done)
      check(
        intent &&
          done.claim === sha256(JSON.stringify(intent)) &&
          typeof done.id === "string" &&
          digestPattern.test(done.id) &&
          !intent.before.includes(done.id) &&
          (notes || (typeof done.title === "string" && digestPattern.test(done.title))),
        "INVALID_LIVE_RECORD",
      );
    else gap = true;
    records.set(step, { path, intent, done });
  }
  const pending = steps.filter((step) => records.get(step).intent && !records.get(step).done);
  const complete = steps.every((step) => records.get(step).done);
  if (pending.length || complete) {
    p.mutation = false;
    p.samples = "";
    p.tools = p.tools.filter((tool) => !writes.has(tool) && tool !== "validate_file");
  }
  return {
    token,
    pending,
    intent: (step) => records.get(step).intent,
    id: (step) => records.get(step).done?.id,
    title: (step) => records.get(step).done?.title,
    async claim(step, before = []) {
      const slot = records.get(step);
      check(p.mutation && !slot.intent, "RECONCILE_BEFORE_CONTINUING");
      slot.intent = { scope, step, token: notes ? token : undefined, before: before.map(sha256) };
      await exclusiveRecord(slot.path + ".intent", slot.intent);
    },
    async confirm(step, id, title) {
      const slot = records.get(step);
      check(slot.intent && !slot.done && validId(id), "INVALID_RECEIPT");
      await exclusiveRecord(slot.path + ".verified", {
        claim: sha256(JSON.stringify(slot.intent)),
        id: sha256(id),
        title: title === undefined ? undefined : sha256(title),
      });
    },
  };
}

function recoveredId(items, key, digest) {
  const matches = items.filter((item) => validId(item[key]) && sha256(item[key]) === digest);
  check(matches.length === 1, "RECORDED_OBJECT_NOT_UNIQUE", "unverified");
  return matches[0][key];
}

// Only poll read operations that returned a valid page with no hit. Never
// replay a write or retry a conflicting identity, invalid cursor or RPC error.
async function pollIndex(wait, read) {
  const delays = [0, 1000, 2000, 4000, 8000, 15000];
  for (const [i, ms] of delays.entries()) {
    if (ms) await wait(ms);
    const match = await read();
    if (match) return { match, attempts: i + 1 };
  }
  return { attempts: delays.length };
}

// Acceptance fixtures have a fixed layout. Read only the expected text leaves
// and image nodes. Labels in metadata, summaries and URLs are never evidence.
function children(node, type, count) {
  check(
    node?.type === type &&
      node.text === undefined &&
      Array.isArray(node.children) &&
      node.children.length === count,
    "NOTE_STRUCTURE_MISMATCH",
  );
  return node.children;
}

function leaf(node, text) {
  check(
    node?.text === text && node.type === undefined && node.children === undefined,
    "NOTE_CONTENT_MISMATCH",
  );
}

function line(node, type, text) {
  leaf(children(node, type, 1)[0], text);
}

function documentBlocks(body, title) {
  check(Array.isArray(body) && body[0]?.meta === true, "NOTE_STRUCTURE_MISMATCH");
  line(body[0], "h1", title);
  let index = 1;
  // Allow at most one empty editor paragraph at each observed boundary.
  function skipEmpty() {
    const node = body[index];
    if (node?.type !== "p") return;
    if (node.children?.length === 0) children(node, "p", 0);
    else if (node.children?.[0]?.text === "") line(node, "p", "");
    else return;
    index++;
  }
  return {
    next: () => body[index++],
    skipEmpty,
    end() {
      skipEmpty();
      check(index === body.length, "EXTRA_NOTE_BLOCKS");
    },
  };
}

function emptyImageField(value) {
  check(Array.isArray(value) && value.length <= 1, "INVALID_CLOUD_IMAGE");
  if (value.length) leaf(value[0], "");
}

function richEvidence(body, title, labels, recover) {
  const doc = documentBlocks(body, title);
  const rows = children(doc.next(), "table", 2);
  for (const [i, values] of [
    ["接口", "路数"],
    ["RS485", "4"],
  ].entries()) {
    const cells = children(rows[i], "tr", 2);
    for (const [j, text] of values.entries()) line(children(cells[j], "td", 1)[0], "p", text);
  }
  const code = doc.next();
  line(children(code, "code_block", 1)[0], "code_line", "uname -a");
  check(code.lang === undefined || code.lang === "sh", "CODE_LANGUAGE_MISMATCH");
  const ids = new Set(),
    wrappers = new Set();
  function unique(set, id) {
    check((typeof id === "string" && !!id.trim()) || Number.isSafeInteger(id), "INVALID_IMAGE_ID");
    check(!set.has(String(id)), "DUPLICATE_IMAGE_ID");
    set.add(String(id));
  }
  for (const label of labels) {
    doc.skipEmpty();
    const wrapper = doc.next();
    const [left, image, right] = children(wrapper, "cursor-side", 3);
    leaf(left, "");
    leaf(right, "");
    check(image?.type === "cloud_image" && image.text === undefined, "INVALID_CLOUD_IMAGE");
    emptyImageField(image.children);
    if (recover || image.caption !== undefined) emptyImageField(image.caption);
    check(
      typeof image.url === "string" &&
        image.url.trim() &&
        (!recover || image.url === "[已隐藏]") &&
        ((!recover && image.mediaType === undefined) || image.mediaType === 9) &&
        ((!recover && image.isAttachment === undefined) || typeof image.isAttachment === "boolean"),
      "INVALID_CLOUD_IMAGE",
    );
    if (wrapper.id !== undefined) unique(wrappers, wrapper.id);
    unique(ids, image.id);
    doc.skipEmpty();
    line(doc.next(), "p", label);
  }
  doc.end();
  return ids.size;
}

const images = ["png", "jpg", "webp"];
const labels = images.map((ext) => "图示 " + ext);
async function checkRich(call, note_id, title, recover = false) {
  const plain = await complete(call, "get_note", { note_id });
  check(
    plain.body.trimEnd() === [title, "接口路数RS4854", "uname -a", ...labels].join(""),
    "RICH_CONTENT_MISMATCH",
  );
  const part = await complete(call, "get_note_structure", { note_id });
  return richEvidence(part.body, title, labels, recover);
}

function reportRich(report, count, recovered) {
  report.record("rich_readback", "passed", { recovered, table: true, code: true, ordered_labels: true });
  report.record("image_structure", "passed", {
    cloud_images: count,
    distinct_ids: true,
    ordered_labels: true,
  });
  report.record("image_rendering", "unverified", { requires_client: true });
}

function noteFixture(token) {
  const title = marker + "-" + token;
  const richTitle = marker + "图" + token;
  const paragraphs = ["RK3568 双千兆以太网 <>& 中文📓", ...Array(7).fill("技术验证 ".repeat(150).trimEnd())];
  const content = ["# " + title, ...paragraphs].join("\n\n");
  return { title, richTitle, paragraphs, content, append: ["RS485 追加一", "MIPI CSI 追加二"] };
}

async function checkBody(call, note_id, fixture, appended, report) {
  const { title, paragraphs, content } = fixture;
  const append = fixture.append.slice(0, appended);
  const lines = [...paragraphs, ...append];
  for (const json of [false, true]) {
    const part = await complete(call, json ? "get_note_structure" : "get_note", { note_id }, {}, 1000);
    check(part.pages > 1, "MULTIPAGE_REQUIRED");
    if (json) {
      const doc = documentBlocks(part.body, title);
      for (const text of lines) line(doc.next(), "p", text);
      doc.end();
    } else {
      const plain = part.body.replaceAll("\r\n", "\n").trimEnd();
      const expected = [title, ...lines];
      check(
        [expected.join(""), expected.join("\n"), [content, ...append].join("\n")].includes(plain),
        "NOTE_CONTENT_MISMATCH",
      );
    }
    report?.record("read_back", "passed", { json, pages: part.pages });
  }
}

async function writeNotes(ctx) {
  const { p, call, report, wait, journal } = ctx;
  if (!journal?.id("rich"))
    for (const ext of images) {
      const checkImage = await call("validate_file", { path: marker + "." + ext });
      check(
        checkImage.extension === ext &&
          checkImage.media_type === 9 &&
          checkImage.size > 0 &&
          checkImage.size < 3 * 1024 * 1024,
        "INVALID_IMAGE_FIXTURE",
      );
    }
  const fixture = noteFixture(journal?.token ?? randomBytes(4).toString("hex").slice(0, 7));
  const { title, richTitle, content, append } = fixture;
  const before = await notes(call, p.book);
  for (const [step, expected] of [
    ["create", title],
    ["rich", richTitle],
  ]) {
    check(
      !before.some((n) => n.title === expected && sha256(n.note_id) !== journal?.id(step)),
      "TITLE_CONFLICT",
    );
  }
  async function confirmNew(id, expected, recovered) {
    check(validId(id) && (recovered || !before.some((n) => n.note_id === id)), "INVALID_RECEIPT");
    const { match, attempts } = await pollIndex(wait, async () => {
      const items = (await notes(call, p.book)).filter((row) => row.note_id === id);
      if (!items.length) return;
      check(
        items.length === 1 && inBook(items[0], p.book) && items[0].title === expected,
        "NOTE_NOT_IN_TEST_BOOK",
      );
      return items[0];
    });
    check(match, "NOTE_NOT_IN_TEST_BOOK", "unverified");
    report.observe("notebook_lookup", { attempts });
    return match;
  }
  const saved = journal?.id("create");
  let note_id;
  if (saved) note_id = recoveredId(before, "note_id", saved);
  else {
    await journal?.claim("create");
    const created = await call("create_note", { folder_id: p.book, content });
    receipt(created);
    check(created.folder_id === undefined || created.folder_id === p.book, "IDENTITY_CONFLICT");
    note_id = created.note_id;
  }
  const row = await confirmNew(note_id, title, saved);
  const resumed = append.filter((_, i) => journal?.id("append" + (i + 1))).length;
  if (saved) {
    // No append until both representations match exactly the verified prefix.
    await checkBody(call, note_id, fixture, resumed, resumed === append.length ? report : undefined);
  } else await journal?.confirm("create", note_id);
  report.record("create", "passed", { recovered: !!saved });
  for (const [index, text] of append.entries()) {
    const step = "append" + (index + 1);
    if (index < resumed) {
      check(journal.id(step) === saved, "IDENTITY_CONFLICT");
      report.record("append", "passed", { index, recovered: true });
      continue;
    }
    await journal?.claim(step);
    const result = await call("append_note", { note_id, content: text });
    receipt(result);
    check(result.note_id === note_id, "IDENTITY_CONFLICT");
    await journal?.confirm(step, note_id);
    report.record("append", "passed", { index });
  }
  if (resumed < append.length) await checkBody(call, note_id, fixture, append.length, report);
  const dated = Number.isSafeInteger(row.create_time) && row.create_time > 0;
  const day = Math.floor(row.create_time / 86400000) * 86400000;
  const time = dated ? { from_ms: day, before_ms: day + 86400000 } : {};
  if (!dated) report.record("date_filter", "unverified", { reason: "MISSING_CREATE_TIME" });
  for (const [field, query] of [
    ["title", title],
    ["content", "MIPI"],
  ]) {
    const { match, attempts } = await pollIndex(wait, () =>
      searchNote(ctx, note_id, query, field, time, title),
    );
    report.record("search_after_write", match ? "passed" : "unverified", {
      field,
      found: !!match,
      attempts,
      dated,
    });
  }
  const fence = "\x60\x60\x60";
  const blocks = [
    {
      type: "text",
      text:
        "# " +
        richTitle +
        "\n\n|接口|路数|\n|---|---|\n|RS485|4|\n\n" +
        fence +
        "sh\nuname -a\n" +
        fence +
        "\n",
    },
  ];
  for (const [i, ext] of images.entries())
    blocks.push({ type: "image", source: marker + "." + ext }, { type: "text", text: labels[i] });
  const savedRich = journal?.id("rich");
  let richNote;
  if (savedRich) richNote = recoveredId(before, "note_id", savedRich);
  else {
    await journal?.claim("rich");
    const rich = await call("create_rich_note", { folder_id: p.book, blocks, verify_images: true });
    check(
      rich.status === "accepted_unverified" &&
        (rich.folder_id === undefined || rich.folder_id === p.book) &&
        rich.note_id !== note_id &&
        rich.stopped_at === undefined &&
        rich.accepted_batches === blocks.length &&
        rich.verified_batches === blocks.length - images.length &&
        rich.completed_batches === blocks.length &&
        rich.total_batches === blocks.length &&
        rich.batches?.length === blocks.length &&
        rich.batches.every(
          (b, i) =>
            b.index === i + 1 &&
            b.type === blocks[i].type &&
            (b.type === "image"
              ? b.status === "accepted_unverified" &&
                b.reason_code === "IMAGE_RENDER_UNVERIFIED" &&
                b.readback === "cloud_image"
              : b.status === "verified" && b.reason_code === undefined),
        ),
      "RECONCILE_BEFORE_CONTINUING",
    );
    richNote = rich.note_id;
  }
  await confirmNew(richNote, richTitle, savedRich);
  const count = await checkRich(call, richNote, richTitle);
  if (!savedRich) await journal?.confirm("rich", richNote);
  reportRich(report, count, !!savedRich);
  const savedLink = journal?.id("link");
  let media_id;
  if (savedLink) media_id = recoveredId(ctx.dir, "media_id", savedLink);
  else {
    check(!ctx.dir.some((item) => item.title === richTitle), "TITLE_CONFLICT");
    await journal?.claim("link");
    const linked = await call("add_note_to_knowledge", { ...p.target, note_id: richNote, title: richTitle });
    receipt(linked);
    check(
      validId(linked.media_id) &&
        linked.note_id === richNote &&
        (linked.knowledge_base_id === undefined || linked.knowledge_base_id === p.base) &&
        (linked.folder_id === undefined || linked.folder_id === p.folder) &&
        !ctx.dir.some((item) => item.media_id === linked.media_id),
      "IDENTITY_CONFLICT",
    );
    media_id = linked.media_id;
  }
  const { match, attempts } = await pollIndex(wait, async () => {
    const dir = await listing(call, p.target);
    if (!dir.some((item) => item.media_id === media_id)) return;
    return verifyMedia(ctx, media_id, 11, dir, richTitle);
  });
  check(match, "MEDIA_NOT_IN_TEST_DIRECTORY", "unverified");
  check(match.note_id === richNote, "IDENTITY_CONFLICT");
  if (!savedLink) await journal?.confirm("link", media_id);
  report.record("link", "passed", { attempts, recovered: !!savedLink });
}

// Hash the expected file inside our own directory, never a path from a receipt.
async function fileHash(root, name) {
  const path = join(root, name);
  const stat = await lstat(path, { bigint: true });
  check(stat.isFile() && stat.nlink === 1n && !relative(path, await realpath(path)), "PATH_DENIED");
  const handle = await open(path, "r");
  try {
    const current = await handle.stat({ bigint: true });
    check(current.ino === stat.ino && current.nlink === 1n && current.size === stat.size, "FILE_CHANGED");
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function probe(ctx, info, source, digest, extension) {
  const { call } = ctx;
  const { media_id, media_type } = info;
  const args = { media_id, source };
  const binary = ![2, 6, 7, 9, 13, 20].includes(media_type) && !(media_type === 5 && extension === "csv");
  try {
    const data = await call("read_media", { ...args, offset: 0, max_chars: 32000 });
    check(
      data.media_id === media_id && data.media_type === media_type && data.source === source,
      "IDENTITY_CONFLICT",
    );
    if (source === "original" && media_type === 9) {
      check(data.imageDigest && (!digest || data.imageDigest === digest), "IMAGE_MISMATCH");
      return "image";
    }
    check(["text", "html", "json"].includes(data.format), "FORMAT_MISMATCH");
    if (source !== "original")
      check(data.field === (source === "parsed" ? "parsed_content" : "summary"), "FIELD_MISMATCH");
    const part = await complete(
      call,
      "read_media",
      args,
      { format: data.format, media_type, field: data.field },
      32000,
      data,
    );
    if (!strings(part.body).some(Boolean)) {
      check(source !== "original", "EMPTY_ORIGINAL");
      return "empty";
    }
    return data.format;
  } catch (error) {
    const { reason } = failure(error);
    if (reason === "FIELD_UNAVAILABLE" && source !== "original") return "unavailable";
    if (source === "original" && reason === "BINARY_MEDIA" && binary) return "download_only";
    if (!digest && source === "original" && reason === "NO_ORIGINAL") return "unavailable";
    throw error;
  }
}

async function probeAll(ctx, info, output, digest, extension) {
  for (const source of ["summary", "parsed", "original"]) {
    output[source] = await probe(ctx, info, source, digest, extension);
  }
}

async function transfer(ctx, format, result) {
  const { call, p, output } = ctx;
  const { extension, media_type } = format;
  const name = marker + "." + extension;
  const local = await call("validate_file", { path: name });
  check(
    local.media_type === media_type && local.extension === extension && local.size > 0,
    "PREFLIGHT_MISMATCH",
  );
  result.local = true;
  const digest = await fileHash(p.samples, name);
  const upload = await call("upload_files", { ...p.target, files: [name] });
  check(
    upload.results?.length === 1 && upload.results[0]?.index === 0 && upload.cancelled === false,
    "INVALID_RECEIPT",
  );
  const row = upload.results[0];
  result.media_id = validId(row.media_id);
  result.upload = [
    "skipped_duplicate",
    "accepted_unverified",
    "partial_success",
    "unknown",
    "verified",
    "failed",
  ].includes(row.status)
    ? row.status
    : "invalid";
  if (
    [
      "open",
      "preflight",
      "authorize",
      "check_repeated_names",
      "create_media",
      "create_receipt",
      "cos",
      "add_knowledge",
      "verify",
    ].includes(row.stage)
  )
    result.stage = row.stage;
  receipt(row);
  check(
    row.file_name === name &&
      row.media_type === media_type &&
      row.file_size === local.size &&
      row.cos_uploaded === true &&
      row.knowledge_base_id === p.base &&
      row.folder_id === p.folder,
    "INVALID_RECEIPT",
  );
  const { media_id } = row;
  const info = await verifyMedia(ctx, media_id, media_type, await listing(call, p.target), name);
  result.directory = result.type = true;
  const saved = await call("download_files", { files: [{ media_id, name, sha256: digest }] });
  const file = saved.results?.[0];
  check(saved.results?.length === 1 && file?.index === 0 && file.status === "saved", safeCode(file?.code));
  check(
    !file.cleanup_failed &&
      file.media_id === media_id &&
      file.media_type === media_type &&
      file.size === local.size &&
      file.sha256 === digest &&
      file.path === join(output, name),
    "DOWNLOAD_MISMATCH",
  );
  result.download = "saved";
  result.hash_equal = (await fileHash(output, name)) === digest;
  check(result.hash_equal, "INTEGRITY_ERROR");
  await probeAll(ctx, info, result, digest, extension);
  const hits = await pages(call, "search_knowledge", { knowledge_base_id: p.base, query: name }, "info_list");
  result.search = hits.some(
    (x) =>
      x.media_id === media_id &&
      (x.media_type === undefined || x.media_type === media_type) &&
      (x.parent_folder_id === undefined || x.parent_folder_id === (p.folder ?? p.base)),
  );
  const dup = await call("check_duplicates", { ...p.target, params: [{ name, media_type }] });
  const duplicate = dup.results?.[0];
  check(
    dup.results?.length === 1 &&
      duplicate?.name === name &&
      duplicate.media_type === media_type &&
      typeof duplicate.is_repeated === "boolean",
    "INVALID_DUPLICATE_RESULT",
  );
  result.duplicate = duplicate.is_repeated;
  check(result.search && result.duplicate, "INDEX_OR_DUPLICATE_UNCONFIRMED", "unverified");
}

async function media(ctx) {
  const { call, p, report } = ctx;
  const { formats } = await call("get_supported_formats");
  check(
    Array.isArray(formats) &&
      p.formats.every(
        (f) =>
          formats.filter((row) => row.extension === f.extension && row.media_type === f.media_type).length ===
          1,
      ),
    "FORMAT_INVENTORY_MISMATCH",
  );
  report.observe("media_scope", { selected: p.formats.length, baseline: extensions().length });
  for (const format of p.formats) {
    const result = { extension: format.extension };
    try {
      await transfer(ctx, format, result);
      report.record("format", "passed", result);
    } catch (error) {
      const { status, reason } = failure(error);
      report.record("format", status, { ...result, reason });
      if (mustStop(reason)) break;
    }
  }
}

const fileTypes = new Map(extensions().map(({ extension, media_type }) => [extension, media_type]));
function urlSpec(raw, index) {
  const url = new URL(raw);
  const article = url.hostname === "mp.weixin.qq.com" && /^\/s(?:$|\/)/.test(url.pathname);
  const suffix = /\.([a-z0-9]+)$/i.exec(decodeURIComponent(url.pathname))?.[1].toLowerCase();
  // For these fixtures HTML pages use import_urls. File URLs must have
  // an explicit supported suffix; never infer the expected type from a reply.
  const file = !article && suffix !== "html" && fileTypes.has(suffix);
  return { raw, index, step: urlStep(raw), file, type: article ? 6 : file ? fileTypes.get(suffix) : 2 };
}

function checkTarget(row, p) {
  const parent = p.folder ?? p.base;
  check(
    (row.knowledge_base_id === undefined || row.knowledge_base_id === p.base) &&
      (row.folder_id === undefined || row.folder_id === parent) &&
      (row.parent_folder_id === undefined || row.parent_folder_id === parent),
    "IDENTITY_CONFLICT",
  );
}

async function checkUrl(ctx, spec, media_id, dir, batch, row) {
  const { report, journal } = ctx;
  const { index, type, file, step } = spec;
  const item = dir.find((x) => x.media_id === media_id);
  check(item, "MEDIA_NOT_IN_TEST_DIRECTORY");
  check(typeof item.title === "string" && item.title.trim(), "MISSING_MEDIA_TITLE");
  check(
    row ? row.title === undefined || row.title === item.title : journal.title(step) === sha256(item.title),
    "IDENTITY_CONFLICT",
  );
  if (file) {
    const ext = /\.([a-z0-9]+)$/i.exec(item.title)?.[1].toLowerCase();
    check(fileTypes.get(ext) === type && (!row || row.file_name === item.title), "IDENTITY_CONFLICT");
  }
  const info = await verifyMedia(ctx, media_id, type, dir, item.title);
  check(!info.title || info.title === item.title, "IDENTITY_CONFLICT");
  // Persist verified identity before optional content probes. A failed
  // download or delayed parser must never cause another URL submission.
  if (row) await journal?.confirm(step, media_id, item.title);
  const result = {
    index,
    media_id: true,
    media_type: type,
    batch,
    directory: true,
    recovered: !row,
    has_processing_status: info.status !== undefined,
  };
  await probeAll(ctx, info, result);
  report.record("url", "passed", result);
}

async function urls(ctx) {
  const { call, p, report, journal } = ctx;
  const specs = p.urls.map(urlSpec);
  const seen = new Set(ctx.dir.map((item) => item.media_id).filter(validId));
  const fresh = [];
  for (const spec of specs) {
    const id = journal?.id(spec.step);
    if (!id) fresh.push(spec);
    else await checkUrl(ctx, spec, recoveredId(ctx.dir, "media_id", id), ctx.dir, false);
  }
  report.observe("url_scope", {
    selected: p.urls.length,
    recovered: p.urls.length - fresh.length,
    second_group: Math.max(0, fresh.length - 1),
    multiple_in_batch: fresh.length > 2,
  });
  for (const start of [0, 1]) {
    const group = start ? fresh.slice(1) : fresh.slice(0, 1);
    if (!group.length) break;
    if (start) {
      for (const item of await listing(call, p.target)) if (validId(item.media_id)) seen.add(item.media_id);
    }
    for (const spec of group) await journal?.claim(spec.step, [...seen]);
    const data = await call("import_urls", { ...p.target, urls: group.map((item) => item.raw) });
    checkTarget(data, p);
    check(
      data.cancelled === false &&
        data.results?.length === group.length &&
        data.results.every((row, i) => row?.index === i),
      "INVALID_RECEIPT",
    );
    let stop = false;
    for (const row of data.results) {
      const spec = group[row.index];
      const result = { index: spec.index, media_id: validId(row.media_id), batch: start === 1 };
      try {
        receipt(row);
        const { media_id, media_type } = row;
        checkTarget(row, p);
        check(
          validId(media_id) &&
            !seen.has(media_id) &&
            media_type === spec.type &&
            (row.url === undefined || row.url === spec.raw),
          "INVALID_RECEIPT",
        );
        seen.add(media_id);
        check(
          spec.file
            ? row.cos_uploaded === true && Number.isSafeInteger(row.file_size) && row.file_size > 0
            : row.ret_code === 0 && !row.cos_uploaded,
          "INVALID_RECEIPT",
        );
        const { match } = await pollIndex(ctx.wait, async () => {
          const dir = await listing(call, p.target);
          if (dir.some((item) => item.media_id === media_id)) return dir;
        });
        check(match, "MEDIA_NOT_IN_TEST_DIRECTORY");
        await checkUrl(ctx, spec, media_id, match, result.batch, row);
      } catch (error) {
        const { status, reason } = failure(error);
        report.record("url", status, { ...result, reason });
        if (mustStop(reason)) stop = true;
      }
    }
    if (stop) break;
  }
}

// Reconcile uncertain commands through a read-only MCP session. A matching
// name or a newly visible entry alone cannot authenticate a lost receipt.
async function reconcile(ctx) {
  const { journal, call, p, report, dir } = ctx;
  if (p.mode === "urls") {
    for (const spec of p.urls.map(urlSpec)) {
      if (!journal.pending.includes(spec.step)) continue;
      const before = new Set(journal.intent(spec.step).before);
      const candidates = dir.filter(
        (entry) =>
          entry.kind === "media" &&
          entry.parent_folder_id === p.folder &&
          entry.media_type === spec.type &&
          validId(entry.media_id) &&
          !before.has(sha256(entry.media_id)),
      );
      report.record("reconcile_url", "unverified", { index: spec.index, candidates: candidates.length });
    }
    return;
  }
  const [step] = journal.pending;
  const fixture = noteFixture(journal.token);
  const rows = await notes(call, p.book);
  const title = ["rich", "link"].includes(step) ? fixture.richTitle : fixture.title;
  const matches = rows.filter((row) => row.folder_id === p.book && row.title === title);
  const result = { step, candidates: matches.length };
  if (step === "rich" && matches.length === 1) {
    const { note_id } = matches[0];
    const main = journal.id("create");
    check(
      !p.mutation &&
        validId(note_id) &&
        main &&
        main === journal.id("append1") &&
        main === journal.id("append2") &&
        sha256(note_id) !== main &&
        rows.filter((row) => row.note_id === note_id).length === 1 &&
        rows.filter((row) => row.title === title).length === 1,
      "IDENTITY_CONFLICT",
    );
    // Bind this pre-existing intent only to an exact, independently verified
    // document. No write tools (including add_note_to_knowledge) in this run.
    const count = await checkRich(call, note_id, title, true);
    await journal.confirm("rich", note_id);
    reportRich(report, count, true);
    report.record("reconcile_write", "passed", { ...result, recovered: true, read_only: true });
    report.record("link", "unverified", { reason: "NOT_SUBMITTED" });
    return;
  }
  if (step.startsWith("append")) {
    const id = recoveredId(matches, "note_id", journal.id("create"));
    await checkBody(call, id, fixture, step === "append1" ? 1 : 2);
    result.expected_content_visible = true;
  }
  if (step === "link") {
    const id = recoveredId(matches, "note_id", journal.id("rich"));
    const entries = dir.filter(
      (item) =>
        item.kind === "media" &&
        item.title === title &&
        item.parent_folder_id === p.folder &&
        item.media_type === 11,
    );
    result.directory_candidates = entries.length;
    if (entries.length === 1) {
      const info = await verifyMedia(ctx, entries[0].media_id, 11, dir, title);
      check(info.note_id === id, "IDENTITY_CONFLICT");
      result.link_visible = true;
    }
  }
  report.record("reconcile_write", "unverified", result);
}

export async function runLive(
  mode,
  env,
  emit,
  start = connect,
  load = loadReference,
  { scope = verifiedScope, wait = delay, cliRoot } = {},
) {
  const report = reporter(emit);
  let session;
  try {
    const p = await plan(mode, env, load, scope);
    const journal =
      cliRoot && p.auto && ["write", "urls"].includes(mode) ? await liveJournal(cliRoot, p, env) : undefined;
    session = await start(env, p);
    const call = await openTools(session, p, report);
    const ctx = { p, report, call, wait, journal, output: session.output };
    ctx.dir = await locate(ctx);
    if (journal?.pending.length) await reconcile(ctx);
    else if (mode === "recording") await recordings(ctx);
    else if (mode === "write") await writeNotes(ctx);
    else if (mode === "media") await media(ctx);
    else if (mode === "urls") await urls(ctx);
  } catch (error) {
    const { status, reason } = failure(error);
    report.record("stopped", status, { reason });
  } finally {
    try {
      await session?.close();
    } catch {
      report.record("cleanup", "failed", { reason: "CLEANUP_FAILED" });
    }
  }
  return report.finish();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv.length <= 3 ? (process.argv[2] ?? "read") : "";
  process.exitCode = await runLive(
    mode,
    process.env,
    (row) => console.log(JSON.stringify(row)),
    connect,
    loadReference,
    { cliRoot: fileURLToPath(new URL("../", import.meta.url)) },
  );
}
