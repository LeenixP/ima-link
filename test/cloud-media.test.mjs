import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formats } from "../dist/formats.js";
import { runCloud } from "../scripts/cloud-media.mjs";
import { CheckError, extensions, marker, sha256 } from "../scripts/live-checks.mjs";

// Closed-world contract tests. All bytes, API replies and paths are synthetic.
// No sample, journal, environment or CLI is taken from a live workspace.
const scope = {
  base: "synthetic-base",
  book: "synthetic-book",
  name: "ima-link-test",
  folders: { images: "synthetic-images", documents: "synthetic-documents", audio: "synthetic-audio" },
};
const { base, book } = scope;
const fakeCli = fileURLToPath(import.meta.url);
const env = {
  IMA_LIVE_WRITE: "true",
  IMA_LIVE_CLI: fakeCli,
  IMA_LIVE_EXTENSIONS: "pdf",
  IMA_OPENAPI_CLIENTID: "synthetic-client",
  IMA_OPENAPI_APIKEY: "synthetic-secret",
  IMA_ALLOW_REMOTE: "true",
  IMA_TOOLS: "ima_create_note",
  IMA_ALLOWED_BASE_IDS: "unrelated",
  IMA_ENABLE_MANAGEMENT: "true",
  IMA_FILE_PASSWORD: "synthetic-password",
};
const fromName = (name) => name.split(".").at(-1);
const filename = (ext) => marker + "." + ext;
const bytes = (ext) => Buffer.from("测试正文🧪 " + ext);
const formatFor = (ext) => formats.find((f) => f.extension === ext);
const folderFor = (ext) =>
  ["png", "jpg", "jpeg", "webp"].includes(ext)
    ? "images"
    : ["mp3", "m4a", "wav", "aac"].includes(ext)
      ? "audio"
      : "documents";
const media = (ext) => ({
  kind: "media",
  media_type: formatFor(ext).media_type,
  media_id: "synthetic-id-" + ext,
  title: filename(ext),
  parent_folder_id: scope.folders[folderFor(ext)],
  knowledge_base_id: base,
});
const existing = (ext) => ({
  id: media(ext).media_id,
  at: 123,
  status: "verified",
  stage: "verify",
  cos: true,
  hash: true,
  index: true,
  duplicate: true,
  summary: "stale",
  parsed: "stale",
});
const page = (str, offset) => {
  const chars = Array.from(str);
  const content = chars.slice(offset, offset + 6).join("");
  const next_offset = offset + Array.from(content).length;
  return {
    content,
    offset,
    next_offset,
    total_chars: chars.length,
    revision: sha256(str),
    is_end: next_offset === chars.length,
  };
};

