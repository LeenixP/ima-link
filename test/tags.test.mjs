import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { config } from "../dist/config.js";
import { Api } from "../dist/http.js";
import { createServer } from "../dist/server.js";
import { tags } from "../dist/tags.js";
import { contract, end, interrupted, ok, write } from "./fixture.mjs";

const base = { id: "kb", name: "合成测试库" };
const target = { knowledge_base_id: base.id, kb_name: base.name };
const root = { folder_id: base.id, name: base.name, parent_folder_id: "" };
const parent = { folder_id: "parent", name: "父目录", parent_folder_id: base.id };
const child = { folder_id: "child", name: "子目录", parent_folder_id: parent.folder_id };
const path = [root, parent, child];
const file = {
  media_id: "90071992547409939991",
  title: "项目 说明📘.pdf",
  parent_folder_id: child.folder_id,
  media_type: 1,
  tags: [],
};
const kb = { knowledge_base_id: base.id };
const add = { ...kb, action: "add", tag_name: "网关", folder_id: child.folder_id, media_id: file.media_id };
const remove = { ...add, action: "remove" };
const rename = { ...kb, action: "rename", tag_name: add.tag_name, new_tag_name: "已评审" };
const details = () => ok({ infos: { kb: base } });
const rights = (extra = {}, addable = [base]) => [
  details(),
  ok({
    ...end,
    info_list: [{ ...base, base_type: "个人知识库", role_type: "创建者", member_count: "1", ...extra }],
  }),
  ok({ ...end, addable_knowledge_base_list: addable }),
];
const next = { is_end: false, next_cursor: "next" };
const folder = (knowledge_list, current_path = path, paging = end) =>
  ok({ current_path, knowledge_list, ...paging });
const item = (names = [], extra = {}) => folder([{ ...file, tags: names, ...extra }]);
const list = (names, paging = end) => ok({ items: names.map((tag_name) => ({ tag_name })), ...paging });
const denied = () => Response.json({ code: 220030, message: "untrusted-upstream" });

function harness(replies, env = {}) {
  const calls = [];
  const cfg = config({ ...write, IMA_ENABLE_MANAGEMENT: "true", ...env });
  const client = () =>
    new Api(cfg, new AbortController().signal, {
      backoffMs: 0,
      fetch: async (url, init) => {
        const { method, headers, redirect, credentials } = init;
        calls.push({
          url,
          endpoint: url.split("/").at(-1),
          body: JSON.parse(init.body),
          method,
          headers,
          redirect,
          credentials,
        });
        return replies.shift();
      },
    });
  return {
    calls,
    writes: () => calls.filter((c) => c.endpoint.startsWith("tag_") && c.endpoint !== "tag_list"),
    read: async (input = kb) => tags.ima_list_tags.run(client(), input),
    edit: async (input = add) => tags.ima_manage_tags.run(client(), input),
  };
}

test("标签工具的读写属性、实验性说明及全部顶层参数描述", () => {
  assert.deepEqual(Object.keys(tags).sort(), ["ima_list_tags", "ima_manage_tags"]);
  assert.equal(tags.ima_list_tags.write, false);
  assert.equal(tags.ima_manage_tags.write, true);
  for (const t of Object.values(tags)) {
    assert.match(t.description, /实验性/);
    for (const field of Object.values(t.schema.shape)) assert.ok(field.description?.length);
  }
});

test("关闭管理扩展或缺少凭证时禁止发请求，写权限和白名单互相独立", async () => {
  for (const [env, code] of [
    [{ IMA_ENABLE_MANAGEMENT: undefined }, "MANAGEMENT_DISABLED"],
    [{ IMA_ENABLE_MANAGEMENT: "TRUE" }, "MANAGEMENT_DISABLED"],
    [{ IMA_OPENAPI_APIKEY: undefined }, "NOT_CONFIGURED"],
    [{ IMA_ALLOWED_BASE_IDS: "other" }, "BASE_NOT_ALLOWED"],
    [{ IMA_READ_ONLY: undefined }, "READ_ONLY"],
  ]) {
    const h = harness([], env);
    if (code === "MANAGEMENT_DISABLED" || code === "NOT_CONFIGURED") await assert.rejects(h.read(), { code });
    for (const input of [add, remove, rename]) await assert.rejects(h.edit(input), { code });
    assert.equal(h.calls.length, 0);
  }
});

