import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, parse } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { checkPages, pages } from "../test/note-pages.mjs";

const legacy = "2025-11-25";
const modern = "2026-07-28";
const clientInfo = { name: "ima-link-smoke", version: "1.0.0" };
const temp = fileURLToPath(new URL("../.tmp/protocol/", import.meta.url));
const preload = new URL("../test/protocol-fetch.mjs", import.meta.url).href;
const credentials = {
  IMA_OPENAPI_CLIENTID: "synthetic-client-stdio",
  IMA_OPENAPI_APIKEY: "synthetic-key-stdio",
};
const reads = [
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
const writes = {
  ima_create_note: { content: "测试" },
  ima_append_note: { note_id: "read", content: "测试" },
  ima_add_note_to_knowledge: { note_id: "read", title: "测试", knowledge_base_id: "outside" },
  ima_link_content: { kind:"session", content_id:"read", title:"测试", knowledge_base_id:"outside" },
  ima_create_rich_note: { content:"测试" },
  ima_append_rich_note: { note_id:"read",content:"测试" },
  ima_create_notes: { notes:[{content:"测试"}] },
};

function checkTools({ tools }, writable) {
  checkSafe(JSON.stringify(tools));
  const expected = writable ? [...reads, ...Object.keys(writes)] : [...reads];
  assert.deepEqual(tools.map((t) => t.name).sort(), expected.sort());
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, reads.includes(tool.name), tool.name);
    assert.equal(tool.annotations?.destructiveHint, false, tool.name);
    assert.equal(tool.annotations?.idempotentHint, reads.includes(tool.name), tool.name);
    assert.equal(tool.annotations?.openWorldHint, true, tool.name);
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    for (const [key, field] of Object.entries(tool.inputSchema.properties)) {
      assert.ok(field.description?.trim(), tool.name + "." + key);
    }
    assert.ok(tool.description?.trim(), tool.name);
  }
}

function checkSafe(text) {
  for (const value of [...Object.values(credentials), "private-upstream-message"]) {
    assert.ok(!text.includes(value), "输出泄露合成凭证或上游错误原文");
  }
}

function checkResult(result, code) {
  checkSafe(JSON.stringify(result));
  assert.ok(result.content.some((c) => c.type === "text" && c.text.trim()));
  assert.equal(result.isError ?? false, !!code);
  assert.equal(result.structuredContent.error?.code, code);
  return result.structuredContent;
}

