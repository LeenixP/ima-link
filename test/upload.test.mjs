import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { config } from "../dist/config.js";
import { putObject } from "../dist/cos.js";
import { Api } from "../dist/http.js";
import { remoteBytes } from "../dist/network.js";
import { upload, uploadHandle } from "../dist/upload.js";

const kb = { knowledge_base_id: "kb" };
const folder = { ...kb, folder_id: "folder_tests" };
const base = { id: "kb", name: "synthetic" };
const ok = (data) => Response.json({ code: 0, data });
const permit = { is_end: true, addable_knowledge_base_list: [base] };
const credential = {
  start_time: "1700000000",
  expired_time: 4102444800,
  secret_id: "mock-id",
  secret_key: "mock-key",
  token: "mock-session-token",
  bucket_name: "synthetic-123",
  region: "ap-test",
  cos_key: "tests/plain.txt",
  custom_domain: "localhost",
};
const auth = { IMA_OPENAPI_CLIENTID: "synthetic-client", IMA_OPENAPI_APIKEY: "synthetic-key" };
const password = "synthetic-pass";
const plain = "plain.txt";
const one = { ...kb, files: [plain] };

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima-upload-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  await writeFile(join(root, plain), "data");
  const abort = new AbortController();
  const cfg = config({
    ...auth,
    IMA_ALLOWED_BASE_IDS: "kb",
    IMA_READ_ONLY: "false",
    IMA_UPLOAD_ROOT: root,
    ...options.env,
  });
  const calls = [];
  const requests = (endpoint) => calls.filter((item) => item.endpoint === endpoint);
  const directory = [];
  const api = new Api(cfg, abort.signal, {
    timeoutMs: options.timeoutMs,
    backoffMs: 1,
    async fetch(url, init) {
      if (init.method === "PUT") {
        const chunks = [];
        calls.push({ endpoint: "PUT", url, init, chunks });
        if (options.put) return options.put(init, abort);
        for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
        const md5 = createHash("md5").update(Buffer.concat(chunks)).digest("hex");
        return new Response(null, { headers: { etag: '"' + md5 + '"' } });
      }
      const endpoint = url.split("/").at(-1);
      const body = JSON.parse(init.body);
      calls.push({ endpoint, url, body });
      const response = await options.reply?.(endpoint, body, root);
      if (response) return response;
      switch (endpoint) {
        case "get_addable_knowledge_base_list":
          return ok(permit);
        case "get_knowledge_base":
          return ok({ infos: { kb: base } });
        case "get_knowledge_list": {
          const path = [{ folder_id: "kb", name: "synthetic" }];
          if (body.folder_id) path.push({ folder_id: body.folder_id, name: "测试", parent_folder_id: "kb" });
          return ok({ is_end: true, current_path: path, knowledge_list: directory });
        }
        case "check_repeated_names":
          return ok({ results: body.params.map(({ name }) => ({ name, is_repeated: false })) });
        case "create_media":
          return ok({
            media_id: "media-" + requests(endpoint).length,
            cos_credential: { ...credential, ...options.credential },
            url: "https://example.invalid/?token=mock-session-token",
          });
        case "add_knowledge": {
          const { media_id, title, media_type, folder_id } = body;
          directory.push({ media_id, title, media_type, parent_folder_id: folder_id ?? "kb" });
          if (options.onAdd) return options.onAdd(body, directory);
          return ok({ media_id });
        }
        case "get_media_info":
          return ok(directory.find((item) => item.media_id === body.media_id));
        default:
          throw new Error("Unexpected API");
      }
    },
  });
  const run = (input = one) => upload.ima_upload_files.run(api, input);
  return { api, abort, calls, requests, root, run };
}

function noSecrets(value) {
  const json = JSON.stringify(value);
  for (const secret of [
    ...Object.values(auth),
    password,
    credential.secret_key,
    credential.secret_id,
    credential.token,
    credential.cos_key,
    "q-signature=",
    "cos_credential",
  ])
    assert.equal(json.includes(secret), false);
}

test("上传工具的全部顶层参数有说明，查重只读，其余写入，密码及覆盖模式不可通过参数指定", () => {
  for (const [key, item] of Object.entries(upload)) {
    assert.equal(item.write, key !== "ima_check_duplicates");
    for (const param of Object.values(item.schema.shape)) assert.ok(param.description);
  }
  for (const extra of [
    { password },
    { on_duplicate: "replace" },
    { files: [] },
    { files: Array(101).fill(plain) },
  ])
    assert.equal(upload.ima_upload_files.schema.safeParse({ ...one, ...extra }).success, false);
  for (const params of [
    [],
    [{ name: "../a.txt", media_type: 13 }],
    [{ name: "n", media_type: 11 }],
    Array(2001).fill({ name: "a", media_type: 1 }),
  ])
    assert.equal(upload.ima_check_duplicates.schema.safeParse({ ...kb, params }).success, false);
});

