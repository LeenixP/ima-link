import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../dist/config.js";
import { Api } from "../dist/http.js";
import { management, verifyPrivate } from "../dist/manage.js";
import { auth, contract, end, interrupted, ok, write } from "./fixture.mjs";

const permissions = { ...write, IMA_ENABLE_MANAGEMENT: "true", IMA_ALLOW_CREATE_BASE: "true" };
const base = { id: "kb", name: "合成知识库" };
const hit = {
  kb_id: base.id,
  kb_name: base.name,
  role_type: "创建者",
  base_type: "个人知识库",
  member_count: "1",
};
const book = { name: "测试笔记本", folder_id: "90071992547409930001", folder_type: 0, parent_folder_id: "" };
const root = { folder_id: base.id, name: base.name, parent_folder_id: "" };
const sub = { folder_id: "p", name: "父目录", parent_folder_id: base.id };
const folder = { knowledge_base_id: base.id, name: "子目录" };
const inputs = {
  ima_create_notebook: { folder_name: book.name },
  ima_create_knowledge_base: { name: base.name, description: "测试简介" },
  ima_create_folder: folder,
};
const books = (...items) => ok({ ...end, note_folder_infos: items });
const search = (...items) => ok({ ...end, info_list: items });
const addable = (...items) => ok({ ...end, addable_knowledge_base_list: items });
const details = (item = base) => ok({ infos: { kb: item } });
const rights = () => [details(), search(hit), addable(base)];
const list = (path, ...items) => ok({ ...end, current_path: path, knowledge_list: items });
const entry = { media_id: "child", title: folder.name, media_type: 99, parent_folder_id: base.id };
const child = { folder_id: "child", name: folder.name, parent_folder_id: base.id };
const received = () => ok({ folder_id: book.folder_id, folder_name: book.name });
const error = (code) => Response.json({ code, message: "不可信上游消息" });

function harness(responses, options = {}) {
  const cfg = config({ ...permissions, ...options });
  const calls = [];
  const client = () =>
    new Api(cfg, new AbortController().signal, {
      backoffMs: 0,
      fetch: async (url, init) => {
        const { method, headers, redirect, credentials } = init;
        const endpoint = url.split("/").at(-1);
        calls.push({ url, endpoint, body: JSON.parse(init.body), method, headers, redirect, credentials });
        return responses.shift();
      },
    });
  const run = async (name, input = inputs[name]) => management[name].run(client(), input);
  const createBook = (input) => run("ima_create_notebook", input);
  const createBase = (input) => run("ima_create_knowledge_base", input);
  const createFolder = (input) => run("ima_create_folder", input);
  const writes = () =>
    calls.filter((c) => ["add_notebook", "create_knowledge_base", "create_folder"].includes(c.endpoint));
  return { cfg, calls, client, run, createBook, createBase, createFolder, writes };
}

test("管理工具全部标记为实验性写入，每个参数都有说明", () => {
  assert.deepEqual(Object.keys(management).sort(), Object.keys(inputs).sort());
  for (const tool of Object.values(management)) {
    assert.equal(tool.write, true);
    assert.match(tool.description, /实验性/);
    for (const param of Object.values(tool.schema.shape)) assert.ok(param.description?.length);
  }
});

test("默认只读，管理与新建个人库的授权必须分别显式开启", async () => {
  for (const [options, code] of [
    [{ IMA_READ_ONLY: undefined }, "READ_ONLY"],
    [{ IMA_ENABLE_MANAGEMENT: undefined }, "MANAGEMENT_DISABLED"],
    [{ IMA_ENABLE_MANAGEMENT: "TRUE" }, "MANAGEMENT_DISABLED"],
    [{ IMA_OPENAPI_CLIENTID: undefined }, "NOT_CONFIGURED"],
  ]) {
    const h = harness([], options);
    for (const key of Object.keys(inputs)) await assert.rejects(h.run(key), { code });
    assert.equal(h.calls.length, 0);
  }
  const h = harness([books(book)], { IMA_ALLOW_CREATE_BASE: undefined });
  await assert.rejects(h.createBase(), { code: "MANAGEMENT_DISABLED" });
  assert.equal(h.calls.length, 0);
  assert.equal((await h.createBook()).created, false);
});