test("仅开启管理扩展时可只读分页，名称由库详情提供，不带入无关响应字段", async () => {
  const h = harness(
    [
      details(),
      ok({ ...next, items: [{ tag_name: "网关", token: "untrusted-upstream" }] }),
      details(),
      list([]),
    ],
    { IMA_READ_ONLY: undefined, IMA_ALLOWED_BASE_IDS: "" },
  );
  assert.deepEqual(await h.read(), { ...kb, ...next, items: [{ tag_name: "网关" }] });
  const result = await h.read({ ...kb, keyword: "网", cursor: "next" });
  assert.equal(result.is_end, true);
  assert.deepEqual(result.items, []);
  contract(h.calls[0], "wiki/get_knowledge_base", { ids: ["kb"] });
  contract(h.calls[1], "wiki/tag_list", { ...target, limit: 50 });
  contract(h.calls[3], "wiki/tag_list", { ...target, limit: 50, keyword: "网", cursor: "next" });
  assert.equal(h.calls.length, 4);
});

test("库身份矛盾、标签列表损坏和无效下一页不回退为空列表", async () => {
  for (const [replies, code] of [
    [[ok({ infos: {} })], "BASE_NOT_FOUND"],
    [[details(), list([], { ...end, knowledge_base_id: "other" })], "IDENTITY_CONFLICT"],
    [[details(), list([], { ...end, kb_name: "另一个库" })], "IDENTITY_CONFLICT"],
    [[details(), ok(end)], "INVALID_RESPONSE"],
    [[details(), list([null])], "INVALID_RESPONSE"],
    [[details(), list([" "])], "INVALID_RESPONSE"],
    [[details(), list([], next)], "INVALID_CURSOR"],
  ]) {
    const h = harness(replies);
    await assert.rejects(h.read({ ...kb, cursor: "next" }), { code });
    assert.equal(h.writes().length, 0);
  }
});

test("拒绝删除、合并、伪造库名、越权选项、非法 ID 和不适用的参数组合", async () => {
  const h = harness([]);
  for (const extra of [
    { action: "delete" },
    { action: "merge" },
    { kb_name: base.name },
    { item_name: "伪造" },
    { writable: true },
    { media_id: "a b" },
    { media_id: undefined },
    { folder_id: "kb" },
    { media_id: "child" },
    { media_id: "kb" },
    { knowledge_base_id: "\ud800" },
    { new_tag_name: "意外" },
  ])
    await assert.rejects(h.edit({ ...add, ...extra }), { code: "INVALID_INPUT" });
  for (const extra of [
    { new_tag_name: undefined },
    { new_tag_name: rename.tag_name },
    { media_id: file.media_id },
    { title: file.title },
    { folder_id: "child" },
    { allow_merge: true },
    { tag_name: "ABC", new_tag_name: "ａｂｃ" },
  ])
    await assert.rejects(h.edit({ ...rename, ...extra }), { code: "INVALID_INPUT" });
  await assert.rejects(h.read({ ...kb, kb_name: base.name }), { code: "INVALID_INPUT" });
  assert.equal(h.calls.length, 0);
});

test("按 Unicode 码点校验 1 到 25 字符，拒绝不可见、换行和孤立代理字符", async () => {
  const h = harness([]);
  for (const value of [
    "",
    " ",
    " 首",
    "尾 ",
    "\ud800",
    "换\n行",
    "字\0符",
    "\u200b",
    "\u202e",
    "字".repeat(26),
    "📘".repeat(26),
  ]) {
    await assert.rejects(h.edit({ ...add, tag_name: value }), { code: "INVALID_INPUT" });
    await assert.rejects(h.edit({ ...rename, new_tag_name: value }), { code: "INVALID_INPUT" });
    await assert.rejects(h.read({ ...kb, keyword: value }), { code: "INVALID_INPUT" });
  }
  assert.equal(h.calls.length, 0);
  const name = "📘".repeat(25);
  const valid = harness([...rights(), item([name])]);
  assert.equal((await valid.edit({ ...add, tag_name: name })).changed, false);
});