test("独立查重支持录音、去重和乱序响应，无写权限也可用，省略根目录", async (t) => {
  const first = { name: "采访.wav", media_type: 15 };
  const second = { name: "note.md", media_type: 7 };
  const { api, calls } = await fixture(t, {
    env: { IMA_READ_ONLY: "true" },
    reply: () =>
      ok({
        results: [
          { name: second.name, is_repeated: false },
          { name: first.name, is_repeated: true },
        ],
      }),
  });
  const input = { ...kb, folder_id: "kb", params: [first, second, first] };
  const result = await upload.ima_check_duplicates.run(api, input);
  assert.deepEqual(
    calls.map((c) => c.body),
    [{ ...kb, params: [first, second] }],
  );
  assert.deepEqual(
    result.results.map((item) => item.is_repeated),
    [true, false, true],
  );
  assert.throws(() => upload.ima_upload_files.run(api, one), { code: "READ_ONLY" });
});

test("子目录上传按契约依次查重、创建、签名 PUT、关联、双重回读，密码只进入 file_info", async (t) => {
  const { calls, run, root } = await fixture(t, { env: { IMA_FILE_PASSWORD: password } });
  const result = await run({ ...folder, files: [plain] });
  const [item] = result.results;
  assert.equal(item.status, "verified");
  assert.equal(item.media_id, "media-1");
  assert.equal(item.folder_id, folder.folder_id);
  assert.equal(result.verified, 1);
  assert.deepEqual(
    calls.map((r) => r.endpoint),
    [
      "get_addable_knowledge_base_list",
      "get_knowledge_base",
      "get_knowledge_list",
      "check_repeated_names",
      "create_media",
      "PUT",
      "add_knowledge",
      "get_media_info",
      "get_knowledge_list",
    ],
  );
  assert.deepEqual(calls[3].body, { ...folder, params: [{ name: plain, media_type: 13 }] });
  assert.deepEqual(calls[4].body, {
    ...kb,
    file_name: plain,
    file_ext: "txt",
    content_type: "text/plain",
    file_size: 4,
  });
  const { url, init, chunks } = calls[5];
  assert.equal(url, "https://synthetic-123.cos.ap-test.myqcloud.com/tests/plain.txt");
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "manual");
  assert.equal(init.duplex, "half");
  assert.deepEqual(init.headers, {
    "content-length": "4",
    "content-type": "text/plain",
    "x-cos-security-token": credential.token,
    authorization:
      "q-sign-algorithm=sha1&q-ak=mock-id&q-sign-time=1700000000;4102444800&q-key-time=1700000000;4102444800" +
      "&q-header-list=content-length;host&q-url-param-list=&q-signature=1fd5d171cc7c92a2a231091b6a9ac8c44af164e4",
  });
  assert.equal(Buffer.concat(chunks).toString(), "data");
  const last_modify_time = Math.floor((await stat(join(root, plain))).mtimeMs / 1000);
  assert.deepEqual(calls[6].body, {
    ...folder,
    media_id: item.media_id,
    media_type: 13,
    title: plain,
    file_info: { cos_key: credential.cos_key, file_size: 4, file_name: plain, password, last_modify_time },
  });
  noSecrets(result);
});