test("禁止参数提权、指定共享类型、伪造父目录名或传入畸形名称和 ID", async () => {
  const h = harness([]);
  for (const name of ["", " ", " 空白", "换\n行", "\ud800", "a".repeat(257)]) {
    await assert.rejects(h.createBook({ folder_name: name }), { code: "INVALID_INPUT" });
    await assert.rejects(h.createBase({ name }), { code: "INVALID_INPUT" });
    await assert.rejects(h.createFolder({ ...folder, name }), { code: "INVALID_INPUT" });
  }
  await assert.rejects(h.createBook({ folder_name: "a", manage: true }), { code: "INVALID_INPUT" });
  for (const changes of [{ type: 1002 }, { name: "库".repeat(26) }, { description: "a".repeat(151) }])
    await assert.rejects(h.createBase({ name: "新库", ...changes }), { code: "INVALID_INPUT" });
  for (const changes of [
    { folder_name: "另一个目录" },
    { kb_name: "伪造" },
    { folder_id: "kb" },
    { folder_id: "x y" },
    { knowledge_base_id: "\ud800" },
  ])
    await assert.rejects(h.createFolder({ ...folder, ...changes }), { code: "INVALID_INPUT" });
  await assert.rejects(verifyPrivate(h.client(), " "), { code: "INVALID_INPUT" });
  assert.equal(h.calls.length, 0);
});

test("笔记本以字符串 0 开始分页，创建只发送名称，第二页 ID 和名称一致才确认", async () => {
  const h = harness([
    books({ ...book, folder_id: "other", name: book.name + "副本" }),
    received(),
    ok({ is_end: false, next_cursor: "p2", note_folder_infos: [] }),
    books({ ...book, folder_type: "0" }),
  ]);
  assert.deepEqual(await h.createBook(), { status: "verified", folder_id: book.folder_id, created: true });
  contract(h.calls[0], "note/list_notebook", { cursor: "0", limit: 20 });
  contract(h.calls[1], "note/add_notebook", { folder_name: book.name });
  contract(h.calls[2], "note/list_notebook", { cursor: "0", limit: 20 });
  contract(h.calls[3], "note/list_notebook", { cursor: "p2", limit: 20 });
});

test("笔记本已存在或服务端返回 210030 时只认唯一自建笔记本，不声称本次创建", async () => {
  for (const prefix of [[], [books(), error(210030)]]) {
    const h = harness([...prefix, books(book)]);
    assert.deepEqual(await h.createBook(), { status: "verified", folder_id: book.folder_id, created: false });
    assert.equal(h.writes().length, prefix.length ? 1 : 0);
  }
  const h = harness([books(), error(210030), books(), books(book)]);
  assert.equal((await h.createBook()).status, "failed");
  assert.equal((await h.createBook()).created, false);
  assert.equal(h.writes().length, 1);
});

test("系统笔记本、身份不全、同名多 ID 和分页循环均阻止写入", async () => {
  for (const replies of [
    [books({ ...book, folder_type: 1 })],
    [books({ ...book, folder_type: undefined })],
    [books({ ...book, folder_id: "" })],
    [books({ ...book, folder_id: "0" })],
    [books({ ...book, parent_folder_id: "other" })],
    [
      ok({ is_end: false, next_cursor: "p2", note_folder_infos: [book] }),
      books({ ...book, folder_id: "other" }),
    ],
    [ok({ is_end: false, next_cursor: "0", note_folder_infos: [] })],
  ]) {
    const h = harness(replies);
    await assert.rejects(h.createBook(), { code: /^(IDENTITY_CONFLICT|INVALID_RESPONSE|INVALID_CURSOR)$/ });
    assert.equal(h.writes().length, 0);
  }
});

test("相同目标的独立 Api 请求共享并发保护，完成后只读发现已有对象", async () => {
  const h = harness([books(), received(), books(book), books(book)]);
  const first = h.createBook();
  await assert.rejects(h.createBook(), { code: "BUSY" });
  assert.equal((await first).created, true);
  assert.equal((await h.createBook()).created, false);
  assert.equal(h.writes().length, 1);
});