test("共享库、非本人创建、非单人、无添加权限禁止关联与全库改名", async () => {
  for (const input of [add, remove, rename]) {
    for (const responses of [
      rights({ base_type: "共享知识库" }),
      rights({ role_type: "管理员" }),
      rights({ member_count: 2 }),
      rights({ member_count: undefined }),
      rights({}, []),
      rights({ is_public: true }),
    ]) {
      const h = harness(responses);
      await assert.rejects(h.edit(input), { code: "BASE_NOT_ALLOWED" });
      assert.ok(
        !h.calls.some(({ endpoint }) => endpoint.startsWith("tag_") || endpoint === "get_knowledge_list"),
      );
    }
  }
});

test("多级目录分页定位唯一资料，以真实标题和完整 ID 关联并复核权限、路径及标签集合", async () => {
  const h = harness([
    ...rights(),
    folder([], path, next),
    item(["已有"]),
    ok({}),
    ...rights(),
    item(["网关", "已有"]),
  ]);
  assert.deepEqual(await h.edit(), { ...add, status: "verified", changed: true });
  contract(h.calls[3], "wiki/get_knowledge_list", { ...kb, folder_id: "child", cursor: "", limit: 50 });
  contract(h.calls[4], "wiki/get_knowledge_list", { ...kb, folder_id: "child", cursor: "next", limit: 50 });
  contract(h.writes()[0], "wiki/tag_add", {
    ...target,
    item_id: file.media_id,
    item_name: file.title,
    tag_name: "网关",
  });
  assert.equal(h.writes().length, 1);
  assert.equal(h.calls.filter((c) => c.endpoint === "get_knowledge_base").length, 2);
});

test("根目录解除单条关联，保留其他标签，禁止下发标签删除操作", async () => {
  const atRoot = (tags) => folder([{ ...file, parent_folder_id: base.id, tags }], [root]);
  const h = harness([...rights(), atRoot(["网关", "保留"]), ok({}), ...rights(), atRoot(["保留"])]);
  const result = await h.edit({ ...remove, folder_id: undefined, title: file.title });
  assert.equal(result.status, "verified");
  contract(h.calls[3], "wiki/get_knowledge_list", { ...kb, cursor: "", limit: 50 });
  contract(h.writes()[0], "wiki/tag_remove", {
    ...target,
    item_id: file.media_id,
    item_name: file.title,
    tag_name: "网关",
  });
  assert.equal(h.writes().length, 1);
});

test("已关联和已解除时核对即可，不重复写入", async () => {
  const h = harness([...rights(), item(["网关"]), ...rights(), item([])]);
  for (const input of [add, remove])
    assert.deepEqual(await h.edit(input), { ...input, status: "verified", changed: false });
  assert.equal(h.writes().length, 0);
});

test("目录根、父链、归属、标题、条目类型或标签证据异常时不下发写请求", async () => {
  for (const reply of [
    ok({ ...end, knowledge_list: [file] }),
    folder([file], []),
    folder([file], [root, child]),
    folder([file], [root, parent]),
    folder([file], [root, parent, parent, child]),
    folder([file], [{ ...root, name: "错误" }, parent, child]),
    folder([file], [root, { ...parent, parent_folder_id: "other" }, child]),
    folder([file], [root, parent, { ...child, parent_folder_id: undefined }]),
    item([], { parent_folder_id: "other" }),
    item([], { parent_folder_id: undefined }),
    item([], { title: "" }),
    item([], { title: "不完整…" }),
    item([], { media_type: 99 }),
    item([], { tags: undefined }),
    item([], { tags: {} }),
    item([123]),
    item([""]),
    item(["重复", "重复"]),
    folder([]),
    folder([file, file]),
  ]) {
    const h = harness([...rights(), reply]);
    await assert.rejects(h.edit(), { code: /^(IDENTITY_CONFLICT|INVALID_RESPONSE|MEDIA_NOT_FOUND)$/ });
    assert.equal(h.writes().length, 0);
  }
  const h = harness([...rights(), item()]);
  await assert.rejects(h.edit({ ...add, title: "错误标题" }), { code: "IDENTITY_CONFLICT" });
  assert.equal(h.writes().length, 0);
});

