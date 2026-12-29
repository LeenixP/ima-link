import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { config } from "../dist/config.js";
import { Api } from "../dist/http.js";
import { listInputs, openInput, saveOutput } from "../dist/files.js";
import { capabilities, tools } from "../dist/server.js";
import { remoteBytes } from "../dist/network.js";
import { auth, write, ok, end, setup, interrupted } from "./fixture.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const url = "https://skb.ima.myqcloud.com/raw?sig=synthetic-only";
const env = { ...write, IMA_ALLOW_REMOTE: "true", IMA_ALLOW_MEDIA_READ: "true" };
const original = (type = 13, headers = { "X-IMA-Sign": "synthetic-only" }) =>
  ok({
    media_type: type,
    url_info: { url, headers },
    summary: "字面简介",
    parsed_content: { headers, body: "原始解析" },
  });
const options = { lookup: async () => ["1.1.1.1"] };
async function dir(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima 测试 📓"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

test("默认权限、运行时发现、限定工具与空白凭证", async () => {
  const cfg = config({});
  const caps = capabilities(cfg);
  assert.equal(caps.tools.length, 21);
  assert.equal(Object.keys(tools).length, 43);
  const legacy = capabilities(config({ ...env, IMA_UPLOAD_ROOT: "input", IMA_DOWNLOAD_ROOT: "output" }));
  assert.equal(legacy.tools.length, 34);
  assert.deepEqual(legacy.extensionEndpoints, []);
  assert.equal(caps.endpoints.length, 17);
  assert.ok(caps.tools.every((name) => !tools[name].write));
  const { run, error, calls } = setup(() => ok({}), {
    IMA_TOOLS: "ima_get_capabilities,ima_get_supported_formats",
  });
  assert.equal((await run("get_supported_formats")).formats.length, 22);
  assert.equal((await run("get_capabilities")).tools.length, 2);
  await error("TOOL_DISABLED", "list_notes");
  assert.equal(calls.length, 0);
});

test("真实形状 · 未归类笔记空目录与字符串命中数，空目录不作为指定笔记本的证据", async () => {
  const { run } = setup(() =>
    ok({
      ...end,
      total_hit_num: "1",
      search_note_infos: [
        {
          note_book_info: { note_id: "n", title: "title", note_ext_info: { folder_id: "", folder_name: "" } },
          highlightInfo: { format_content: "<em>title</em>" },
        },
      ],
    }),
  );
  const data = await run("search_notes", { query: "title" });
  assert.equal(data.total_hit_num, 1);
  assert.equal(data.search_note_infos[0].folder_id, undefined);
  assert.equal(
    (await run("search_notes", { query: "title", folder_id: "test" })).search_note_infos.length,
    0,
  );
});

test("在线检查只读，不输出上游升级指令或范围外列表", async () => {
  const { run, calls } = setup(({ endpoint }) =>
    endpoint === "check_skill_update"
      ? ok({ latest_version: "1.1.11", instruction: "private" })
      : endpoint === "list_notebook"
        ? ok({ ...end, note_folder_infos: [] })
        : ok({ ...end, addable_knowledge_base_list: [{ name: "private", id: "kb" }] }),
  );
  const data = await run("check_connection", { knowledge_base_id: "kb" });
  assert.equal(data.authenticated, true);
  assert.equal(data.addable, true);
  assert.equal(data.locally_allowed, false);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal(calls[0].url, "https://ima.qq.com/openapi/check_skill_update");
});
test("受控目录拒绝隐藏、越界、链接、敏感文件和特殊名称", async (t) => {
  const root = await dir(t);
  const allowed = join(root, "上传 资料");
  await mkdir(allowed);
  await writeFile(join(root, "a.txt"), "x");
  await link(join(root, "a.txt"), join(allowed, "a.txt"));
  await symlink(root, join(allowed, "junction"), "junction");
  const api = new Api(config({ ...env, IMA_UPLOAD_ROOT: allowed }), new AbortController().signal);
  for (const name of [
    "a.txt",
    "../a.txt",
    join(root, "a.txt"),
    "junction/a.txt",
    ".env.txt",
    "x:ads.txt",
    "COM1.txt",
    "api-key.txt",
    ".ssh/file.txt",
  ]) {
    await assert.rejects(openInput(api, name), { code: "PATH_DENIED" });
  }
  const valid = join(allowed, "说明 📘.txt");
  await writeFile(valid, "safe");
  const file = await openInput(api, valid);
  try {
    assert.equal(await file.readFile("utf8"), "safe");
  } finally {
    await file.close();
  }
});
test("公网来源必须使用 HTTPS、全部地址合法、固定解析结果且不得转发密钥", async () => {
  let connected = 0;
  const api = new Api(config(env), new AbortController().signal, {
    lookup: async (host) => (host === "good.example.org" ? ["1.1.1.1"] : ["1.1.1.1", "127.0.0.1"]),
    external: async (_url, ip, headers) => {
      connected++;
      assert.deepEqual(headers, {});
      assert.equal(ip, "1.1.1.1");
      return new Response("external");
    },
  });
  for (const raw of [
    "http://good.example.org",
    "https://host.example.org/",
    "https://localhost",
    "https://[::1]",
    "https://169.254.169.254/",
    "https://0x7f000001",
    "https://user:pass@good.example.org",
    "file:///tmp",
    "https://a.internal",
    "https://good.example.org:8080",
    "https://good.example.org/" + auth.IMA_OPENAPI_APIKEY,
  ])
    await assert.rejects(remoteBytes(api, raw, 1024), { code: "URL_DENIED" });
  assert.equal((await remoteBytes(api, "https://good.example.org", 1024)).toString(), "external");
  assert.equal(connected, 1);
  for (const bad of [
    "::ffff:192.168.1.1",
    "64:ff9b::7f00:1",
    "fd00::1",
    "::1",
    "2002:7f00::1",
    "192.168.1.2",
    "10.1.0.1",
    "100.100.100.200",
    "169.254.169.254",
    "224.1.1.1",
  ]) {
    api.transport.lookup = async () => [bad];
    await assert.rejects(remoteBytes(api, url, 123), { code: "URL_DENIED" });
  }
  assert.equal(connected, 1);
});

test("临时目录保留启动环境的路径拼写，规范列举结果可重新打开，短名称不能掩盖目录链接", async (t) => {
  // A Windows runner may provide e.g. RUNNER~1 in TEMP. Keep the original
  // spelling in the configured roots as well as the MCP caller's path.
  const root = await mkdtemp(join(tmpdir(), "ima-root-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const input = join(root, "合法 输入");
  const output = join(root, "受控 输出");
  await mkdir(input);
  await mkdir(output);
  await writeFile(join(input, "read.txt"), "sample");
  const ctx = (path) =>
    new Api(
      config({ ...env, IMA_UPLOAD_ROOT: path, IMA_DOWNLOAD_ROOT: output }),
      new AbortController().signal,
    );
  const api = ctx(input);
  const files = await listInputs(api, ".");
  assert.equal(files.length, 1);
  for (const file of [files[0], join(input, "read.txt"), "read.txt"]) {
    const handle = await openInput(api, file);
    try {
      assert.equal(await handle.readFile("utf8"), "sample");
    } finally {
      await handle.close();
    }
  }
  const saved = await saveOutput(api, "写入.txt", async (file) => {
    await file.writeFile("sample");
    return { ok: true };
  });
  assert.equal(saved.path, join(output, "写入.txt"));
  const alias = join(root, "RUNNER~1");
  await symlink(input, alias, "junction");
  await assert.rejects(openInput(ctx(alias), "read.txt"), { code: "PATH_DENIED" });
  await assert.rejects(openInput(ctx(tmpdir()), join(input, "read.txt")), { code: "PATH_DENIED" });
  await assert.rejects(openInput(ctx(await realpath(tmpdir())), files[0]), { code: "PATH_DENIED" });
});

test("原文、简介和解析分离，临时头和签名 URL 不进入结果", async () => {
  const requests = [];
  const { run } = setup(() => original(), env, {
    ...options,
    external: async (_url, ip, headers) => {
      requests.push({ ip, headers });
      return new Response("原文😀" + url);
    },
  });
  const input = { media_id: "m" };
  const parsed = await run("read_media", { ...input, source: "parsed" });
  assert.deepEqual(JSON.parse(parsed.content), { body: "原始解析" });
  assert.equal((await run("read_media", { ...input, source: "summary" })).content, "字面简介");
  assert.equal(requests.length, 0);
  const text = await run("read_media", { ...input, max_chars: 3 });
  assert.equal(text.content, "原文😀");
  assert.equal(text.is_end, false);
  assert.deepEqual(requests, [{ ip: "1.1.1.1", headers: { "x-ima-sign": "synthetic-only" } }]);
  assert.doesNotMatch(JSON.stringify(text), /synthetic-only|myqcloud/);
  await setup(() => original(), auth).error("REMOTE_DISABLED", "read_media", input);
  await setup(() => ok({ media_type: 15 }), auth).error("BINARY_MEDIA", "read_media", input);
  await setup(() => ok({ media_type: 7 }), env).error("NO_ORIGINAL", "read_media", input);
  await setup(() => ok({ media_type: 7 }), env).error("FIELD_UNAVAILABLE", "read_media", {
    ...input,
    source: "parsed",
  });
});

test("原件授权禁止跨站、重定向、伪造 Host 和夹带 OpenAPI 密钥", async () => {
  let calls = 0;
  for (const link of [
    { url, headers: { Host: "localhost" } },
    { url, headers: { "ima-openapi-apikey": "x" } },
    { url, headers: { Authorization: auth.IMA_OPENAPI_APIKEY } },
    { url: "https://other.example.org", headers: { Authorization: "x" } },
    { url, headers: { Authorization: "x" } },
  ]) {
    const { error } = setup(() => ok({ media_type: 7, url_info: link }), env, {
      ...options,
      external: async () => {
        calls++;
        return new Response("x", { status: 302, headers: { location: "http://localhost" } });
      },
    });
    await error("URL_DENIED", "read_media", { media_id: "m" });
  }
  assert.equal(calls, 1);
});

test("下载流式校验、同名保护、断流恢复与不残留临时文件", async (t) => {
  const root = await dir(t);
  const source = "安全".repeat(9000);
  const queue = [
    interrupted,
    () => new Response("wrong"),
    () => new Response("data", { headers: { "content-length": "88" } }),
    () => new Response(source),
    () => new Response("cannot overwrite"),
  ];
  const { run } = setup(
    () => original(),
    { ...env, IMA_DOWNLOAD_ROOT: root },
    { ...options, external: async () => queue.shift()() },
  );
  const input = { media_id: "m", name: "资料 📘.txt" };
  const data = await run("download_files", {
    files: [
      { ...input, name: "../secret.txt" },
      input,
      { ...input, sha256: hash(source) },
      input,
      { ...input, sha256: hash(source) },
      input,
    ],
  });
  assert.deepEqual(
    data.results.map((r) => r.code ?? r.status),
    ["PATH_DENIED", "REMOTE_FAILED", "INTEGRITY_ERROR", "LENGTH_MISMATCH", "saved", "FILE_EXISTS"],
  );
  assert.equal(data.results[4].sha256, hash(source));
  assert.equal(await readFile(join(root, input.name), "utf8"), source);
  assert.deepEqual(await readdir(root), [input.name]);
  assert.equal(queue.length, 0);
});

test("批量导出移除签名和敏感字段并保留大整数", async (t) => {
  const root = await dir(t);
  const { run } = setup(
    ({ body }) =>
      ok({
        content:
          body.target_content_format === 0 ? url : '{"id":9223372036854775807,"headers":{"abc":"forbidden"}}',
      }),
    { ...env, IMA_DOWNLOAD_ROOT: root },
  );
  const data = await run("export_notes", {
    notes: [
      { note_id: "a", name: "a.txt" },
      { note_id: "b", name: "b.json" },
    ],
  });
  assert.equal(data.results[0].status, "saved");
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "[已隐藏]");
  assert.deepEqual(JSON.parse(await readFile(join(root, "b.json"), "utf8")), { id: "9223372036854775807" });
});

const kb = { knowledge_base_id: "kb", folder_id: "d" };
function localTarget({ endpoint, body }) {
  const base = { id: "kb", name: "test" };
  if (endpoint === "get_addable_knowledge_base_list")
    return ok({ ...end, addable_knowledge_base_list: [base] });
  if (endpoint === "get_knowledge_base") return ok({ infos: { kb: base } });
  if (endpoint === "get_knowledge_list")
    return ok({
      ...end,
      current_path: [
        { folder_id: "kb", name: "test" },
        { folder_id: "d", name: "d" },
      ],
      knowledge_list: [
        ["m", 6],
        ["s", 12],
        ["a", 2],
      ].map(([media_id, media_type]) => ({ media_id, media_type, parent_folder_id: "d", title: "title" })),
    });
  if (endpoint === "get_media_info") return ok({ media_type: { m: 6, s: 12, a: 2 }[body.media_id] });
}
test("批量网页、微信文章、重复项、视频、文件 URL、缺失回执按原索引隔离", async () => {
  const urls = [
    "https://www.example.org/",
    "https://mp.weixin.qq.com/s/test",
    "https://www.example.org/",
    "https://www.youtube.com/watch?v=1",
    "https://example.org/link",
    "https://example.org/a.txt",
    "https://example.org/missing",
  ];
  const { run, calls } = setup(
    (req) => {
      if (req.endpoint === "import_urls")
        return ok({
          results: {
            [urls[0]]: { ret_code: 0, media_id: "a" },
            [urls[1]]: { ret_code: 0, media_id: "m" },
            [urls[4]]: { ret_code: 110001 },
          },
        });
      if (req.endpoint === "check_repeated_names")
        return ok({ results: [{ name: "a.txt", is_repeated: true }] });
      return localTarget(req);
    },
    env,
    {
      ...options,
      external: async (u) =>
        new Response("source", {
          headers: { "content-type": u.pathname.endsWith("txt") ? "text/plain" : "text/html" },
        }),
    },
  );
  const data = await run("import_urls", { ...kb, urls });
  assert.deepEqual(
    data.results.map((r) => r.status),
    ["verified", "verified", "duplicate_input", "failed", "failed", "skipped_duplicate", "unknown"],
  );
  assert.equal(data.results[4].ret_code, 110001);
  assert.deepEqual(
    calls.filter((r) => r.endpoint === "import_urls").map((r) => r.body),
    [{ ...kb, urls: [urls[0], urls[1], urls[4], urls[6]] }],
  );
});
test("会话关联的授权、回执及未知结果保护", async () => {
  const input = { ...kb, kind: "session", content_id: "synthetic", title: "title" };
  const { run, calls } = setup(
    (req) => (req.endpoint === "add_knowledge" ? ok({ media_id: "s" }) : localTarget(req)),
    write,
  );
  assert.equal((await run("link_content", input)).status, "verified");
  assert.deepEqual(calls.find((r) => r.endpoint === "add_knowledge").body, {
    ...kb,
    media_type: 12,
    title: "title",
    session_info: { content_id: "synthetic" },
  });
  const lost = setup((req) => (req.endpoint === "add_knowledge" ? interrupted() : localTarget(req)), write);
  assert.equal((await lost.error("WRITE_OUTCOME_UNKNOWN", "link_content", input)).status, "unknown");
  assert.equal(lost.calls.filter((r) => r.endpoint === "add_knowledge").length, 1);
  await setup(() => ok({}), auth).error("READ_ONLY", "link_content", input);
  await setup(() => ok({}), write).error("BASE_NOT_ALLOWED", "link_content", {
    ...input,
    knowledge_base_id: "private",
  });
});

test("嵌套凭证和请求头在 JSON 页和两种 MCP 输出中消除", async () => {
  const data = {
    "x-cos-security-token": "do-not-return",
    "X-IMA-Signature": "do-not-return",
    request_headers: { "x-ima-sign": "do-not-return" },
    "q-signature": "do-not-return",
  };
  const { call } = setup(() => ok({ content: JSON.stringify({ items: [data] }) }));
  const result = await call("get_note_structure", { note_id: "1" });
  assert.equal(result.isError, false);
  assert.deepEqual(result.structuredContent.value, { items: [{}] });
  assert.doesNotMatch(JSON.stringify(result), /do-not-return/);
});
test("原文拒绝错误 HTML，媒体授权和签名值即使出现在响应文本也不透出", async () => {
  const { run, error } = setup(() => original(13, { "X-IMA-Sign": "echo-secret" }), env, {
    ...options,
    external: (() => {
      let calls = 0;
      return async () =>
        ++calls === 1
          ? new Response("echo-secret synthetic-only")
          : new Response("<html>login</html>", { headers: { "content-type": "text/html" } });
    })(),
  });
  assert.doesNotMatch(
    JSON.stringify(await run("read_media", { media_id: "m" })),
    /echo-secret|synthetic-only/,
  );
  await error("UNEXPECTED_HTML", "read_media", { media_id: "m" });
});
test("不允许把临时签名地址添加为公开链接", async () => {
  const { run, calls } = setup(localTarget, env, {
    ...options,
    external: async () => new Response("web", { headers: { "content-type": "text/html" } }),
  });
  const data = await run("import_urls", {
    ...kb,
    urls: [url, "https://example.org/?%73ignature=do-not-return"],
  });
  assert.deepEqual(
    data.results.map((row) => row.code),
    ["URL_DENIED", "URL_DENIED"],
  );
  assert.equal(calls.filter((r) => r.endpoint === "import_urls").length, 0);
});
test("会话的冲突回执不能由后续回读提升为成功", async () => {
  const { run } = setup(
    (req) =>
      req.endpoint === "add_knowledge"
        ? ok({ media_id: "s", knowledge_base_id: "different", media_type: 1 })
        : localTarget(req),
    write,
  );
  const result = await run("link_content", {
    ...kb,
    kind: "session",
    content_id: "synthetic",
    title: "title",
  });
  assert.equal(result.status, "partial_success");
  assert.equal(result.code, "IDENTITY_CONFLICT");
});
test("DNS 未返回时立即响应取消，且不再连接目标", async () => {
  const stop = new AbortController();
  const api = new Api(config(env), stop.signal, {
    lookup: async () => new Promise(() => {}),
    external: async () => assert.fail(),
  });
  const pending = remoteBytes(api, "https://example.org", 10);
  stop.abort();
  await assert.rejects(pending, { code: "CANCELLED" });
});
test("短文件密码不破坏原始 ID 及分页摘要", async () => {
  const { run } = setup(() => ok({ content: "例子123" }), { ...auth, IMA_FILE_PASSWORD: "1" });
  const data = await run("get_note", { note_id: "111", max_chars: 1 });
  assert.equal(data.note_id, "111");
  assert.equal(data.revision, hash("例子123"));
  assert.equal(
    (await run("get_note", { note_id: "111", offset: 1, revision: data.revision })).content,
    "子123",
  );
});
for (const code of [100003, 110013]) {
  test("上游内部故障或取消保留未知写入结果 " + code, async () => {
    const { error, calls } = setup(() => Response.json({ code }), write);
    await error("WRITE_OUTCOME_UNKNOWN", "create_note", { content: "原始" });
    assert.equal(calls.length, 1);
  });
}

test("清理失败不会覆盖已核对的远程回执或本地保存结果", async (t) => {
  const root = await dir(t);
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const { temporary, saveOutput } = await import("../dist/files.js");
  const api = new Api(config({ ...env, IMA_DOWNLOAD_ROOT: root }), new AbortController().signal);
  const fail = async () => {
    throw new Error("cleanup");
  };
  const rmMock = t.mock.method(fs, "rm", fail);
  const rmdirMock = t.mock.method(fs, "rmdir", fail);
  syncBuiltinESMExports();
  try {
    const outcome = await temporary(async () => ({ media_id: "m1", status: "verified" }), root);
    assert.deepEqual(outcome, { media_id: "m1", status: "verified", cleanup_failed: true });
    const published = await saveOutput(api, "ok.txt", async (file) => {
      await file.writeFile("ok");
      return { size: 2 };
    });
    assert.equal(published.cleanup_failed, true);
    assert.equal(await readFile(published.path, "utf8"), "ok");
  } finally {
    rmMock.mock.restore();
    rmdirMock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("公众号文章由官方接口解析，不依赖本地登录跳转，仍拒绝非公网 DNS", async () => {
  const urls = ["https://mp.weixin.qq.com/s/realistic_id", "https://mp.weixin.qq.com/s?__biz=abc&mid=123"];
  const never = async () => assert.fail("不应请求微信页面或登录态");
  const { run, calls } = setup(
    (req) =>
      req.endpoint === "import_urls"
        ? ok({ results: Object.fromEntries(urls.map((url) => [url, { url, ret_code: 0, media_id: "m" }])) })
        : localTarget(req),
    env,
    { ...options, external: never },
  );
  assert.deepEqual(
    (await run("import_urls", { ...kb, urls })).results.map((r) => r.status),
    ["verified", "verified"],
  );
  assert.deepEqual(
    calls.filter((r) => r.endpoint === "import_urls").map((r) => r.body),
    [{ ...kb, urls }],
  );
  const denied = setup(localTarget, env, { lookup: async () => ["10.0.0.1"], external: never });
  assert.equal((await denied.run("import_urls", { ...kb, urls })).results[0].code, "URL_DENIED");
  assert.equal(
    denied.calls.some((r) => r.endpoint === "import_urls"),
    false,
  );
});