test("预授权的远程句柄从头按块读取，保留调用方句柄，原始文件名和字节不变", async (t) => {
  const { api, requests, root, calls } = await fixture(t, {
    env: { IMA_ALLOW_REMOTE: "true", IMA_UPLOAD_ROOT: "" },
    credential: { cos_key: "folder/归档 测试?#.md" },
  });
  const file = await open(join(root, plain), "w+");
  t.after(() => file.close());
  const bytes = Buffer.from("资料\n".repeat(40000));
  const connections = [];
  api.transport.lookup = async () => ["1.1.1.1"];
  api.transport.external = async (url, address, headers) => {
    connections.push({ url: url.href, address, headers });
    return new Response(bytes);
  };
  await assert.rejects(remoteBytes(api, "http://files.example.org/test.md", bytes.length), {
    code: "URL_DENIED",
  });
  const url = "https://files.example.org/test.md";
  await file.writeFile(await remoteBytes(api, url, bytes.length));
  assert.deepEqual(connections, [{ url, address: "1.1.1.1", headers: {} }]);
  const name = "资料 1.md";
  const result = await uploadHandle(api, kb, file, name);
  assert.equal(result.status, "verified");
  assert.equal((await file.stat()).size, bytes.length);
  assert.equal(calls[0].endpoint, "check_repeated_names");
  const [put] = requests("PUT");
  assert.equal(
    put.url,
    "https://synthetic-123.cos.ap-test.myqcloud.com/folder/" + encodeURIComponent("归档 测试?#.md"),
  );
  assert.ok(put.chunks.length > 1);
  assert.ok(put.chunks.every((chunk) => chunk.length <= 65536));
  assert.deepEqual(Buffer.concat(put.chunks), bytes);
  const { body } = requests("add_knowledge")[0];
  assert.equal(body.title, name);
  assert.equal(body.file_info.file_name, name);
  assert.equal(body.file_info.last_modify_time, undefined);
  assert.equal(body.file_info.password, undefined);
  assert.equal(body.folder_id, undefined);
  const repeated = await uploadHandle(api, kb, file, name);
  assert.equal(repeated.status, "skipped_duplicate");
  assert.equal(repeated.duplicate_source, "batch");
  assert.equal(requests("PUT").length, 1);
  noSecrets(result);
});

test("目录非递归，按文件隔离预检失败，单次授权，文件名支持中文与空格", async (t) => {
  const { root, api, requests } = await fixture(t);
  const dir = join(root, "测试 目录");
  await mkdir(join(dir, "sub"), { recursive: true });
  for (const file of ["sub/ignored.txt", "bad.png", "a.txt", "中文 笔记.md"])
    await writeFile(join(dir, file), "hello");
  const result = await upload.ima_import_directory.run(api, { ...kb, directory: dir });
  assert.equal(result.total, 3);
  assert.equal(result.verified, 2);
  assert.deepEqual(
    result.results.map((r) => r.status),
    ["verified", "failed", "verified"],
  );
  assert.equal(result.results[1].stage, "preflight");
  assert.deepEqual(
    requests("create_media").map((c) => c.body.file_name),
    ["a.txt", "中文 笔记.md"],
  );
  assert.equal(requests("get_addable_knowledge_base_list").length, 1);
});

test("白名单、上传开关、路径穿越、伪装文件和目标权限在创建媒体前阻断", async (t) => {
  const disabled = await fixture(t, { env: { IMA_UPLOAD_ROOT: "" } });
  await assert.rejects(disabled.run(), { code: "UPLOAD_DISABLED" });
  const { root, run, calls } = await fixture(t, {
    reply: () => ok({ is_end: true, addable_knowledge_base_list: [] }),
  });
  await assert.rejects(run({ ...one, knowledge_base_id: "other" }), { code: "BASE_NOT_ALLOWED" });
  await writeFile(join(root, "bad.pdf"), "abc");
  const result = await run({ ...kb, files: ["../plain.txt", "bad.pdf", plain] });
  assert.deepEqual(
    result.results.map((r) => r.stage),
    ["open", "preflight", "authorize"],
  );
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    ["get_addable_knowledge_base_list"],
  );
});

test("查重缺项、类型漂移、重复、名称冲突、错误库都不能放行", async (t) => {
  const row = { name: plain, is_repeated: false };
  for (const data of [
    {},
    { results: [] },
    { results: [row, row] },
    { results: [{ ...row, name: "other" }] },
    { results: [{ ...row, is_repeated: 0 }] },
    { results: [row], knowledge_base_id: "wrong" },
  ]) {
    const { run, requests } = await fixture(t, {
      reply: (endpoint) => (endpoint === "check_repeated_names" ? ok(data) : undefined),
    });
    const [result] = (await run()).results;
    assert.equal(result.status, "failed");
    assert.equal(result.stage, "check_repeated_names");
    assert.equal(requests("create_media").length, 0);
  }
});

test("默认跳过重名，明确要求副本才加时间戳，再查重后标题与文件名严格一致", async (t) => {
  const { run, requests } = await fixture(t, {
    reply: (endpoint, body) => {
      if (endpoint !== "check_repeated_names") return;
      const name = body.params[0].name;
      return ok({ results: [{ name, is_repeated: name === plain }] });
    },
  });
  assert.equal((await run()).results[0].status, "skipped_duplicate");
  assert.equal(requests("create_media").length, 0);
  const result = await run({ ...one, on_duplicate: "keep_both" });
  const name = result.results[0].file_name;
  assert.match(name, /^plain_\d{14}\.txt$/);
  assert.equal(requests("check_repeated_names")[2].body.params[0].name, name);
  assert.equal(requests("create_media")[0].body.file_name, name);
  assert.equal(requests("add_knowledge")[0].body.title, name);
  assert.equal(requests("add_knowledge")[0].body.file_info.file_name, name);
  assert.equal(result.verified, 1);
});