test("即使首屏已命中也要检查后续目录页的重复 ID、路径漂移和循环游标", async () => {
  for (const last of [
    item(),
    folder([], [root, { ...parent, name: "变更" }, child]),
    folder([], path, next),
  ]) {
    const h = harness([...rights(), folder([file], path, next), last]);
    await assert.rejects(h.edit(), { code: /^(IDENTITY_CONFLICT|INVALID_CURSOR)$/ });
    assert.equal(h.writes().length, 0);
  }
});

test("改名前后均无关键词完整分页，验证旧名消失、新名出现且其他标签保留", async () => {
  const h = harness([
    ...rights(),
    list(["网关"], next),
    list(["已有"]),
    ok({}),
    ...rights(),
    list(["已有"], next),
    list(["已评审"]),
  ]);
  assert.deepEqual(await h.edit(rename), { ...rename, status: "verified", changed: true });
  contract(h.writes()[0], "wiki/tag_rename", { ...target, old_tag_name: "网关", new_tag_name: "已评审" });
  for (const i of [3, 9]) {
    contract(h.calls[i], "wiki/tag_list", { ...target, limit: 50 });
    contract(h.calls[i + 1], "wiki/tag_list", { ...target, limit: 50, cursor: "next" });
  }
  assert.equal(h.writes().length, 1);
});

test("禁止重名合并，包括末页命中、大小写、兼容字符和 Unicode 等价形式", async () => {
  for (const [name, existing] of [
    ["已评审", "已评审"],
    ["API", "api"],
    ["API", "ＡＰＩ"],
    ["é", "e\u0301"],
    ["AB", "A\u200bB"],
  ]) {
    const h = harness([...rights(), list(["网关"], next), list([existing])]);
    await assert.rejects(h.edit({ ...rename, new_tag_name: name }), { code: "TAG_EXISTS" });
    assert.equal(h.writes().length, 0);
  }
});

test("旧名缺失、名称重复、游标循环、分页超限均不能证明改名安全", async () => {
  for (const [replies, code] of [
    [[list(["网关2"])], "TAG_NOT_FOUND"],
    [[list(["网关"], next), list(["网关"])], "INVALID_RESPONSE"],
    [[list(["网关"], next), list([], { ...next, next_cursor: "third" }), list([], next)], "INVALID_CURSOR"],
    [Array.from({ length: 10 }, (_, i) => list([], { ...next, next_cursor: String(i) })), "PAGE_LIMIT"],
  ]) {
    const h = harness([...rights(), ...replies]);
    await assert.rejects(h.edit(rename), { code });
    assert.equal(h.writes().length, 0);
  }
});

test("同服务跨请求按库互斥，其他配置不共享锁，完成后可再次核对", async () => {
  const h = harness([...rights(), item(), ok({}), ...rights(), item(["网关"]), ...rights(), item(["网关"])]);
  const other = harness([...rights(), item(["网关"])]);
  const first = h.edit();
  await Promise.all([add, remove, rename].map((i) => assert.rejects(h.edit(i), { code: "BUSY" })));
  assert.equal((await other.edit()).changed, false);
  assert.equal((await first).changed, true);
  assert.equal((await h.edit()).changed, false);
  assert.equal(h.writes().length, 1);
});

test("已受理但标签未可见时相同请求仅回读，禁止反向写入和竞争改名", async () => {
  const h = harness([...rights(), item(), ok({}), ...rights(), item(), ...rights(), item(["网关"])]);
  const first = await h.edit();
  assert.equal(first.status, "accepted_unverified");
  assert.equal(first.reason_code, "NOT_VISIBLE");
  await assert.rejects(h.edit(remove), { code: "BUSY" });
  await assert.rejects(h.edit(rename), { code: "BUSY" });
  assert.equal((await h.edit()).status, "verified");
  assert.equal(h.writes().length, 1);
});

test("断流、无效响应、内部错误或异常回执只读核对，不能宣称写入成功", async () => {
  for (const receipt of [
    interrupted(),
    Response.json({ code: 0 }),
    Response.json({ code: 100003 }),
    ok({ item_id: "other" }),
  ]) {
    const h = harness([...rights(), item(), receipt, ...rights(), item(), ...rights(), item(["网关"])]);
    const result = await h.edit();
    assert.equal(result.status, "unknown");
    assert.equal(result.reason_code, "WRITE_OUTCOME_UNKNOWN");
    assert.equal(result.state_verified, false);
    const checked = await h.edit();
    assert.equal(checked.status, "unknown");
    assert.equal(checked.state_verified, true);
    assert.equal(checked.changed, undefined);
    assert.equal(h.writes().length, 1);
  }
});