async function fixture(t, records = {}, present = Object.keys(records)) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima-cloud-synthetic-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const dir = join(root, ".tmp", "round2", "private");
  const samples = join(root, ".tmp", "full-api", "samples");
  const file = join(dir, "media.json");
  await mkdir(dir, { recursive: true });
  await mkdir(samples, { recursive: true });
  await Promise.all(
    extensions().map(({ extension }) => writeFile(join(samples, filename(extension)), bytes(extension))),
  );
  const save = (data) => writeFile(file, JSON.stringify(data));
  const read = async () => JSON.parse(await readFile(file, "utf8"));
  await save({ base, book, ...records });
  const objects = new Set(present);
  const hook = {};
  const calls = [],
    intents = [],
    sessions = [],
    waits = [];
  const count = (name) => calls.filter((c) => c.name === name).length;
  async function connect(entry, options) {
    const session = { entry, options, closed: false };
    sessions.push(session);
    const tools = options.IMA_TOOLS.split(",").map((name) => ({
      name,
      annotations: { readOnlyHint: !["ima_upload_files", "ima_download_files"].includes(name) },
    }));
    const handlers = {
      get_capabilities: () => ({
        configured: true,
        localUpload: true,
        localDownload: true,
        mediaRead: true,
        readOnly: false,
        remote: false,
        allowedBaseCount: 1,
      }),
      get_supported_formats: () => ({ formats }),
      validate_file({ path }) {
        const ext = fromName(path);
        return { ...formatFor(ext), size: bytes(ext).length, duration: 2 };
      },
      list_knowledge({ folder_id }) {
        const name = Object.keys(scope.folders).find((k) => scope.folders[k] === folder_id);
        return {
          knowledge_list: [...objects].map(media).filter((m) => m.parent_folder_id === folder_id),
          is_end: true,
          current_path: [
            { kind: "folder", folder_id: base, name: scope.name },
            { kind: "folder", folder_id, name, parent_folder_id: base },
          ],
        };
      },
      check_duplicates({ params, ...target }) {
        return { ...target, results: [{ ...params[0], is_repeated: objects.has(fromName(params[0].name)) }] };
      },
      async upload_files({ files, folder_id, knowledge_base_id }) {
        const ext = fromName(files[0]);
        intents.push((await read())[ext]);
        objects.add(ext);
        return {
          folder_id,
          knowledge_base_id,
          cancelled: false,
          results: [
            {
              ...media(ext),
              folder_id,
              index: 0,
              status: "verified",
              stage: "verify",
              file_name: files[0],
              file_size: bytes(ext).length,
              cos_uploaded: true,
            },
          ],
        };
      },
      get_media_info({ media_id }) {
        return {
          ...media(media_id.split("-").at(-1)),
          summary: "synthetic-summary",
          unexpected: "synthetic-secret",
        };
      },
      async download_files({ files }) {
        const [{ name }] = files;
        const ext = fromName(name);
        const path = join(options.IMA_DOWNLOAD_ROOT, name);
        await writeFile(path, bytes(ext), { flag: "wx" });
        return {
          cancelled: false,
          results: [
            {
              ...media(ext),
              index: 0,
              status: "saved",
              size: bytes(ext).length,
              path,
              sha256: sha256(bytes(ext)),
            },
          ],
        };
      },
      search_knowledge({ query }) {
        return { info_list: [media(fromName(query))], pagination: "not_provided" };
      },
      read_media({ media_id, source, offset }) {
        const ext = media_id.split("-").at(-1);
        const fields = { ...media(ext), source };
        if (source === "summary")
          return { ...fields, format: "text", field: "summary", ...page("synthetic-summary", offset) };
        if (source === "parsed")
          return {
            ...fields,
            format: "json",
            field: "parsed_content",
            ...page('{"text":"测试正文"}', offset),
          };
        if (fields.media_type === 9) return { ...fields, mime: formatFor(ext).mime, size: bytes(ext).length };
        if (["csv", "txt", "md", "markdown", "html"].includes(ext))
          return {
            ...fields,
            format: ext === "html" ? "html" : "text",
            ...page(bytes(ext).toString(), offset),
          };
        return { error: { code: "BINARY_MEDIA" } };
      },
    };
    return {
      listTools: async () => ({ tools: hook.tools?.(tools) ?? tools }),
      async callTool({ name: tool, arguments: args }) {
        const name = tool.slice(4);
        calls.push({ name, args });
        const next = () => handlers[name](args);
        const data = await (hook[name] ? hook[name](args, next) : next());
        const content =
          data.mime && name === "read_media"
            ? [
                {
                  type: "image",
                  mimeType: data.mime,
                  data: (hook.image ?? bytes(args.media_id.split("-").at(-1))).toString("base64"),
                },
              ]
            : [];
        return { structuredContent: data, content, isError: !!data.error };
      },
      async close() {
        session.closed = true;
        await hook.close?.();
      },
    };
  }

  async function run(settings = {}, args = []) {
    const events = [];
    const exit = await runCloud({ ...env, ...settings }, (event) => events.push(event), {
      root,
      args,
      scope: hook.scope ?? (async () => scope),
      connect,
      wait: async (ms) => waits.push(ms),
    });
    assert.doesNotMatch(JSON.stringify(events), /synthetic-|https:|测试正文|[a-f0-9]{64}|IMALINK-3576/);
    assert.equal(events.at(-1).exit_code, exit);
    return { exit, events, items: events.filter((e) => e.event === "format") };
  }
  return { root, samples, dir, file, save, read, objects, count, calls, intents, sessions, waits, hook, run };
}