test("回执丢失只读查找候选，不能把同名认作已创建，也不能再次发送", async () => {
  const h = harness([books(), interrupted(), books(), books(book)]);
  const unknown = await h.createBook();
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.reason_code, "WRITE_OUTCOME_UNKNOWN");
  const next = await h.createBook();
  assert.equal(next.status, "unknown");
  assert.equal(next.candidate_id, book.folder_id);
  assert.equal(next.folder_id, undefined);
  assert.equal(h.writes().length, 1);
});

test("已受理但延迟可见时保留回执，后续只读核对成功", async () => {
  const h = harness([books(), received(), books(), books(book)]);
  const first = await h.createBook();
  assert.equal(first.status, "accepted_unverified");
  assert.equal(first.receipt_id, book.folder_id);
  assert.equal((await h.createBook()).status, "verified");
  assert.equal(h.writes().length, 1);
});

test("回执缺失、回执名称错误、回读 ID 冲突、回读失败均不能误报 verified", async () => {
  for (const [receipt, read, status] of [
    [ok({}), books(book), "accepted_unverified"],
    [ok({ folder_name: "另一个", folder_id: book.folder_id }), books(book), "partial_success"],
    [received(), books({ ...book, folder_id: "other" }), "partial_success"],
    [received(), error(220030), "accepted_unverified"],
  ]) {
    const h = harness([books(), receipt, read]);
    const result = await h.createBook();
    assert.equal(result.status, status);
    assert.equal(result.folder_id, undefined);
    assert.equal(h.writes().length, 1);
    assert.doesNotMatch(JSON.stringify(result), /不可信上游消息/);
  }
});

test("创建个人库无需已有白名单，固定使用 KBT_MINE_KB，三路回读后也不自动授权", async () => {
  const h = harness([search(), addable(), ok(base), search(hit), addable(base), details()], {
    IMA_ALLOWED_BASE_IDS: "",
  });
  assert.deepEqual(await h.createBase(), { status: "verified", knowledge_base_id: base.id, created: true });
  contract(h.calls[0], "wiki/search_knowledge_base", { query: base.name, cursor: "", limit: 20 });
  contract(h.calls[2], "wiki/create_knowledge_base", {
    ...inputs.ima_create_knowledge_base,
    type: "KBT_MINE_KB",
  });
  contract(h.calls[4], "wiki/get_addable_knowledge_base_list", { cursor: "", limit: 50 });
  contract(h.calls[5], "wiki/get_knowledge_base", { ids: ["kb"] });
  assert.equal(h.cfg.allowed.size, 0);
  await assert.rejects(h.createFolder(), { code: "BASE_NOT_ALLOWED" });
  assert.equal(h.calls.length, 6);
});

test("独立 verifyPrivate 仅需读权限，按库名分页核对 ID，忽略无关的非私人库", async () => {
  const foreign = { kb_id: "other", kb_name: base.name + "副本", base_type: "共享知识库" };
  const h = harness(
    [
      details(),
      ok({ is_end: false, next_cursor: "p2", info_list: [foreign] }),
      search({ ...hit, member_count: 1 }),
      ok({ is_end: false, next_cursor: "p3", addable_knowledge_base_list: [foreign] }),
      addable(base),
    ],
    { ...auth, IMA_READ_ONLY: undefined, IMA_ALLOWED_BASE_IDS: "" },
  );
  assert.deepEqual(await verifyPrivate(h.client(), "kb"), { name: base.name });
  assert.equal(h.calls[2].body.cursor, "p2");
  assert.equal(h.calls[4].body.cursor, "p3");
  assert.equal(h.writes().length, 0);
});

test("同名个人库只读返回已有 ID，同名共享库、非唯一或不一致的可见名单拒绝创建", async () => {
  const existing = harness([search(hit), addable(base), details()]);
  assert.deepEqual(await existing.createBase(), {
    status: "verified",
    created: false,
    knowledge_base_id: "kb",
  });
  assert.equal(existing.writes().length, 0);
  for (const replies of [
    [search({ ...hit, base_type: "共享知识库" })],
    [search(hit, { ...hit, kb_id: "other" })],
    [search(), addable(base)],
    [search(hit), addable()],
    [search(hit), addable({ ...base, id: "other" })],
  ]) {
    const h = harness(replies);
    await assert.rejects(h.createBase(), { code: /^(BASE_NOT_ALLOWED|IDENTITY_CONFLICT)$/ });
    assert.equal(h.writes().length, 0);
  }
});