test("改名请求丢失回执且回读失败，后续仅检查全库状态，不泄露上游错误文本", async () => {
  const h = harness([...rights(), list(["网关"]), interrupted(), denied(), ...rights(), list(["已评审"])]);
  const first = await h.edit(rename);
  assert.equal(first.status, "unknown");
  assert.equal(first.readback_error, "PERMISSION_DENIED");
  assert.doesNotMatch(JSON.stringify(first), /untrusted-upstream/);
  assert.equal((await h.edit(rename)).state_verified, true);
  assert.equal(h.writes().length, 1);
});

test("回读时路径、资料身份、权限或其他标签变化均不能确认为成功", async () => {
  for (const replies of [
    [...rights(), item(["网关"], { title: "新标题" })],
    [...rights(), item(["网关"], { media_type: 3 })],
    [...rights(), folder([{ ...file, tags: ["网关"] }], [root, { ...parent, name: "改名" }, child])],
    [...rights(), item(["网关", "意外"])],
    rights({ member_count: 2 }),
  ]) {
    const h = harness([...rights(), item(), ok({}), ...replies]);
    const result = await h.edit();
    assert.equal(result.status, "partial_success");
    assert.equal(result.changed, undefined);
    assert.equal(h.writes().length, 1);
  }
  for (const after of [["网关", "已评审", "保留"], ["已评审"], ["保留"]]) {
    const h = harness([...rights(), list(["网关", "保留"]), ok({}), ...rights(), list(after)]);
    assert.equal((await h.edit(rename)).reason_code, "TAG_SET_CONFLICT");
    assert.equal(h.writes().length, 1);
  }
});

test("明确拒绝与结果未知分开处理，释放操作锁且不自动重发", async () => {
  const h = harness([denied(), ...rights(), item(), denied(), ...rights(), item(["网关"])]);
  await assert.rejects(h.edit(), { code: "PERMISSION_DENIED" });
  await assert.rejects(h.edit(), { code: "PERMISSION_DENIED", details: { status: "failed" } });
  assert.equal((await h.edit()).changed, false);
  assert.equal(h.writes().length, 1);
});

test("MCP SDK 按权限发现并实际读写标签，文本与结构化结果一致且脱敏", async (t) => {
  const enabled = { ...write, IMA_ENABLE_MANAGEMENT: "true" };
  const names = Object.keys(tags);
  const replies = [
    details(),
    list([write.IMA_OPENAPI_APIKEY]),
    ...rights(),
    item(),
    ok({}),
    ...rights(),
    item([add.tag_name]),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => replies.shift());
  for (const [env, expected] of [
    [write, []],
    [{ ...enabled, IMA_READ_ONLY: undefined, IMA_ALLOWED_BASE_IDS: "" }, ["ima_list_tags"]],
    [enabled, names],
  ]) {
    const server = createServer(config({ ...env, IMA_TOOLS: names.join(",") }));
    const client = new Client({ name: "synthetic-tags", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(a);
      await client.connect(b);
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), expected.toSorted());
      if (!expected.length) continue;
      const writing = env === enabled;
      const name = writing ? "ima_manage_tags" : "ima_list_tags";
      const tool = tools.find((entry) => entry.name === name);
      assert.equal(tool.annotations.readOnlyHint, !writing);
      assert.equal(tool.annotations.destructiveHint, writing);
      const result = await client.callTool({ name, arguments: writing ? add : kb });
      assert.ok(!result.isError);
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      if (writing) assert.equal(result.structuredContent.status, "verified");
      else {
        assert.equal(result.structuredContent.items[0].tag_name, "[已隐藏]");
        assert.ok(!JSON.stringify(result).includes(write.IMA_OPENAPI_APIKEY));
      }
    } finally {
      await client.close();
      await server.close();
    }
  }
  assert.equal(fetch.mock.callCount(), 11);
  assert.equal(replies.length, 0);
});