test("22 项逐一记录意图、分目录上传并独立复核，第二次全量执行不再上传", async (t) => {
  const f = await fixture(t);
  const settings = { IMA_LIVE_EXTENSIONS: undefined };
  const first = await f.run(settings);
  assert.equal(first.exit, 0, JSON.stringify(first.events));
  assert.equal(first.items.length, 22);
  assert.equal(f.intents.length, 22);
  assert.ok(f.intents.every((r) => r.at > 0 && r.status === "pending" && r.stage === "intent" && !r.id));
  for (const { args } of f.calls.filter((c) => c.name === "upload_files")) {
    assert.equal(args.knowledge_base_id, base);
    assert.equal(args.files.length, 1);
    assert.equal(args.folder_id, scope.folders[folderFor(fromName(args.files[0]))]);
    assert.equal(args.on_duplicate, "skip");
  }
  const state = await f.read();
  for (const { extension: ext } of extensions()) {
    const row = state[ext];
    assert.equal(row.id, media(ext).media_id);
    assert.equal(row.upload_verification, "passed");
    assert.equal(row.readback, "passed");
    assert.equal(row.verification, "passed");
    assert.equal(
      row.original,
      folderFor(ext) === "images"
        ? "image"
        : ext === "html"
          ? "html"
          : ["csv", "md", "txt", "markdown"].includes(ext)
            ? "text"
            : "download_only",
    );
    assert.equal(row.parsed, "json");
    assert.equal(row.summary, "text");
    for (const k of ["cos", "valid", "directory", "detail", "hash", "index", "duplicate"])
      assert.equal(row[k], true);
    assert.equal(row.download, "saved");
    assert.ok(!row.fields.includes("unexpected"));
  }
  assert.doesNotMatch(JSON.stringify(state), /synthetic-secret|synthetic-summary|测试正文/);
  const second = await f.run(settings);
  assert.equal(second.exit, 0);
  assert.ok(second.items.every((e) => e.action === "recheck"));
  assert.equal(f.count("upload_files"), 22);
  for (const name of ["get_media_info", "download_files", "validate_file", "search_knowledge"])
    assert.equal(f.count(name), 44);
  assert.equal(f.count("check_duplicates"), 66);
  for (const { entry, options, closed } of f.sessions) {
    assert.equal(entry, fakeCli);
    assert.equal(options.IMA_ALLOWED_BASE_IDS, base);
    assert.equal(options.IMA_UPLOAD_ROOT, f.samples);
    assert.equal(options.IMA_ALLOW_REMOTE, "false");
    assert.equal(options.IMA_ENABLE_MANAGEMENT, undefined);
    assert.equal(options.IMA_FILE_PASSWORD, undefined);
    assert.equal(closed, true);
    await assert.rejects(realpath(options.IMA_DOWNLOAD_ROOT), { code: "ENOENT" });
  }
});

test("仅显式授权有效，非法参数、CI 和测试进程在检查账号前拒绝", async (t) => {
  const f = await fixture(t);
  let checked = false;
  f.hook.scope = () => {
    checked = true;
  };
  for (const setting of [
    { IMA_LIVE_WRITE: undefined },
    { IMA_LIVE_WRITE: "1", IMA_LIVE_READ_ONLY: "true" },
    { CI: "true" },
    { GITHUB_ACTIONS: "true" },
    { NODE_TEST_CONTEXT: "child" },
    { IMA_LIVE_EXTENSIONS: "txt,.TXT" },
    { IMA_LIVE_EXTENSIONS: "../pdf" },
    { IMA_LIVE_EXTENSIONS: "" },
    { IMA_LIVE_READ_ONLY: "yes" },
    { IMA_LIVE_CLI: "" },
  ])
    assert.equal((await f.run(setting)).exit, 1);
  assert.equal((await f.run({}, ["--force"])).exit, 1);
  assert.equal(checked, false);
  assert.equal(f.sessions.length, 0);
});

test("只读云端复验不注册上传，已有 ID 必做全部读取，缺少记录不得补传", async (t) => {
  const f = await fixture(t, { pdf: existing("pdf") });
  for (const [settings, args] of [
    [{ IMA_LIVE_READ_ONLY: "true" }, []],
    [{}, ["--read-only"]],
  ]) {
    const r = await f.run({ ...settings, IMA_LIVE_EXTENSIONS: ".PDF, txt" }, args);
    assert.equal(r.exit, 2);
    assert.deepEqual(
      r.items.map((row) => row.status),
      ["passed", "missing"],
    );
    assert.ok(!f.sessions.at(-1).options.IMA_TOOLS.includes("ima_upload_files"));
  }
  assert.equal(f.count("upload_files"), 0);
  assert.equal(f.count("download_files"), 2);
  assert.equal(f.count("search_knowledge"), 2);
  assert.equal((await f.read()).txt, undefined);
});