test("个人库创建回执冲突、权限变更、上游拒绝或未返回 ID 都不能授权后续写入", async () => {
  for (const [receipt, replies, status] of [
    [ok({ ...base, id: "other" }), [search(hit), addable(base), details()], "partial_success"],
    [ok(base), [search({ ...hit, member_count: "2" })], "partial_success"],
    [ok({}), [search(hit), addable(base), details()], "accepted_unverified"],
    [error(100003), [search(hit), addable(base), details()], "unknown"],
  ]) {
    const h = harness([search(), addable(), receipt, ...replies], { IMA_ALLOWED_BASE_IDS: "" });
    const response = await h.createBase();
    assert.equal(response.status, status);
    assert.equal(response.knowledge_base_id, undefined);
    assert.equal(h.cfg.allowed.size, 0);
    assert.equal(h.writes().length, 1);
  }
  const h = harness([search(), addable(), error(220030)]);
  await assert.rejects(h.createBase(), { code: "PERMISSION_DENIED" });
  assert.equal(h.calls.length, 3);
});

test("缺少库详情、单人及创建者证据、可添加权限或存在身份冲突时拒绝写目录", async () => {
  for (const replies of [
    [ok({ infos: {} })],
    [details({ ...base, kb_id: "other" })],
    [details({ ...base, name: "other" }), search(hit)],
    [details({ ...base, is_shared: true })],
    [details({ ...base, type: 1002 })],
    [details(), search(), addable()],
    [details(), search(hit), addable()],
    [details(), search(hit), addable({ ...base, is_public: true })],
    [details(), search(hit), addable({ ...base, id: "other" })],
    ...[
      { role_type: undefined },
      { role_type: "管理员" },
      { base_type: "共享知识库" },
      { member_count: "2" },
      { member_count: undefined },
      { base_type: undefined },
      { member_count: true },
      { kb_name: "错库" },
      { kb_id: "other" },
      { id: "other" },
    ].map((extra) => [details(), search({ ...hit, ...extra }), addable(base)]),
  ]) {
    const h = harness(replies);
    await assert.rejects(h.createFolder(), { code: /^(BASE_NOT_ALLOWED|IDENTITY_CONFLICT)$/ });
    assert.equal(h.writes().length, 0);
    assert.ok(h.calls.every((c) => c.endpoint !== "get_knowledge_list"));
  }
});

test("建根目录时不传父 ID，前后复核权限，回读类型 99 及新目录自己的路径", async () => {
  const h = harness([
    ...rights(),
    list([root]),
    ok({ media_id: "child" }),
    ...rights(),
    list([root], entry),
    list([root, child]),
  ]);
  assert.deepEqual(await h.createFolder(), { status: "verified", created: true, folder_id: "child" });
  contract(h.writes()[0], "wiki/create_folder", { ...folder, kb_name: base.name });
  assert.equal(h.calls.at(-1).body.folder_id, "child");
  assert.equal(h.calls.filter((c) => c.endpoint === "get_knowledge_base").length, 2);
});

test("多级目录由路径取父名称，翻页确认新目录归属，再次调用不重复创建", async () => {
  const path = [root, sub];
  const after = () => [
    ...rights(),
    ok({ is_end: false, next_cursor: "p2", current_path: path, knowledge_list: [] }),
    list(path, { ...entry, parent_folder_id: "p" }),
    list([...path, { ...child, parent_folder_id: "p" }]),
  ];
  const h = harness([...rights(), list(path), ok({ media_id: "child" }), ...after(), ...after()]);
  const input = { ...folder, folder_id: sub.folder_id };
  assert.deepEqual(await h.createFolder(input), { status: "verified", folder_id: "child", created: true });
  assert.deepEqual(await h.createFolder(input), { status: "verified", folder_id: "child", created: false });
  assert.equal(h.writes().length, 1);
  contract(h.writes()[0], "wiki/create_folder", { ...input, kb_name: base.name, folder_name: sub.name });
});