test("同一批次在索引延迟时也不重复提交", async (t) => {
  const { run, requests } = await fixture(t);
  const result = await run({ ...kb, files: [plain, plain] });
  assert.deepEqual(
    result.results.map((r) => r.status),
    ["verified", "skipped_duplicate"],
  );
  assert.equal(requests("create_media").length, 1);
});

test("原生 HTTPS PUT 流式提交，禁用连接复用，不向 COS 发送 OpenAPI 密钥", async (t) => {
  const { root } = await fixture(t);
  const file = await open(join(root, plain), "r");
  t.after(() => file.close());
  const api = new Api(config(auth), AbortSignal.timeout(2000));
  const chunks = [];
  const request = t.mock.method(https, "request", (_url, _options, reply) => {
    return new Writable({
      write(chunk, _encoding, done) {
        chunks.push(chunk);
        done();
      },
      final(done) {
        const response = Readable.from([]);
        response.statusCode = 200;
        response.headers = { etag: '"8d777f385d3dfec8815d20f7496026dc"' };
        reply(response);
        done();
      },
    });
  });
  assert.equal(await putObject(api, file, { size: 4, mime: "text/plain" }, credential), credential.cos_key);
  assert.equal(request.mock.callCount(), 1);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, "https://synthetic-123.cos.ap-test.myqcloud.com/tests/plain.txt");
  assert.equal(options.method, "PUT");
  assert.equal(options.agent, false);
  assert.deepEqual(Object.keys(options.headers).sort(), [
    "authorization",
    "content-length",
    "content-type",
    "x-cos-security-token",
  ]);
  assert.equal(Buffer.concat(chunks).toString(), "data");
});

test("并发同名请求只有一条进入写入，结束后释放占用", async (t) => {
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  const { run, requests } = await fixture(t, {
    async reply(endpoint) {
      if (endpoint !== "create_media") return;
      started();
      await blocked;
    },
  });
  const first = run();
  await entered;
  try {
    const second = await run();
    assert.equal(second.results[0].reason_code, "UPLOAD_IN_PROGRESS");
    assert.equal(requests("create_media").length, 1);
  } finally {
    release();
  }
  assert.equal((await first).verified, 1);
  assert.equal((await run()).verified, 1);
});

test("创建媒体期间文件被修改，阻止上传未经预检的新内容", async (t) => {
  const { run, requests } = await fixture(t, {
    async reply(endpoint, _body, root) {
      if (endpoint === "create_media") await writeFile(join(root, plain), "changed");
    },
  });
  const result = (await run()).results[0];
  assert.equal(result.reason_code, "FILE_CHANGED");
  assert.equal(requests("PUT").length, 0);
  assert.equal(requests("add_knowledge").length, 0);
});

test("原始 WAV 也执行查重并返回时长，媒体回读类型冲突不得标记已验证", async (t) => {
  const { root, run, requests } = await fixture(t, {
    reply: (endpoint) =>
      endpoint === "get_media_info"
        ? ok({ media_type: 11, notebook_ext_info: { notebook_id: "other" } })
        : undefined,
  });
  const header = Buffer.from(
    "52494646641f000057415645666d74201000000001000100401f0000401f00000100080064617461401f0000",
    "hex",
  );
  const audio = Buffer.concat([header, Buffer.alloc(8000, 128)]);
  await writeFile(join(root, "测试.wav"), audio);
  const result = (await run({ ...kb, files: ["测试.wav"] })).results[0];
  assert.equal(result.duration, 1);
  assert.deepEqual(requests("check_repeated_names")[0].body.params, [{ name: "测试.wav", media_type: 15 }]);
  assert.equal(requests("create_media")[0].body.content_type, "audio/wav");
  assert.deepEqual(Buffer.concat(requests("PUT")[0].chunks), audio);
  assert.equal(result.status, "partial_success");
});