test("拒绝账号范围、目标文件夹、工具白名单和权限冲突", async (t) => {
  const f = await fixture(t);
  for (const bad of [
    () => {
      throw new CheckError("PRIVATE_OWNER_REQUIRED");
    },
    () => ({ ...scope, book: "other" }),
    () => ({ ...scope, folders: { ...scope.folders, images: base } }),
  ]) {
    f.hook.scope = bad;
    assert.equal((await f.run()).exit, 1);
  }
  assert.equal(f.sessions.length, 0);
  delete f.hook.scope;
  f.hook.tools = (tools) => [...tools, { name: "ima_upload_files" }];
  assert.equal((await f.run({}, ["--read-only"])).exit, 1);
  delete f.hook.tools;
  f.hook.get_capabilities = (_, next) => ({ ...next(), remote: true });
  assert.equal((await f.run()).exit, 1);
  assert.equal(f.count("validate_file"), 0);
});

test("回执丢失后经字节比对绑定 ID，但恢复成功不能补出上传回执", async (t) => {
  const f = await fixture(t);
  f.hook.upload_files = () => {
    throw new Error("synthetic-secret");
  };
  assert.notEqual((await f.run()).exit, 0);
  assert.equal((await f.read()).pdf.status, "unknown");
  assert.notEqual((await f.run()).exit, 0);
  f.objects.add("pdf");
  const run = await f.run();
  assert.equal(run.exit, 1);
  assert.equal(run.items[0].action, "reconciled");
  assert.equal(run.items[0].readback, "passed");
  assert.equal(run.items[0].upload_verification, "failed");
  assert.equal(run.items[0].reason, "TRANSPORT_FAILED");
  const { pdf } = await f.read();
  assert.equal(pdf.id, media("pdf").media_id);
  assert.equal(pdf.id_recovered, true);
  assert.equal(pdf.status, "unknown");
  assert.equal(pdf.reason, "TRANSPORT_FAILED");
  assert.equal(pdf.cos, undefined);
  assert.equal(f.count("upload_files"), 1);
  assert.equal(f.count("download_files"), 1);
});

test("未知状态即使无 ID、目录为空也不重传，无记录同名资料不得冒领", async (t) => {
  const f = await fixture(t, { pdf: { at: 1, status: "pending" } }, []);
  const empty = await f.run();
  assert.equal(empty.exit, 2);
  assert.equal(empty.items[0].reason, "RECONCILE_REQUIRED");
  assert.deepEqual(f.waits, [1000, 3000, 6000]);
  await f.save({ base, book });
  f.objects.add("pdf");
  assert.equal((await f.run()).items[0].reason, "UNTRACKED_DUPLICATE");
  f.objects.clear();
  f.hook.check_duplicates = (_, next) => {
    const reply = next();
    reply.results[0].is_repeated = true;
    return reply;
  };
  assert.equal((await f.run()).items[0].reason, "UNTRACKED_DUPLICATE");
  assert.equal(f.count("upload_files"), 0);
  assert.equal(f.count("get_media_info"), 0);
});

test("下载伪造 SHA 或内容不同，不绑定待核对 ID，不读取未知对象正文", async (t) => {
  const f = await fixture(t, { pdf: { at: 1, status: "unknown" } });
  f.hook.download_files = async (_, next) => {
    const reply = await next();
    await writeFile(reply.results[0].path, Buffer.alloc(bytes("pdf").length));
    return reply;
  };
  const { exit, items } = await f.run();
  assert.equal(exit, 1);
  assert.equal(items[0].errors.download, "INTEGRITY_ERROR");
  assert.equal((await f.read()).pdf.id, undefined);
  assert.equal(f.count("read_media"), 0);
  assert.equal(f.count("upload_files"), 0);
});