test("目录路径缺失、根库错位、父目录矛盾或同名文件均禁止写入", async () => {
  for (const reply of [
    list(undefined),
    list([]),
    list([root]),
    list([sub]),
    list([{ ...root, name: "另一库" }, sub]),
    list([root, sub, sub]),
    list([root, { ...sub, parent_folder_id: "other" }]),
    list([root, sub], { ...entry, media_type: 1, parent_folder_id: "p" }),
    list([root, sub], entry),
  ]) {
    const h = harness([...rights(), reply]);
    await assert.rejects(h.createFolder({ ...folder, folder_id: sub.folder_id }), {
      code: "IDENTITY_CONFLICT",
    });
    assert.equal(h.writes().length, 0);
  }
});

test("创建目录后验证回执与完整路径，回读缺失父 ID、错位或变更权限时不得确认", async () => {
  const receipt = () => ok({ media_id: "child" });
  for (const [result, after] of [
    [
      ok({ media_id: "child", knowledge_base_id: "other" }),
      [...rights(), list([root], entry), list([root, child])],
    ],
    [receipt(), [...rights(), list([root], { ...entry, parent_folder_id: undefined })]],
    [receipt(), [...rights(), list([root], entry), list([root, sub, child])]],
    [receipt(), [...rights(), list([root], entry), list([root, { ...child, name: "other" }])]],
    [receipt(), [details(), search({ ...hit, role_type: "普通成员" })]],
  ]) {
    const h = harness([...rights(), list([root]), result, ...after]);
    const answer = await h.createFolder();
    assert.equal(answer.status, "partial_success");
    assert.equal(answer.folder_id, undefined);
    assert.equal(h.writes().length, 1);
  }
});

test("前置查询失败会释放保护，独立服务配置之间不复用锁或候选 ID", async () => {
  const first = harness([error(220030), books(), interrupted(), books()]);
  const second = harness([books(), received(), books(book)]);
  await assert.rejects(first.createBook(), { code: "PERMISSION_DENIED" });
  const failed = first.createBook();
  const success = second.createBook();
  assert.equal((await failed).status, "unknown");
  assert.equal((await success).status, "verified");
  assert.equal(first.writes().length, 1);
  assert.equal(second.writes().length, 1);
});

test("跨页同一 ID 对应不同名称，或笔记本列表超过核对上限，均不能继续写入", async () => {
  const first = harness([
    ok({ note_folder_infos: [book], is_end: false, next_cursor: "p2" }),
    books({ ...book, name: "不同名称" }),
  ]);
  await assert.rejects(first.createBook(), { code: "IDENTITY_CONFLICT" });
  assert.equal(first.writes().length, 0);
  const long = harness(
    Array.from({ length: 10 }, (_, i) => ok({ note_folder_infos: [], is_end: false, next_cursor: "p" + i })),
  );
  await assert.rejects(long.createBook(), { code: "PAGE_LIMIT" });
  assert.equal(long.writes().length, 0);
  const other = harness([
    ok({ info_list: [hit], is_end: false, next_cursor: "p2" }),
    search({ ...hit, kb_name: "不同名称" }),
  ]);
  await assert.rejects(other.createBase(), { code: "IDENTITY_CONFLICT" });
  assert.equal(other.writes().length, 0);
});

test("同名库的已知简介与请求冲突时禁止冒认或再次创建", async () => {
  const h = harness([search({ ...hit, description: "另一个用途" })]);
  await assert.rejects(h.createBase(), { code: "IDENTITY_CONFLICT" });
  assert.equal(h.writes().length, 0);
});

test("父目录回读时已移动，即使新旧路径各自完整也不能确认创建位置", async () => {
  const moved = [root, sub, { folder_id: "mid", name: "中间层", parent_folder_id: "p" }];
  const parent = { folder_id: "parent", name: "目标父目录", parent_folder_id: "kb" };
  moved.push({ ...parent, parent_folder_id: "mid" });
  const h = harness([
    ...rights(),
    list([root, parent]),
    ok({ media_id: "child" }),
    ...rights(),
    list(moved, { ...entry, parent_folder_id: "parent" }),
    list([...moved, { ...child, parent_folder_id: "parent" }]),
  ]);
  const result = await h.createFolder({ ...folder, folder_id: "parent" });
  assert.equal(result.status, "partial_success");
  assert.equal(result.reason_code, "IDENTITY_CONFLICT");
  assert.equal(h.writes().length, 1);
});
