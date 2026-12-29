import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// 只经 stdio 访问服务端，允许把入口指向仓库外安装的制品。
const bin = process.env.IMA_TEST_BIN
  ? resolve(process.env.IMA_TEST_BIN)
  : fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const preload = new URL("./extended-preload.mjs", import.meta.url).href;
const defaults = [
  "ima_list_notebooks",
  "ima_list_notes",
  "ima_search_notes",
  "ima_get_note",
  "ima_search_knowledge_bases",
  "ima_get_knowledge_bases",
  "ima_list_addable_bases",
  "ima_list_knowledge",
  "ima_search_knowledge",
  "ima_get_media_info",
  "ima_read_knowledge_note",
  "ima_get_notes",
  "ima_get_note_structure",
  "ima_get_recording_evidence",
  "ima_get_capabilities",
  "ima_get_supported_formats",
  "ima_check_connection",
  "ima_read_media",
  "ima_check_duplicates",
  "ima_search_all",
  "ima_get_tree",
];
const writes = [
  "ima_create_note",
  "ima_append_note",
  "ima_add_note_to_knowledge",
  "ima_link_content",
  "ima_create_rich_note",
  "ima_append_rich_note",
  "ima_create_notes",
  "ima_download_files",
  "ima_export_notes",
  "ima_upload_files",
  "ima_import_directory",
  "ima_import_urls",
];
const all = [...defaults, "ima_validate_file", ...writes];
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const pngHash = "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460";
const note = { note_id: "fixture" };
const expected = { id: "9876543210123456789", "段落/备注": ["📓合成原句", "中文"] };
const safe = (value) =>
  assert.doesNotMatch(
    JSON.stringify(value),
    /synthetic-(openapi|signature|media|private|allowed)|fixture\.ima\.qq\.com|q-signature/i,
  );

async function waitFor(predicate, message) {
  const until = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < until, message);
    await delay(10);
  }
}