test("已有 ID 仍重新计算结果，单项下载失败不影响其他字段与文件", async (t) => {
  const f = await fixture(t, { pdf: existing("pdf"), txt: existing("txt") });
  f.hook.download_files = ({ files }, next) =>
    files[0].name.endsWith(".pdf")
      ? { cancelled: false, results: [{ index: 0, status: "failed", code: "NO_ORIGINAL" }] }
      : next();
  f.hook.read_media = ({ source }, next) =>
    source === "original" ? next() : { error: { code: "FIELD_UNAVAILABLE" } };
  const { exit, items } = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt" });
  assert.equal(exit, 1);
  assert.equal(items[0].errors.download, "NO_ORIGINAL");
  assert.equal(items[0].duplicate, true);
  assert.equal(items[0].index, true);
  assert.equal(items[1].status, "passed");
  const { pdf } = await f.read();
  assert.equal(pdf.hash, false);
  assert.equal(pdf.parsed, "unavailable");
  assert.equal(pdf.summary, "unavailable");
  assert.equal(pdf.original, "download_only");
  assert.equal(pdf.id, existing("pdf").id);
  assert.equal(f.count("upload_files"), 0);
});

test("目录、索引和查重延迟会有界重查，未确认索引不算成功", async (t) => {
  const f = await fixture(t, { pdf: existing("pdf") });
  f.hook.list_knowledge = (_, next) =>
    f.count("list_knowledge") === 1 ? { ...next(), knowledge_list: [] } : next();
  f.hook.check_duplicates = (_, next) => {
    const reply = next();
    reply.results[0].is_repeated = f.count("check_duplicates") > 1;
    return reply;
  };
  f.hook.search_knowledge = (_, next) =>
    f.count("search_knowledge") <= 2 ? { info_list: [], is_end: true } : next();
  assert.equal((await f.run()).exit, 0);
  assert.deepEqual(f.waits, [1000, 1000, 1000, 3000]);
  f.hook.search_knowledge = () => ({ info_list: [{ ...media("pdf"), media_id: "other" }], is_end: true });
  assert.equal((await f.run()).exit, 2);
  assert.equal((await f.read()).pdf.index, false);
});

test("目录路径、父级、文件名及详情身份冲突均拒绝后续下载", async (t) => {
  const f = await fixture(t, { pdf: existing("pdf") });
  for (const change of [
    (p) => {
      p.current_path[1].folder_id = "other";
    },
    (p) => {
      p.knowledge_list[0].parent_folder_id = "other";
    },
    (p) => {
      p.knowledge_list[0].title = "other.pdf";
    },
    (p) => {
      p.knowledge_list.push({ ...media("pdf"), media_id: "other" });
    },
  ]) {
    f.hook.list_knowledge = (_, next) => {
      const p = next();
      change(p);
      return p;
    };
    assert.equal((await f.run()).items[0].reason, "IDENTITY_CONFLICT");
  }
  delete f.hook.list_knowledge;
  f.hook.get_media_info = (_, next) => ({ ...next(), media_type: 11 });
  assert.equal((await f.run()).items[0].reason, "IDENTITY_CONFLICT");
  assert.equal(f.count("download_files"), 0);
});

test("上传回执为未知但带 ID 时先持久化，丢失目录记录时保留 ID", async (t) => {
  const f = await fixture(t);
  f.hook.upload_files = async (_, next) => {
    const response = await next();
    Object.assign(response.results[0], { status: "unknown", reason_code: "WRITE_OUTCOME_UNKNOWN" });
    f.objects.clear();
    return response;
  };
  const first = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt" });
  assert.equal(first.exit, 2);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].reason, "WRITE_OUTCOME_UNKNOWN");
  assert.equal(first.items[0].readback_reason, "NOT_IN_DIRECTORY");
  assert.equal((await f.read()).pdf.id, media("pdf").media_id);
  f.objects.add("pdf");
  const run = await f.run();
  assert.equal(run.exit, 2);
  assert.equal(run.items[0].upload, "unknown");
  assert.equal(run.items[0].upload_reason, "WRITE_OUTCOME_UNKNOWN");
  assert.equal(run.items[0].readback, "passed");
  assert.equal(run.items[0].upload_verification, "unverified");
  assert.equal((await f.read()).pdf.readback_reason, undefined);
  assert.equal(f.count("upload_files"), 1);
});