async function isolated(bin, config, run) {
  mkdirSync(temp, { recursive: true });
  const cwd = mkdtempSync(join(temp, "stdio "));
  const env = {
    USER: "smoke",
    LOGNAME: "smoke",
    USERNAME: "smoke",
    PATH: dirname(process.execPath),
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    TMP: cwd,
    TEMP: cwd,
    TMPDIR: cwd,
    XDG_CONFIG_HOME: cwd,
    XDG_CACHE_HOME: cwd,
    NPM_CONFIG_USERCONFIG: join(cwd, "user.npmrc"),
    NPM_CONFIG_GLOBALCONFIG: join(cwd, "global.npmrc"),
    NPM_CONFIG_CACHE: join(cwd, "cache"),
    NPM_CONFIG_OFFLINE: "true",
    SMOKE_TRACE: join(cwd, "fetch.log"),
    ...config,
  };
  if (process.platform === "win32") {
    const drive = parse(cwd).root.slice(0, -1);
    Object.assign(env, {
      SYSTEMROOT: process.env.SystemRoot,
      HOMEDRIVE: drive,
      HOMEPATH: cwd.slice(drive.length),
    });
  }
  try {
    writeFileSync(env.SMOKE_TRACE, "");
    const events = () => readFileSync(env.SMOKE_TRACE, "utf8").split("\n").filter(Boolean);
    await run(
      { command: process.execPath, args: ["--import", preload, bin], cwd, env, stderr: "pipe" },
      events,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

// 必须在 fetch 挂起后取消，并在 HTTP 超时之前观察到服务端的 AbortSignal。
async function waitFor(events, event) {
  const until = Date.now() + 3000;
  while (!events().includes(event)) {
    assert.ok(Date.now() < until, `未观察到 ${event}，已记录 ${events().join(", ")}`);
    await delay(10);
  }
}

function sdkClient(version) {
  return new Client(clientInfo, {
    supportedProtocolVersions: [version],
    versionNegotiation: { mode: version === legacy ? "legacy" : { pin: version } },
  });
}

// SDK 的 onclose 不提供退出码。仅在 start 同步创建进程时订阅，避免并行会话串线。
class ObservedTransport extends StdioClientTransport {
  start() {
    const created = channel("child_process");
    const observe = ({ process: child }) => {
      this.child = child;
    };
    created.subscribe(observe);
    try {
      return super.start();
    } finally {
      created.unsubscribe(observe);
    }
  }
}

// 子进程错误可能含路径、密钥或源代码。只输出固定类别，不输出原文。
function classify(stderr) {
  if (/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(stderr)) return "module-missing";
  if (/SyntaxError/.test(stderr)) return "syntax";
  if (/FATAL ERROR|Assertion failed|Fatal JavaScript/.test(stderr)) return "runtime-fatal";
  if (/ima-link 协议传输异常/.test(stderr)) return "transport";
  return stderr ? "other" : "empty";
}

function sdkFailure(error) {
  if (/ReadBuffer exceeded maximum size/.test(error.message)) return "buffer-limit";
  return ["EPIPE", "ECONNRESET"].includes(error.code) ? error.code : "other";
}

async function withSdk(params, version, run) {
  const transport = new ObservedTransport(params);
  const client = sdkClient(version);
  let stderr = "";
  transport.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const errors = [];
  client.onerror = (error) => errors.push(sdkFailure(error));
  let phase = "connect";
  let completed = 0;
  const pending = new Set();
  const options = { timeout: 10000 };
  const call = async (name, args, signal) => {
    phase = "tools/call";
    const request = { name, offset: args.offset ?? 0 };
    pending.add(request);
    try {
      const result = await client.callTool({ name, arguments: args }, { ...options, signal });
      pending.delete(request);
      completed++;
      return result;
    } finally {
      if (signal?.aborted) pending.delete(request);
    }
  };
  try {
    try {
      await client.connect(transport, options);
      assert.equal(client.getNegotiatedProtocolVersion(), version);
      phase = "tools/list";
      await run(client, call, options);
    } finally {
      await client.close();
    }
  } catch (error) {
    if (!["CONNECTION_CLOSED", "REQUEST_TIMEOUT"].includes(error?.code)) throw error;
    const { child } = transport;
    const details = {
      node: process.version,
      version,
      phase,
      completed,
      pending: [...pending],
      exitCode: child?.exitCode ?? null,
      signal: child?.signalCode ?? null,
      stdoutBytes: child?.stdout?.bytesRead ?? null,
      stderr: classify(stderr),
      sdk: errors,
    };
    throw Object.assign(new Error(`${error.code} ${JSON.stringify(details)}`), { code: error.code, details });
  }
  checkSafe(stderr);
  assert.deepEqual(errors, []);
}

export async function notePages(bin, version, { parallel = false, maxBufferSize } = {}) {
  await isolated(bin, credentials, async (params) => {
    await withSdk({ ...params, maxBufferSize }, version, async (_, request) => {
      const call = (tool, args) => request("ima_" + tool, args);
      const tools = ["get_note", "read_knowledge_note"];
      const read = async (tool) => {
        for (const id of Object.keys(pages)) await checkPages(call, tool, id);
      };
      if (!parallel) {
        for (const tool of tools) await read(tool);
      } else {
        const results = await Promise.allSettled(tools.map(read));
        for (const result of results) if (result.status === "rejected") throw result.reason;
      }
    });
  });
}

async function sdk(bin, version, writable) {
  const config = writable ? { ...credentials, IMA_READ_ONLY: "false", IMA_ALLOWED_BASE_IDS: "allowed" } : {};
  await isolated(bin, config, async (params, events) => {
    await withSdk(params, version, async (client, call, options) => {
      assert.equal(client.getServerVersion()?.name, "ima-link");
      assert.ok(client.getServerCapabilities()?.tools);
      checkTools(await client.listTools({}, options), writable);
      if (!writable) {
        const data = checkResult(await call("ima_list_notebooks", {}), "NOT_CONFIGURED");
        assert.match(data.error.message, /IMA_OPENAPI_CLIENTID/);
        assert.match(data.error.message, /IMA_OPENAPI_APIKEY/);
      } else {
        checkResult(
          await call("ima_add_note_to_knowledge", writes.ima_add_note_to_knowledge),
          "BASE_NOT_ALLOWED",
        );
        assert.deepEqual(events(), [], "白名单外的挂库操作到达上游");
        const controller = new AbortController();
        await Promise.all([
          assert.rejects(call("ima_get_note", { note_id: "cancel" }, controller.signal)),
          waitFor(events, "pending-cancel").then(() => controller.abort()),
        ]);
        await waitFor(events, "aborted-cancel");
        const data = checkResult(await call("ima_list_notebooks", {}));
        assert.equal(data.note_folder_infos[0].folder_id, "9876543210123456789");
        const created = checkResult(await call("ima_create_note", writes.ima_create_note));
        assert.equal(created.note_id, "created");
        assert.equal(created.status, "verified");
      }
    });
    assert.deepEqual(
      events(),
      writable
        ? [
            "get_doc_content",
            "pending-cancel",
            "aborted-cancel",
            "list_notebook",
            "import_doc",
            "get_doc_content",
          ]
        : [],
    );
  });
}

// 独立客户端直接读写逐行 JSON-RPC。串行核对 ID，取消和 EOF 都不应留下额外响应。
async function independent(bin, version, writable = false) {
  const environment = writable ? { ...credentials, IMA_READ_ONLY: "false" } : credentials;
  await isolated(bin, environment, async ({ command, args, cwd, env }, events) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true });
    const closed = once(child, "close");
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    let inputError;
    child.stdin.on("error", (error) => {
      inputError = error;
    });
    const kill = () => child.kill("SIGKILL");
    let timer = setTimeout(kill, 15000);
    const meta = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": clientInfo,
    };
    let sequence = 0;
    function send(method, params, notification = false) {
      const id = notification ? undefined : ++sequence;
      if (version === modern) params = { _meta: meta, ...params };
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return id;
    }
    async function request(method, params, errorCode) {
      const id = send(method, params);
      const line = await lines.next();
      assert.ok(!line.done, `响应前进程退出或超时 ${method}`);
      checkSafe(line.value);
      const reply = JSON.parse(line.value);
      assert.equal(reply.jsonrpc, "2.0");
      assert.equal(reply.id, id);
      if (errorCode) {
        assert.equal(reply.error?.code, errorCode);
        assert.equal(reply.result, undefined);
        assert.ok(reply.error.message.trim());
        return;
      }
      assert.equal(reply.error, undefined);
      if (version === modern) assert.equal(reply.result.resultType, "complete");
      return reply.result;
    }
    const get = (note_id) => ({ name: "ima_get_note", arguments: { note_id } });
    try {
      if (version === legacy) {
        const init = await request("initialize", { protocolVersion: version, capabilities: {}, clientInfo });
        assert.equal(init.protocolVersion, version);
        assert.ok(init.capabilities.tools);
        send("notifications/initialized", {}, true);
      } else {
        const info = await request("server/discover", {});
        assert.ok(info.supportedVersions.includes(version));
        assert.ok(info.capabilities.tools);
      }
      checkTools(await request("tools/list", {}), writable);
      if (writable) {
        for (const revision of ["2099-01-01", legacy]) {
          await request(
            "tools/call",
            {
              _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": revision },
              name: "ima_create_note",
              arguments: writes.ima_create_note,
            },
            -32022,
          );
        }
        assert.deepEqual(events(), [], "非法版本发起写入");
        checkTools(await request("tools/list", {}), true);
        child.stdin.end();
        const [code] = await closed;
        assert.equal(code, 0);
        checkSafe(stderr);
        return;
      }
      await request("tools/call", { name: credentials.IMA_OPENAPI_APIKEY, arguments: {} }, -32602);
      checkResult(
        await request("tools/call", {
          name: "ima_list_notes",
          arguments: { [credentials.IMA_OPENAPI_CLIENTID]: "x" },
        }),
        "INVALID_INPUT",
      );
      if (version === modern) await request("tools/list", { _meta: {} }, -32602);
      for (const [name, input] of Object.entries(writes)) {
        await request("tools/call", { name, arguments: input }, -32602);
      }
      assert.deepEqual(events(), [], "只读模式下越权调用到达上游");
      checkResult(await request("tools/call", get("denied")), "PERMISSION_DENIED");
      const data = checkResult(await request("tools/call", { name: "ima_list_notebooks" }));
      assert.equal(data.note_folder_infos[0].folder_id, "9876543210123456789");

      const requestId = send("tools/call", get("cancel"));
      await waitFor(events, "pending-cancel");
      send("notifications/cancelled", { requestId }, true);
      await waitFor(events, "aborted-cancel");
      assert.equal(checkResult(await request("tools/call", get("read"))).content, "合成正文📓");

      send("tools/call", get("eof"));
      await waitFor(events, "pending-eof");
      clearTimeout(timer);
      timer = setTimeout(kill, 3000);
      child.stdin.end();
      await waitFor(events, "aborted-eof");
      const [code, signal] = await closed;
      checkSafe(stderr);
      assert.ifError(inputError);
      assert.equal(signal, null);
      assert.equal(code, 0);
      assert.ok((await lines.next()).done, "stdout 存在多余输出");
      assert.deepEqual(events(), [
        "get_doc_content",
        "list_notebook",
        "get_doc_content",
        "pending-cancel",
        "aborted-cancel",
        "get_doc_content",
        "get_doc_content",
        "pending-eof",
        "aborted-eof",
      ]);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    }
  });
}

export function* protocolChecks(bin) {
  yield ["现代协议每次校验版本，错误版本零写入", () => independent(bin, modern, true)];
  assert.ok(bin && isAbsolute(bin), "用法 node scripts/smoke.mjs <dist/cli.js 绝对路径>");
  for (const version of [legacy, modern]) {
    yield [`${version} SDK 两种笔记工具的长文 JSON 与连续分页`, () => notePages(bin, version)];
    yield [`${version} SDK 无凭证发现和配置错误`, () => sdk(bin, version, false)];
    yield [`${version} 独立客户端只读、拒写、错误恢复、取消及关闭`, () => independent(bin, version)];
    yield [`${version} SDK 白名单、取消恢复、单次新建及回读`, () => sdk(bin, version, true)];
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  for (const [name, check] of protocolChecks(process.argv[2])) {
    await check();
    console.log("通过", name);
  }
}
