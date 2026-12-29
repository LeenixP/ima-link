// Opt-in only. Importing this module never starts a session or reads credentials.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

async function plan(mode, env, load) {
  check(Object.hasOwn(toolsByMode, mode), "UNKNOWN_MODE");
  check(!env.CI && !env.GITHUB_ACTIONS && !env.NODE_TEST_CONTEXT, "ISOLATED_RUN_REQUIRED");
  const mutation = ["write", "media", "urls"].includes(mode);
  const { IMA_LIVE_BASE_ID: base, IMA_LIVE_FOLDER_ID: folder, IMA_LIVE_NOTEBOOK_ID: book } = env;
  const name = env.IMA_LIVE_NAME || "ima-link-test";
  const folderName = env.IMA_LIVE_FOLDER_NAME || name;
  check(
    [base, book, folder].every((id) => id === undefined || validId(id)) &&
      name.trim() &&
      folderName.trim() &&
      (!folder || (base && folder !== base && env.IMA_LIVE_ROOT !== "true")),
    "INVALID_SCOPE",
  );
  if (mutation) {
    check(env.IMA_LIVE_WRITE === "true" && base, "ISOLATED_WRITE_SCOPE_REQUIRED");
    check(folder || env.IMA_LIVE_ROOT === "true", "TEST_FOLDER_REQUIRED");
  }
  if (mode === "recording" || mode === "write") check(book, "TEST_NOTEBOOK_REQUIRED", "missing");
  const refs = mode === "recording" ? references(await load(env.IMA_LIVE_REFERENCE)) : [];
  if (refs.some(([, r]) => ["linked", "audio"].includes(r.kind)))
    check(base, "TEST_BASE_REQUIRED", "missing");
  const formats = mode === "media" ? extensions(env.IMA_LIVE_EXTENSIONS) : [];
  const urls = mode === "urls" ? publicUrls(env.IMA_LIVE_URLS) : [];
  check(
    env.IMA_OPENAPI_CLIENTID?.trim() && env.IMA_OPENAPI_APIKEY?.trim(),
    "CREDENTIALS_REQUIRED",
    "missing",
  );
  const samples = ["media", "write"].includes(mode)
    ? resolve(env.IMA_LIVE_SAMPLES || ".tmp/full-api/samples")
    : "";
  return {
    mode,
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
    IMA_ALLOW_REMOTE: String(p.mode === "urls"),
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
      caps.allowedBaseCount === Number(p.mutation) &&
      caps.localUpload === !!p.samples &&
      caps.localDownload === (p.mode === "media") &&
      caps.remote === (p.mode === "urls") &&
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
      ].some((b) => [true, "true", "1", 1].includes(b.is_shared)),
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

async function searchNote({ call, p }, note_id, query, field, time = {}) {
  const hits = await call("search_notes", {
    field,
    query,
    folder_id: p.book,
    sort_type: 1,
    max_pages: 10,
    ...time,
  });
  return hits.search_note_infos.some(
    (row) =>
      row.note_id === note_id &&
      inBook(row, p.book) &&
      (time.from_ms === undefined || (row.create_time >= time.from_ms && row.create_time < time.before_ms)),
  );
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

function ordered(text, parts) {
  let start = 0;
  for (const part of parts) {
    const pos = text.indexOf(part, start);
    if (pos < 0) return false;
    start = pos + part.length;
  }
  return true;
}

async function writeNotes(ctx) {
  const { p, call, report } = ctx;
  const images = ["png", "jpg", "webp"];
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
  const title = marker + " " + new Date().toISOString().replace(/[:.]/g, "-");
  const first = "RK3568 双千兆以太网 <>& 中文📓";
  const content = "# " + title + "\n" + first + "\n" + "技术验证 ".repeat(1050);
  const before = await notes(call, p.book);
  async function confirmNew(id, expected) {
    check(validId(id) && !before.some((n) => n.note_id === id), "INVALID_RECEIPT");
    const items = (await notes(call, p.book)).filter((row) => row.note_id === id);
    check(
      items.length === 1 && inBook(items[0], p.book) && items[0].title.includes(expected),
      "NOTE_NOT_IN_TEST_BOOK",
    );
  }
  const created = await call("create_note", { folder_id: p.book, content });
  receipt(created);
  const { note_id } = created;
  await confirmNew(note_id, title);
  report.record("create", "passed");
  const append = ["RS485 追加一", "MIPI CSI 追加二"];
  for (const [index, text] of append.entries()) {
    const result = await call("append_note", { note_id, content: text });
    receipt(result);
    check(result.note_id === note_id, "IDENTITY_CONFLICT");
    report.record("append", "passed", { index });
  }
  for (const json of [false, true]) {
    const part = await complete(call, json ? "get_note_structure" : "get_note", { note_id }, {}, 1000);
    const text = strings(part.body).join("\n");
    check(
      part.pages > 1 &&
        ordered(text, [first, ...append]) &&
        text.split("技术验证").length === 1051 &&
        append.every((s) => text.split(s).length === 2),
      "NOTE_CONTENT_MISMATCH",
    );
    report.record("read_back", "passed", { json, pages: part.pages });
  }
  for (const [field, query] of [
    ["title", title],
    ["content", append[1]],
  ]) {
    const found = await searchNote(ctx, note_id, query, field);
    report.record("search_after_write", found ? "passed" : "unverified", { field, found });
  }
  const richTitle = title + " 图文";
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
  for (const ext of images)
    blocks.push(
      { type: "image", source: marker + "." + ext },
      { type: "text", text: "\n图示 " + ext + "\n" },
    );
  const rich = await call("create_rich_note", { folder_id: p.book, blocks });
  check(
    ["verified", "accepted_unverified"].includes(rich.status) &&
      rich.note_id !== note_id &&
      rich.completed_batches === blocks.length &&
      rich.total_batches === blocks.length &&
      rich.batches?.length === blocks.length &&
      rich.batches.every(
        (b, i) =>
          b.index === i + 1 &&
          b.type === blocks[i].type &&
          (b.status === "verified" ||
            (b.status === "accepted_unverified" &&
              b.reason_code === (b.type === "image" ? "IMAGE_RENDER_UNVERIFIED" : "MARKDOWN_TRANSFORMED"))),
      ),
    "RECONCILE_BEFORE_CONTINUING",
  );
  await confirmNew(rich.note_id, richTitle);
  const part = await complete(call, "get_note_structure", { note_id: rich.note_id });
  const text = strings(part.body).join("\n");
  check(
    ordered(text, ["接口", "路数", "RS485", "4", "uname -a", ...images.map((ext) => "图示 " + ext)]),
    "RICH_CONTENT_MISMATCH",
  );
  report.record("rich_readback", "passed", { batches: blocks.length, ordered_labels: true });
  report.record("image_rendering", "unverified", { requires_client: true });
  const linked = await call("add_note_to_knowledge", {
    ...p.target,
    note_id: rich.note_id,
    title: richTitle,
  });
  receipt(linked);
  const info = await verifyMedia(ctx, linked.media_id, 11, await listing(call, p.target), richTitle);
  check(linked.note_id === rich.note_id && info.note_id === rich.note_id, "IDENTITY_CONFLICT");
  report.record("link", "passed");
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

async function urls(ctx) {
  const { call, p, report } = ctx;
  const seen = new Set();
  report.observe("url_scope", {
    selected: p.urls.length,
    second_group: p.urls.length - 1,
    multiple_in_batch: p.urls.length > 2,
  });
  for (const start of [0, 1]) {
    const group = start ? p.urls.slice(1) : p.urls.slice(0, 1);
    const data = await call("import_urls", { ...p.target, urls: group });
    check(
      data.cancelled === false &&
        data.results?.length === group.length &&
        data.results.every((row, i) => row?.index === i),
      "INVALID_RECEIPT",
    );
    let stop = false;
    for (const row of data.results) {
      const result = { index: start + row.index, media_id: validId(row.media_id), batch: start === 1 };
      try {
        receipt(row);
        const { media_id, media_type } = row;
        check(
          !seen.has(media_id) && [1, 2, 3, 4, 5, 6, 7, 9, 13, 14, 15, 20, 21].includes(media_type),
          "INVALID_RECEIPT",
        );
        seen.add(media_id);
        const url = new URL(group[row.index]);
        const article = url.hostname === "mp.weixin.qq.com" && /^\/s(?:$|\/)/.test(url.pathname);
        if (article || [2, 6].includes(media_type))
          check(media_type === (article ? 6 : 2) && row.ret_code === 0, "INVALID_RECEIPT");
        else check(row.cos_uploaded === true, "INVALID_RECEIPT");
        result.media_type = media_type;
        const info = await verifyMedia(ctx, media_id, media_type, await listing(call, p.target), null);
        result.directory = true;
        result.has_processing_status = info.status !== undefined;
        await probeAll(ctx, info, result);
        report.record("url", "passed", result);
      } catch (error) {
        const { status, reason } = failure(error);
        report.record("url", status, { ...result, reason });
        if (mustStop(reason)) stop = true;
      }
    }
    if (stop) break;
  }
}

export async function runLive(mode, env, emit, start = connect, load = loadReference) {
  const report = reporter(emit);
  let session;
  try {
    const p = await plan(mode, env, load);
    session = await start(env, p);
    const call = await openTools(session, p, report);
    const ctx = { p, report, call, output: session.output };
    ctx.dir = await locate(ctx);
    if (mode === "recording") await recordings(ctx);
    if (mode === "write") await writeNotes(ctx);
    if (mode === "media") await media(ctx);
    if (mode === "urls") await urls(ctx);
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
  process.exitCode = await runLive(mode, process.env, (row) => console.log(JSON.stringify(row)));
}