test("历史回执缺失、无效或未确认时，完整回读与上传证据分别判定并停批", async (t) => {
  const f = await fixture(t, {}, ["pdf"]);
  for (const [change, exit, reason] of [
    [{ status: "pending", stage: "intent", cos: undefined }, 2, "RECONCILE_REQUIRED"],
    [{ status: undefined, stage: undefined }, 2, "RECONCILE_REQUIRED"],
    [{ status: "unknown" }, 2, "RECONCILE_REQUIRED"],
    [{ cos: undefined }, 2, "COS_UPLOAD_UNCONFIRMED"],
    [{ cos: false }, 2, "COS_UPLOAD_UNCONFIRMED"],
    [{ cos: "true" }, 1, "INVALID_RECEIPT"],
    [{ reason: "INVALID_RECEIPT" }, 1, "INVALID_RECEIPT"],
    [{ status: "synthetic-secret" }, 1, "INVALID_RECEIPT"],
    [{ stage: "synthetic-secret" }, 1, "INVALID_RECEIPT"],
    [{ stage: "cos" }, 2, "UPLOAD_UNCONFIRMED"],
    [{ receipt: "unknown" }, 2, "RECONCILE_REQUIRED"],
    [{ status: "accepted_unverified" }, 2, "UPLOAD_UNCONFIRMED"],
    [{ status: "partial_success", stage: "add_knowledge" }, 2, "UPLOAD_UNCONFIRMED"],
  ]) {
    const original = { ...existing("pdf"), verification: "passed", ...change };
    await f.save({ base, book, pdf: original });
    const run = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt" });
    assert.equal(run.exit, exit, JSON.stringify(change));
    assert.equal(run.items.length, 1);
    const [item] = run.items;
    assert.equal(item.reason, reason);
    assert.equal(item.upload_verification, exit === 1 ? "failed" : "unverified");
    assert.equal(item.readback, "passed");
    assert.ok(item.hash && item.directory && item.detail && item.index && item.duplicate);
    const { pdf, txt } = await f.read();
    assert.equal(txt, undefined);
    for (const key of ["status", "stage", "reason", "cos", "receipt", "id", "at"])
      assert.equal(pdf[key], original[key]);
    assert.equal(pdf.readback, "passed");
    assert.equal(pdf.verification_reason, reason);
    assert.equal(pdf.verification, item.status);
  }
  assert.equal(f.count("upload_files"), 0);
});

test("COS 结果未知独立于目录、下载与清理异常，跨进程复验保持停批", async (t) => {
  const f = await fixture(t);
  const settings = { IMA_LIVE_EXTENSIONS: "pdf,txt" };
  f.hook.upload_files = async (_, next) => {
    const response = await next();
    Object.assign(response.results[0], {
      status: "unknown",
      stage: "cos",
      cos_uploaded: undefined,
      reason_code: "COS_OUTCOME_UNKNOWN",
      close_failed: true,
    });
    f.objects.clear();
    return response;
  };
  const first = await f.run(settings);
  assert.equal(first.exit, 2);
  assert.equal(first.items[0].readback_reason, "NOT_IN_DIRECTORY");
  f.objects.add("pdf");
  f.hook.download_files = () => ({ error: { code: "PERMISSION_DENIED" } });
  const denied = await f.run(settings);
  assert.equal(denied.exit, 1);
  assert.equal(denied.items[0].readback_reason, "PERMISSION_DENIED");
  delete f.hook.download_files;
  const recovered = await f.run(settings, ["--read-only"]);
  assert.equal(recovered.exit, 2);
  assert.equal(recovered.items[0].readback, "passed");
  assert.equal(recovered.items[0].hash, true);
  for (const run of [first, denied, recovered]) {
    assert.equal(run.items.length, 1);
    assert.equal(run.items[0].reason, "COS_OUTCOME_UNKNOWN");
    assert.equal(run.items[0].receipt_error, "CLEANUP_FAILED");
    assert.equal(run.items[0].upload, "unknown");
    assert.equal(run.items[0].cos, null);
  }
  const { pdf, txt } = await f.read();
  assert.equal(txt, undefined);
  assert.equal(pdf.reason, "COS_OUTCOME_UNKNOWN");
  assert.equal(pdf.verification_reason, pdf.reason);
  assert.equal(pdf.readback, "passed");
  assert.equal(pdf.stage, "cos");
  assert.equal(f.count("upload_files"), 1);
});