async function session(version, mode, run) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "ima-link 合成协议 "));
  const input = join(cwd, "示例 上传");
  const output = join(cwd, "示例 下载");
  const trace = join(cwd, "events.log");
  const events = () => readFileSync(trace, "utf8").split("\n").filter(Boolean);
  const env = {
    PATH: dirname(process.execPath),
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    TEMP: cwd,
    TMP: cwd,
    TMPDIR: cwd,
    USER: "test",
    LOGNAME: "test",
    USERNAME: "test",
    IMA_TEST_TRACE: trace,
    IMA_OPENAPI_CLIENTID: "synthetic-openapi-client",
    IMA_OPENAPI_APIKEY: "synthetic-openapi-key",
  };
  if (process.platform === "win32") {
    env.HOMEDRIVE = parse(cwd).root.slice(0, -1);
    env.HOMEPATH = cwd.slice(env.HOMEDRIVE.length);
  }
  if (mode === "full")
    Object.assign(env, {
      IMA_READ_ONLY: "false",
      IMA_ALLOWED_BASE_IDS: "synthetic-allowed",
      IMA_UPLOAD_ROOT: input,
      IMA_DOWNLOAD_ROOT: output,
      IMA_ALLOW_REMOTE: "true",
    });
  if (mode === "limited")
    Object.assign(env, {
      IMA_TOOLS:
        " ima_get_capabilities,ima_get_note_structure, ima_export_notes,ima_create_note,ima_get_capabilities ",
      IMA_DOWNLOAD_ROOT: output,
    });
  try {
    mkdirSync(input);
    mkdirSync(output);
    writeFileSync(trace, "");
    const client = new Client(
      { name: "ima-link-extended", version: "1.0.0" },
      {
        supportedProtocolVersions: [version],
        versionNegotiation: { mode: version === "2025-11-25" ? "legacy" : { pin: version } },
      },
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", preload, bin],
      cwd,
      env,
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    const errors = [];
    client.onerror = (error) => errors.push(error);
    const options = { timeout: 12000 };
    const request = (name, args, signal) =>
      client.callTool({ name, arguments: args }, { ...options, signal });
    async function call(name, args = {}, code) {
      const result = await request(name, args);
      safe(result);
      const data = result.structuredContent;
      assert.equal(result.isError ?? false, !!code, name + " " + (data?.error?.code ?? ""));
      assert.equal(data.error?.code, code, name);
      assert.equal(result.content[0].type, "text");
      // LocalStdio 将 SDK 参数错误替换为纯文本，避免回显不可信的输入键。
      if (code === "INVALID_INPUT") {
        assert.equal(result.content[0].text, data.error.message);
        assert.doesNotMatch(result.content[0].text, /非法路径/);
      } else assert.deepEqual(JSON.parse(result.content[0].text), data);
      return data;
    }
    try {
      await client.connect(transport, options);
      assert.equal(client.getNegotiatedProtocolVersion(), version);
      assert.equal(client.getServerVersion()?.name, "ima-link");
      assert.ok(client.getServerCapabilities()?.tools);
      const { tools } = await client.listTools({}, options);
      safe(tools);
      const capabilities = await call("ima_get_capabilities");
      assert.ok(!JSON.stringify(capabilities).includes("示例 "));
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(capabilities.tools.sort(), names);
      assert.equal(capabilities.readOnly, mode !== "full");
      assert.equal(capabilities.configured, true);
      for (const flag of ["localUpload", "localDownload", "mediaRead", "remote"]) {
        assert.equal(capabilities[flag], mode === "full", flag);
      }
      for (const tool of tools) {
        const read = !writes.includes(tool.name);
        assert.equal(tool.annotations.readOnlyHint, read, tool.name);
        assert.equal(tool.annotations.idempotentHint, read, tool.name);
        assert.equal(tool.annotations.destructiveHint, false, tool.name);
        assert.equal(tool.annotations.openWorldHint, true, tool.name);
        assert.ok(tool.description?.trim(), tool.name);
        assert.equal(tool.inputSchema.type, "object", tool.name);
        assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
        for (const [key, field] of Object.entries(tool.inputSchema.properties)) {
          assert.ok(field.description?.trim(), tool.name + "." + key);
        }
      }
      assert.deepEqual(events(), []);
      const progress = [];
      const observe = (name, args) =>
        client.callTool(
          { name, arguments: args },
          { ...options, onprogress: (event) => progress.push(event) },
        );
      await run({ names, call, request, input, output, events, observe, progress });
    } finally {
      await client.close();
    }
    safe(stderr);
    assert.deepEqual(errors, []);
    assert.ok(!events().includes("unexpected"), "出现未许可的网络请求");
    const processes = readFileSync(trace + ".processes", "utf8")
      .trim()
      .split("\n");
    const pids = processes.filter((row) => row.endsWith(" start")).map((row) => row.split(" ")[0]);
    assert.ok(pids.length > 0);
    assert.equal(processes.at(-1), pids.at(-1) + " exit-0", "实际服务进程必须正常退出");
    for (const pid of pids) {
      const exits = processes.filter((row) => row.startsWith(pid + " exit-"));
      // Windows TerminateProcess does not run JS exit handlers when the SDK
      // tears down the disposable discovery probe. Check OS liveness as well.
      if (pid !== pids.at(-1) && version === "2026-07-28" && process.platform === "win32" && !exits.length) {
        assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" }, "发现进程仍然存活");
      } else assert.deepEqual(exits, [pid + " exit-0"]);
    }
    assert.ok(!readdirSync(cwd).some((name) => name.startsWith(".ima-link-")));
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function readOnly({ names, call, request, events, observe, progress }) {
  assert.equal(names.length, 21);
  assert.deepEqual(names, [...defaults].sort());
  const { formats } = await call("ima_get_supported_formats");
  assert.equal(new Set(formats.map((f) => f.extension)).size, 22);
  await assert.rejects(request("ima_export_notes", { notes: [{ ...note, name: "越权.txt" }] }), {
    code: -32602,
  });
  await call("ima_get_note_structure", { ...note, pointer: "非法路径" }, "INVALID_INPUT");
  assert.deepEqual(events(), []);
  await call("ima_read_media", { media_id: "image" }, "REMOTE_DISABLED");
  assert.deepEqual(events(), ["media-image"], "默认模式不得获取原件");

  const root = await call("ima_get_note_structure", note);
  assert.deepEqual(root.value, expected);
  assert.deepEqual(JSON.parse(root.content), expected);
  assert.equal(root.revision, sha256(root.content));
  const evidence = await call("ima_get_recording_evidence", { ...note, markers: ["合成纪要", "合成原句"] });
  const observed = await observe("ima_get_recording_evidence", {
    ...note,
    markers: ["合成纪要", "合成原句"],
  });
  assert.deepEqual(observed.structuredContent, evidence);
  assert.deepEqual(
    progress.map((p) => [p.progress, p.message]),
    [
      [1, "get_doc_content"],
      [2, "get_doc_content"],
    ],
  );
  assert.equal(evidence.partial, false);
  const { text, json } = evidence.sources;
  assert.equal(text.target_content_format, 0);
  assert.deepEqual(
    text.hits.map((h) => h.marker),
    ["合成纪要"],
  );
  assert.equal(json.target_content_format, 2);
  assert.equal(json.revision, root.revision);
  assert.deepEqual(json.hits, [
    { marker: "合成原句", pointer: "/段落~1备注/0", location: "value", offset: 1 },
  ]);
  const params = { ...note, pointer: json.hits[0].pointer, view: "text", revision: json.revision };
  const first = await call("ima_get_note_structure", { ...params, max_chars: 1 });
  assert.equal(first.content, "📓");
  assert.equal(first.next_offset, 1);
  assert.equal(first.is_end, false);
  const last = await call("ima_get_note_structure", { ...params, offset: first.next_offset });
  assert.equal(last.content, "合成原句");
  assert.equal(last.is_end, true);
  await call("ima_get_note_structure", { ...params, revision: "0".repeat(64) }, "NOTE_CHANGED");
}

async function limited({ names, request, call, output, events }) {
  assert.deepEqual(names, ["ima_get_capabilities", "ima_get_note_structure"]);
  for (const [name, args] of [
    ["ima_get_note", note],
    ["ima_create_note", { content: "图前" }],
    ["ima_export_notes", { notes: [{ ...note, name: "越权.txt" }] }],
  ])
    await assert.rejects(request(name, args), { code: -32602 });
  assert.deepEqual(events(), []);
  assert.deepEqual(readdirSync(output), []);
  assert.deepEqual((await call("ima_get_note_structure", note)).value, expected);
  assert.deepEqual(events(), ["note-2"]);
}

async function media({ names, call, request, output, events }) {
  assert.equal(names.length, 34);
  assert.deepEqual(names, [...all].sort());
  const image = await request("ima_read_media", { media_id: "image" });
  safe(image);
  assert.equal(image.isError ?? false, false);
  assert.deepEqual(
    image.content.map((block) => block.type),
    ["text", "image"],
  );
  const [text, block] = image.content;
  assert.deepEqual(JSON.parse(text.text), image.structuredContent);
  assert.equal(image.structuredContent.media_type, 9);
  assert.equal(image.structuredContent.size, 68);
  assert.equal(block.mimeType, "image/png");
  const bytes = Buffer.from(block.data, "base64");
  assert.equal(sha256(bytes), pngHash);
  assert.deepEqual(events(), ["media-image", "lookup", "image"]);
  const name = "原始 图片.png";
  const saved = await call("ima_download_files", { files: [{ media_id: "image", name, sha256: pngHash }] });
  assert.equal(saved.results[0].status, "saved");
  assert.equal(saved.results[0].sha256, pngHash);
  assert.deepEqual(readFileSync(join(output, name)), bytes);
  assert.deepEqual(events().slice(3), ["media-image", "lookup", "image"]);

  const notes = ["会议 记录.txt", "已占用.txt", "内容📓.json"].map((name) => ({ ...note, name }));
  writeFileSync(join(output, notes[1].name), "不可覆盖");
  const batch = await call("ima_export_notes", { notes });
  assert.equal(batch.processed, 3);
  assert.deepEqual(
    batch.results.map((item) => item.status),
    ["saved", "failed", "saved"],
  );
  assert.equal(batch.results[1].code, "FILE_EXISTS");
  assert.equal(readFileSync(join(output, notes[1].name), "utf8"), "不可覆盖");
  for (const i of [0, 2]) {
    const item = batch.results[i];
    assert.equal(item.path, join(output, notes[i].name));
    const body = readFileSync(item.path, "utf8");
    safe(body);
    assert.equal(item.sha256, sha256(body));
    assert.equal(item.size, Buffer.byteLength(body));
    if (i === 0) assert.equal(body, "合成纪要📓 [已隐藏]");
    else assert.deepEqual(JSON.parse(body), expected);
  }
  assert.deepEqual(readdirSync(output).sort(), [...notes.map((item) => item.name), name].sort());
}

async function localImage({ call, input, events }) {
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  assert.equal(sha256(bytes), pngHash);
  const path = join(input, "技术 图片📓.png");
  writeFileSync(path, bytes);
  await call("ima_validate_file", { path: "../events.log" }, "PATH_DENIED");
  const checked = await call("ima_validate_file", { path });
  assert.equal(checked.media_type, 9);
  assert.equal(checked.size, bytes.length);
  assert.deepEqual(events(), []);
  const rich = await call("ima_create_rich_note", {
    blocks: [
      { type: "text", text: "图前" },
      { type: "image", source: path, alt: "图" },
      { type: "text", text: "图后" },
    ],
  });
  assert.equal(rich.note_id, "created");
  assert.equal(rich.completed_batches, 3);
  assert.equal(rich.status, "accepted_unverified");
  assert.deepEqual(
    rich.batches.map((b) => b.status),
    ["verified", "accepted_unverified", "verified"],
  );
  assert.deepEqual(events(), [
    "create",
    "readback",
    "readback",
    "append-image",
    "readback",
    "readback",
    "append-text",
    "readback",
  ]);
}

async function cancel({ request, call, output, events }) {
  const controller = new AbortController();
  const files = [
    { media_id: "slow", name: "取消.png" },
    { media_id: "image", name: "未开始.png" },
  ];
  const rejected = assert.rejects(request("ima_download_files", { files }, controller.signal));
  // 确认至少一个数据块已写入临时文件，再取消，排除客户端本地提前拒绝的假阳性。
  try {
    await waitFor(() => {
      if (!events().includes("transfer-pending")) return false;
      const stage = readdirSync(output).find((name) => name.startsWith(".ima-link-"));
      return stage && statSync(join(output, stage, "partial"), { throwIfNoEntry: false })?.size === 8;
    }, "未进入部分下载状态");
  } finally {
    controller.abort();
    await rejected;
  }
  await waitFor(
    () => events().includes("transfer-aborted") && !readdirSync(output).length,
    "取消没有到达传输层或未清理临时文件",
  );
  assert.deepEqual((await call("ima_get_note_structure", note)).value, expected);
  assert.deepEqual(events(), ["media-slow", "lookup", "transfer-pending", "transfer-aborted", "note-2"]);
}

for (const version of ["2025-11-25", "2026-07-28"]) {
  test(version + " SDK 默认 21 个工具、速记线索和结构化笔记续读", () =>
    session(version, "default", readOnly),
  );
  test(version + " SDK IMA_TOOLS 仅缩小权限且隐藏工具不可调用", () => session(version, "limited", limited));
  test(version + " SDK 全权限 34 个工具、MCP 图片、原件下载和批量导出", () =>
    session(version, "full", media),
  );
  test(version + " SDK 中文路径本地预检、图文写入顺序和回读", () => session(version, "full", localImage));
  test(version + " SDK 取消流式下载、清理半成品及恢复请求", () => session(version, "full", cancel));
}