test("过期凭证、路径穿越、伪造域名和异常头均不发出 COS 请求", async (t) => {
  for (const patch of [
    { expired_time: 1700000001 },
    { start_time: 4102444801 },
    { bucket_name: "user@127.0.0.1/" },
    { region: "ap-test.example" },
    { cos_key: "a/../file" },
    { token: "bad\r\nheader" },
    { token: auth.IMA_OPENAPI_APIKEY },
  ]) {
    const { run, requests } = await fixture(t, { credential: patch });
    const result = (await run()).results[0];
    assert.equal(result.stage, "cos");
    assert.equal(result.status, "failed");
    assert.equal(requests("PUT").length, 0);
    assert.equal(requests("add_knowledge").length, 0);
    noSecrets(result);
  }
});

test("COS 重定向、拒绝、断流、未消费请求体、异常响应、校验值冲突均停止挂库", async (t) => {
  for (const [code, put] of [
    ["COS_REDIRECT", () => Response.redirect("https://example.invalid/")],
    ["COS_DENIED", () => new Response(credential.token, { status: 403 })],
    [
      "COS_OUTCOME_UNKNOWN",
      () => {
        throw new Error(credential.token);
      },
    ],
    ["COS_OUTCOME_UNKNOWN", () => new Response(null)],
    [
      "COS_INVALID_RESPONSE",
      async (init) => {
        await new Response(init.body).arrayBuffer();
        return new Response("<Error/>");
      },
    ],
    [
      "COS_INTEGRITY",
      async (init) => {
        await new Response(init.body).arrayBuffer();
        return new Response(null, { headers: { etag: "0".repeat(32) } });
      },
    ],
  ]) {
    const { run, requests } = await fixture(t, { put });
    const result = (await run()).results[0];
    assert.equal(result.media_id, "media-1");
    assert.equal(result.reason_code, code);
    assert.equal(requests("PUT").length, 1);
    assert.equal(requests("add_knowledge").length, 0);
    noSecrets(result);
  }
});

test("COS 超时或取消时不挂库，取消后不处理后续文件", async (t) => {
  for (const cancel of [true, false]) {
    const { run, requests } = await fixture(t, {
      timeoutMs: cancel ? 1000 : 40,
      async put(init, abort) {
        if (cancel) abort.abort();
        await delay(2000, null, { signal: init.signal });
        return new Response(null);
      },
    });
    const result = await run({ ...kb, files: cancel ? [plain, "next.txt"] : [plain] });
    assert.equal(result.cancelled, cancel);
    assert.equal(result.processed, 1);
    assert.equal(result.results[0].reason_code, cancel ? "CANCELLED" : "COS_TIMEOUT");
    assert.equal(requests("add_knowledge").length, 0);
  }
});

test("创建回执丢失不重试，挂库业务拒绝保留已上传事实，回执冲突不计成功", async (t) => {
  for (const [endpoint, response, status] of [
    [
      "create_media",
      () => {
        throw new Error(credential.token);
      },
      "unknown",
    ],
    ["create_media", () => ok({}), "unknown"],
    ["add_knowledge", () => Response.json({ code: 110011, msg: credential.token }), "partial_success"],
    ["add_knowledge", () => ok({ media_id: "other" }), "partial_success"],
    ["add_knowledge", () => ok({ media_id: "media-1", folder_id: "wrong" }), "partial_success"],
  ]) {
    const { run, requests } = await fixture(t, {
      reply: (name) => (name === endpoint ? response() : undefined),
    });
    const result = (await run()).results[0];
    assert.equal(result.status, status);
    assert.equal(!!result.cos_uploaded, endpoint === "add_knowledge");
    assert.equal(requests("create_media").length, 1);
    assert.equal(requests("add_knowledge").length, endpoint === "add_knowledge" ? 1 : 0);
    assert.ok(result.recovery);
    noSecrets(result);
  }
});

test("挂库回执丢失按媒体 ID 只读核对，索引延迟区分已受理和结果未知", async (t) => {
  for (const lost of [true, false]) {
    for (const indexed of [true, false]) {
      const { run, requests } = await fixture(t, {
        onAdd(body, directory) {
          if (!indexed) directory.length = 0;
          if (lost) throw new Error(credential.token);
          return ok({ media_id: body.media_id });
        },
        reply: (endpoint) => (endpoint === "get_media_info" ? ok({ media_type: 13 }) : undefined),
      });
      const [result] = (await run()).results;
      assert.equal(result.status, indexed ? "verified" : lost ? "unknown" : "accepted_unverified");
      assert.equal(result.receipt, lost ? "unknown" : "received");
      assert.equal(requests("add_knowledge").length, 1);
      assert.deepEqual(requests("get_media_info")[0].body, { media_id: "media-1" });
      assert.equal(requests("get_knowledge_list").length, 2);
      noSecrets(result);
    }
  }
});