test("COS 未知或超时即使当次已能下载同一文件也不得继续下一项", async (t) => {
  for (const reason of ["COS_OUTCOME_UNKNOWN", "COS_TIMEOUT"]) {
    const f = await fixture(t);
    f.hook.upload_files = async (_, next) => {
      const response = await next();
      Object.assign(response.results[0], {
        status: "unknown",
        stage: "cos",
        cos_uploaded: false,
        reason_code: reason,
      });
      return response;
    };
    const run = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt" });
    assert.equal(run.exit, 2);
    assert.equal(run.items.length, 1);
    assert.equal(run.items[0].reason, reason);
    assert.equal(run.items[0].readback, "passed");
    assert.equal(run.items[0].cos, false);
    assert.equal(f.count("upload_files"), 1);
    assert.equal(f.count("validate_file"), 1);
    assert.equal((await f.read()).txt, undefined);
  }
});

test("仅有写前意图时恢复稳定 ID，后续回读不能把它升级成已验证回执", async (t) => {
  const f = await fixture(t, { pdf: { at: 1, status: "pending", stage: "intent" } });
  for (const action of ["reconciled", "recheck"]) {
    const run = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt" });
    assert.equal(run.exit, 2);
    assert.equal(run.items.length, 1);
    assert.equal(run.items[0].action, action);
    assert.equal(run.items[0].readback, "passed");
    const { pdf } = await f.read();
    assert.equal(pdf.id, media("pdf").media_id);
    assert.equal(pdf.id_recovered, true);
    assert.equal(pdf.status, "pending");
    assert.equal(pdf.cos, undefined);
  }
  assert.equal(f.count("upload_files"), 0);
});

test("回执目标冲突或明确失败按失败退出，不采用同名对象或重发", async (t) => {
  const f = await fixture(t);
  f.hook.upload_files = async ({ files }, next) => {
    const data = await next();
    if (files[0] === filename("pdf")) {
      data.results[0] = {
        index: 0,
        stage: "create_media",
        status: "failed",
        reason_code: "synthetic-secret",
      };
    } else data.results[0].folder_id = "other";
    return data;
  };
  for (let i = 0; i < 2; i++) {
    const run = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt" });
    assert.equal(run.exit, 1);
    assert.equal(run.items[0].upload_reason, "TOOL_FAILED");
    assert.equal(run.items[1].reason, "IDENTITY_CONFLICT");
  }
  assert.equal(f.count("upload_files"), 2);
  assert.equal(f.count("download_files"), 0);
});

test("禁止并发覆盖状态、损坏状态、重复 ID 和硬链接", async (t) => {
  const f = await fixture(t);
  f.hook.check_duplicates = async (_, next) => {
    await f.save({ base, book, pdf: existing("pdf") });
    return next();
  };
  assert.equal((await f.run()).events.at(-2).reason, "STATE_CHANGED");
  assert.equal((await f.read()).pdf.id, media("pdf").media_id);
  assert.equal(f.count("upload_files"), 0);
  await writeFile(f.file, "{");
  assert.equal((await f.run()).events[0].reason, "INVALID_MEDIA_STATE");
  await f.save({ base, book, pdf: existing("pdf"), txt: existing("pdf") });
  assert.equal((await f.run()).events[0].reason, "INVALID_MEDIA_ID");
  await link(f.file, join(f.dir, "alias"));
  assert.equal((await f.run()).events[0].reason, "UNSAFE_FILE");
  assert.equal(f.sessions.length, 1);
});

test("并发进程在获取锁时退出，旧进程继续完成且没有重复提交", async (t) => {
  const f = await fixture(t);
  let other;
  f.hook.upload_files = async (_, next) => {
    other = await f.run();
    return next();
  };
  assert.equal((await f.run()).exit, 0);
  assert.equal(other.exit, 1);
  assert.equal(other.events[0].reason, "MEDIA_BUSY");
  assert.equal(f.count("upload_files"), 1);
  assert.equal(f.sessions.length, 1);
});

test("文件大小、MIME、时长和硬链接检查失败时均不得创建意图", async (t) => {
  const f = await fixture(t);
  f.hook.validate_file = ({ path }, next) => {
    const modify = { pdf: { size: 1 }, txt: { mime: "text/html" }, wav: { duration: 7201 } };
    return { ...next(), ...modify[fromName(path)] };
  };
  await link(join(f.samples, filename("jpg")), join(f.samples, "alias.jpg"));
  const result = await f.run({ IMA_LIVE_EXTENSIONS: "pdf,txt,wav,jpg" });
  assert.equal(result.exit, 1);
  assert.equal(result.items.length, 4);
  assert.ok(result.items.every((item) => item.status === "failed"));
  assert.deepEqual(await f.read(), { base, book });
  assert.equal(f.count("upload_files"), 0);
});

test("MCP 图片、分页版本及原始文本内容均须独立核实", async (t) => {
  const f = await fixture(t, { png: existing("png"), txt: existing("txt") });
  f.hook.image = Buffer.alloc(bytes("png").length);
  f.hook.read_media = ({ source, offset }, next) => {
    const p = next();
    if (source === "summary" && offset) p.revision = sha256("different");
    if (source === "original" && p.format === "text") Object.assign(p, page("wrong", offset));
    return p;
  };
  const run = await f.run({ IMA_LIVE_EXTENSIONS: "png,txt" });
  assert.equal(run.exit, 1);
  assert.equal(run.items[0].errors.original, "IMAGE_MISMATCH");
  assert.equal(run.items[1].errors.original, "ORIGINAL_MISMATCH");
  assert.ok(run.items.every((r) => r.errors.summary === "PAGE_MISMATCH" && r.hash));
});

test("错误消息和上游状态不得透传，清理失败单独报告", async (t) => {
  const f = await fixture(t, {
    pdf: {
      ...existing("pdf"),
      status: "synthetic-secret",
      stage: "synthetic-private",
      reason: "synthetic-secret",
    },
  });
  f.hook.read_media = () => ({ error: { code: "synthetic-secret", message: "synthetic-private" } });
  f.hook.close = () => {
    throw new Error("synthetic-private");
  };
  const run = await f.run();
  assert.equal(run.exit, 1);
  assert.equal(run.items[0].errors.original, "TOOL_FAILED");
  assert.equal(run.events.at(-2).reason, "CLEANUP_FAILED");
  await assert.rejects(realpath(f.sessions[0].options.IMA_DOWNLOAD_ROOT), { code: "ENOENT" });
});

test("真实 SDK stdio 使用指定本地入口，合成上游只允许目录和查重查询", async (t) => {
  const f = await fixture(t);
  const entry = join(f.root, "合成 制品.mjs");
  // This disposable wrapper has no network fallback, credentials or live paths.
  const cli = new URL("../dist/cli.js", import.meta.url).href;
  await writeFile(
    entry,
    `
    globalThis.fetch = async (url, init) => {
      const req = JSON.parse(init.body);
      const api = String(url).split("/").at(-1);
      const ok = data => Response.json({ code: 0, data });
      if (api === "get_knowledge_list") return ok({
        current_path: [{ folder_id: req.knowledge_base_id, name: "ima-link-test" },
          { folder_id: req.folder_id, parent_folder_id: req.knowledge_base_id, name: "documents" }],
        is_end: true, knowledge_list: [],
      });
      if (api === "check_repeated_names") return ok({
        results: req.params.map(({ name }) => ({ name, is_repeated: false })),
      });
      throw new Error("Blocked");
    };
    await import(${JSON.stringify(cli)});
  `,
  );
  const events = [];
  const exit = await runCloud(
    { ...env, IMA_LIVE_CLI: entry, IMA_LIVE_EXTENSIONS: "txt" },
    (event) => events.push(event),
    { root: f.root, scope: async () => scope, args: ["--read-only"] },
  );
  assert.equal(exit, 2, JSON.stringify(events));
  assert.equal(events[1].reason, "NO_UPLOAD_RECORD");
  assert.equal(events[1].valid, true);
  assert.deepEqual(await f.read(), { base, book });
});
