import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../dist/config.js";
import { Api } from "../dist/http.js";
import { organize } from "../dist/organize.js";
import { contract, end, interrupted, ok, write } from "./fixture.mjs";

const base = { id: "kb", name: "合成个人库" };
const root = { folder_id: base.id, name: base.name, parent_folder_id: "" };
const parent = { folder_id: "p", name: "一级", parent_folder_id: base.id };
const dest = { folder_id: "d", name: "二级", parent_folder_id: parent.folder_id };
const paths = { kb: [root], p: [root, parent], d: [root, parent, dest] };
const file = { knowledge_base_id: base.id, media_id: "90071992547409930001", title: "旧名.pdf" };
const rename = { ...file, name: "新名 🚀.pdf" };
const folder = { ...file, media_id: "child", folder_id: parent.folder_id, title: "旧目录", name: "新目录" };
const move = { ...file, dst_folder_id: dest.folder_id };
const permissions = { ...write, IMA_ENABLE_MANAGEMENT: "true" };
const success = (item = { ret_code: 0 }) => ({ move_results: { [file.media_id]: item } });
const problem = (code) => Response.json({ code, message: "不可信消息" });

// Each run has a fresh Api but retains the same service configuration and write history.
function harness(input, options = {}) {
  const cfg = config({ ...permissions, ...options.env });
  const calls = [];
  const writes = [];
  const isFolder = input.media_id === folder.media_id;
  const moving = "dst_folder_id" in input;
  const type = isFolder ? 99 : 1;
  const transport = {
    backoffMs: 0,
    fetch: async (url, init) => {
      const { method, redirect, credentials, headers } = init;
      const body = JSON.parse(init.body);
      const endpoint = url.split("/").at(-1);
      const request = { url, body, endpoint, method, redirect, credentials, headers };
      calls.push(request);
      const after = writes.length > 0;
      const visible = options.visible?.(after) ?? after;
      const location = visible && moving ? input.dst_folder_id : (input.folder_id ?? base.id);
      const title = options.title?.(writes.length) ?? (visible && !moving ? input.name : input.title);
      const item = { media_id: input.media_id, title, parent_folder_id: location, media_type: type };
      switch (endpoint) {
        case "get_knowledge_base":
          return ok({ infos: { kb: base } });
        case "search_knowledge_base":
          return ok({
            ...end,
            info_list: [
              {
                kb_id: base.id,
                kb_name: base.name,
                base_type: "个人知识库",
                role_type: "创建者",
                member_count: "1",
                ...options.rights?.(after),
              },
            ],
          });
        case "get_addable_knowledge_base_list":
          return ok({ ...end, addable_knowledge_base_list: options.denied ? [] : [base] });
        case "get_knowledge_list": {
          const dir = body.folder_id ?? base.id;
          const path =
            dir === folder.media_id
              ? [...paths.p, { folder_id: folder.media_id, name: title, parent_folder_id: parent.folder_id }]
              : paths[dir];
          const entries = dir === location ? [item] : [];
          const data = { ...end, current_path: path, knowledge_list: entries };
          return ok({ ...data, ...options.list?.({ after, dir, body, path, item, entries }) });
        }
        case "get_media_info":
          return ok({ ...item, knowledge_base_id: base.id, ...options.info?.(after) });
        case "rename_knowledge":
        case "move_knowledge":
          writes.push(request);
          return options.reply?.() ?? ok(moving ? success() : {});
        default:
          return problem(220030);
      }
    },
  };
  const run = async (args = input, tool = moving ? "ima_move_knowledge" : "ima_rename_knowledge") =>
    organize[tool].run(new Api(cfg, new AbortController().signal, transport), args);
  return { run, calls, writes };
}

test("整理接口均为实验性写入，所有顶层参数有说明", () => {
  assert.deepEqual(Object.keys(organize).sort(), ["ima_move_knowledge", "ima_rename_knowledge"]);
  for (const tool of Object.values(organize)) {
    assert.equal(tool.write, true);
    assert.match(tool.description, /实验性/);
    for (const field of Object.values(tool.schema.shape)) assert.ok(field.description?.length);
  }
});

test("只读、管理开关、白名单和凭证校验均先于联网", async () => {
  for (const input of [rename, move]) {
    for (const [env, code] of [
      [{ IMA_READ_ONLY: undefined }, "READ_ONLY"],
      [{ IMA_ENABLE_MANAGEMENT: undefined }, "MANAGEMENT_DISABLED"],
      [{ IMA_ALLOWED_BASE_IDS: "other" }, "BASE_NOT_ALLOWED"],
      [{ IMA_OPENAPI_APIKEY: undefined }, "NOT_CONFIGURED"],
    ]) {
      const h = harness(input, { env });
      await assert.rejects(h.run(), { code });
      assert.equal(h.calls.length, 0);
    }
  }
});

test("不允许跨库、指定根为目标、原地移动、越权字段、相同 ID 或非法 Unicode", async () => {
  for (const input of [rename, move]) {
    const h = harness(input);
    for (const extra of [
      { kb_name: base.name },
      { manage: true },
      { dst_knowledge_base_id: "other" },
      { folder_id: base.id },
      { folder_id: input.media_id },
      { media_id: base.id },
      { title: undefined },
      { title: " " },
      { title: "文件…" },
      { title: "疑似截断..." },
      { title: "\ud800" },
      { media_id: "\ud800" },
      { media_id: 1 },
      { knowledge_base_id: "" },
      { title: "a\nb" },
    ])
      await assert.rejects(h.run({ ...input, ...extra }), { code: "INVALID_INPUT" });
    const bad =
      input === rename
        ? [undefined, "", ".", "..", " a", "a/b", "a\\b", "\ud800", "甲".repeat(257), input.title].map(
            (name) => ({ name }),
          )
        : [
            { folder_id: dest.folder_id },
            { dst_folder_id: undefined },
            { dst_folder_id: base.id },
            { dst_folder_id: file.media_id },
            { dst_folder_name: dest.name },
          ];
    for (const extra of bad) await assert.rejects(h.run({ ...input, ...extra }), { code: "INVALID_INPUT" });
    assert.equal(h.calls.length, 0);
  }
});

test("共享库、非本人创建、多人库、缺少单人证据和不可添加的库均不读目录", async () => {
  for (const input of [rename, move]) {
    for (const options of [
      { denied: true },
      ...[
        { role_type: "成员" },
        { base_type: "共享知识库" },
        { member_count: 2 },
        { member_count: undefined },
        { is_public: true },
      ].map((value) => ({ rights: () => value })),
    ]) {
      const h = harness(input, options);
      await assert.rejects(h.run(), { code: "BASE_NOT_ALLOWED" });
      assert.equal(h.writes.length, 0);
      assert.ok(!h.calls.some((r) => r.endpoint === "get_knowledge_list"));
    }
  }
});

test("根目录文件改名只发送实测字段，空回执后回读同一稳定 ID 和文件类型", async () => {
  const h = harness(rename);
  assert.deepEqual(await h.run(), {
    status: "verified",
    knowledge_base_id: base.id,
    media_id: file.media_id,
    media_type: 1,
    title: rename.name,
  });
  assert.equal(h.writes.length, 1);
  contract(h.writes[0], "wiki/rename_knowledge", {
    knowledge_base_id: base.id,
    kb_name: base.name,
    media_id: file.media_id,
    name: rename.name,
  });
  assert.equal(h.calls.filter((r) => r.endpoint === "get_knowledge_base").length, 2);
  assert.equal(h.calls.filter((r) => r.endpoint === "get_media_info").length, 2);
  for (const r of h.calls.filter((c) => c.endpoint === "get_knowledge_list")) {
    assert.deepEqual(r.body, { knowledge_base_id: base.id, cursor: "", limit: 50 });
  }
});

test("目录改名前后回读类型 99 或 FolderInfo、同一 ID 和自身路径，禁止读取笔记", async () => {
  for (const aliases of [false, true]) {
    const h = harness(folder, {
      list: ({ dir, item }) =>
        aliases && dir === parent.folder_id
          ? {
              knowledge_list: [
                { folder_id: item.media_id, name: item.title, parent_folder_id: parent.folder_id },
              ],
            }
          : {},
    });
    assert.deepEqual(await h.run(), {
      status: "verified",
      knowledge_base_id: base.id,
      folder_id: parent.folder_id,
      media_id: folder.media_id,
      media_type: 99,
      title: folder.name,
    });
    contract(h.writes[0], "wiki/rename_knowledge", {
      knowledge_base_id: base.id,
      kb_name: base.name,
      media_id: folder.media_id,
      name: folder.name,
    });
    assert.equal(h.calls.filter((r) => r.body.folder_id === folder.media_id).length, 2);
    assert.ok(!h.calls.some((r) => ["get_doc_content", "get_media_info"].includes(r.endpoint)));
  }
});

test("目录自身路径不一致时写前拒绝，写后不报告成功", async () => {
  for (const stage of [false, true]) {
    const h = harness(folder, {
      list: ({ dir, after, path }) =>
        dir === folder.media_id && after === stage
          ? { current_path: [...paths.p, { ...path.at(-1), name: "另一个名称" }] }
          : {},
    });
    if (stage) assert.equal((await h.run()).status, "partial_success");
    else await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
    assert.equal(h.writes.length, Number(stage));
  }
});

test("移动到多级子目录，按同库双名称与 infos 契约提交，读回两侧位置", async () => {
  const h = harness(move);
  assert.deepEqual(await h.run(), {
    ...file,
    status: "verified",
    media_type: 1,
    folder_id: dest.folder_id,
  });
  contract(h.writes[0], "wiki/move_knowledge", {
    src_knowledge_base_id: base.id,
    dst_knowledge_base_id: base.id,
    infos: [{ media_id: file.media_id }],
    dst_folder_id: dest.folder_id,
    src_knowledge_base_name: base.name,
    dst_knowledge_base_name: base.name,
    dst_folder_name: dest.name,
  });
  assert.deepEqual(
    h.calls.filter((r) => r.endpoint === "get_knowledge_list").map((r) => r.body.folder_id),
    [undefined, dest.folder_id, undefined, dest.folder_id],
  );
});

test("目录不提供类型时从详情补证，前后均完整扫描多页", async () => {
  const h = harness(
    { ...move, folder_id: parent.folder_id },
    {
      list: ({ body, entries }) =>
        !body.cursor
          ? { is_end: false, next_cursor: "cursor-two", knowledge_list: [] }
          : { knowledge_list: entries.map((e) => ({ ...e, media_type: undefined })) },
    },
  );
  assert.equal((await h.run()).status, "verified");
  assert.equal(h.calls.filter((r) => r.body.cursor === "cursor-two").length, 4);
});

test("禁止移动目录，文件白名单拒绝笔记、网页、会话、未知类型及详情冲突", async () => {
  const directoryMove = harness({ ...move, media_id: folder.media_id, title: folder.title });
  await assert.rejects(directoryMove.run(), { code: "UNSUPPORTED_MEDIA" });
  assert.equal(directoryMove.writes.length, 0);
  for (const input of [move, rename]) {
    for (const media_type of [0, 2, 6, 11, 12, 10005]) {
      const h = harness(input, {
        list: ({ entries }) => ({ knowledge_list: entries.map((item) => ({ ...item, media_type })) }),
      });
      await assert.rejects(h.run(), { code: "UNSUPPORTED_MEDIA" });
      assert.equal(h.writes.length, 0);
    }
    for (const value of [
      { media_type: 11, notebook_ext_info: { notebook_id: "note" } },
      { media_type: 0 },
      { media_type: undefined },
      { media_type: 7 },
      { title: "其他名称" },
      { media_id: "other" },
      { knowledge_base_id: "other" },
      { parent_folder_id: "other" },
    ]) {
      const h = harness(input, { info: () => value });
      await assert.rejects(h.run(), { code: /^(UNSUPPORTED_MEDIA|IDENTITY_CONFLICT|INVALID_RESPONSE)$/ });
      assert.equal(h.writes.length, 0);
    }
  }
});

test("源条目缺失、错标题、父 ID 缺失或冲突、目标已有同一 ID 均阻止写入", async () => {
  for (const value of [
    null,
    { title: "错名" },
    { parent_folder_id: undefined },
    { parent_folder_id: "other" },
  ]) {
    const h = harness(move, {
      list: ({ dir, item }) =>
        dir === base.id ? { knowledge_list: value ? [{ ...item, ...value }] : [] } : {},
    });
    await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
    assert.equal(h.writes.length, 0);
  }
  const h = harness(move, {
    list: ({ dir, item }) =>
      dir === dest.folder_id ? { knowledge_list: [{ ...item, parent_folder_id: dir }] } : {},
  });
  await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
  assert.equal(h.writes.length, 0);
});

test("移动时两侧共享祖先必须一致，不能使用同 ID 但不同名称的目录", async () => {
  const h = harness(
    { ...move, folder_id: parent.folder_id },
    {
      list: ({ dir }) =>
        dir === dest.folder_id ? { current_path: [root, { ...parent, name: "异名" }, dest] } : {},
    },
  );
  await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
  assert.equal(h.writes.length, 0);
});

test("缺少完整路径、根错误、父链断裂、循环和跨页路径漂移均拒绝写入", async () => {
  for (const current_path of [
    undefined,
    [],
    [root],
    [parent, dest],
    [{ ...root, name: "他库" }, parent, dest],
    [root, { ...parent, parent_folder_id: undefined }, dest],
    [root, parent, parent, dest],
    [root, { ...parent, folder_id: file.media_id }, { ...dest, parent_folder_id: file.media_id }],
  ]) {
    const h = harness(move, { list: ({ dir }) => (dir === dest.folder_id ? { current_path } : {}) });
    await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
    assert.equal(h.writes.length, 0);
  }
  const h = harness(move, {
    list: ({ body, dir }) =>
      dir !== dest.folder_id
        ? {}
        : body.cursor
          ? { current_path: [root, { ...parent, name: "变更" }, dest] }
          : { is_end: false, next_cursor: "p" },
  });
  await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
  assert.equal(h.writes.length, 0);
});

test("命中后继续翻页排除同名目录、同名文件和重复 ID，游标循环不能当作无冲突", async () => {
  for (const [input, dir, title] of [
    [rename, base.id, rename.name],
    [rename, base.id, file.title],
    [move, dest.folder_id, file.title],
  ]) {
    for (const media_type of [1, 99]) {
      const h = harness(input, {
        list: ({ body, dir: here }) =>
          here !== dir
            ? {}
            : !body.cursor
              ? { is_end: false, next_cursor: "p" }
              : {
                  knowledge_list: [
                    { media_id: "clash", media_type, title: title.toUpperCase(), parent_folder_id: dir },
                  ],
                },
      });
      await assert.rejects(h.run(), { code: "DUPLICATE_NAME" });
      assert.equal(h.writes.length, 0);
    }
  }
  for (const list of [
    ({ body }) => (body.cursor ? {} : { is_end: false, next_cursor: "p" }),
    ({ body }) => ({ is_end: false, next_cursor: "p", ...(body.cursor ? { knowledge_list: [] } : {}) }),
  ]) {
    const h = harness(rename, { list });
    await assert.rejects(h.run(), { code: /^(IDENTITY_CONFLICT|INVALID_CURSOR)$/ });
    assert.equal(h.writes.length, 0);
  }
});

test("移动必须获得同一条目的数值零码，缺失或异常回执即便状态已变也不冒认成功", async () => {
  for (const value of [
    {},
    { move_results: null },
    { move_results: [] },
    { move_results: { other: { ret_code: 0 } } },
    success({}),
    success({ ret_code: "0" }),
    success({ ret_code: null }),
  ]) {
    const h = harness(move, { reply: () => ok(value) });
    for (let i = 0; i < 2; i++) {
      const result = await h.run();
      assert.equal(result.status, "unknown");
      assert.equal(result.readback_verified, true);
    }
    assert.equal(h.writes.length, 1);
  }
});

test("条目非零业务码和明确拒绝返回失败，不泄露上游消息", async () => {
  for (const [input, reply, code] of [
    [move, () => ok(success({ ret_code: 12001, message: "不可信消息" })), "BUSINESS_ERROR"],
    [rename, () => problem(220030), "PERMISSION_DENIED"],
  ]) {
    const h = harness(input, { reply });
    await assert.rejects(h.run(), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.details.status, "failed");
      assert.doesNotMatch(error.message + JSON.stringify(error.details), /不可信消息/);
      return true;
    });
    assert.equal(h.writes.length, 1);
  }
});

test("冲突的回执和写后权限丢失均不能被正常目录回读掩盖", async () => {
  for (const [input, data] of [
    [rename, { media_id: "other" }],
    [rename, { name: "其他名称" }],
    [rename, { knowledge_base_id: "other" }],
    [move, success({ ret_code: 0, dst_folder_id: "other" })],
    [move, { ...success(), dst_knowledge_base_id: "other" }],
  ]) {
    const h = harness(input, { reply: () => ok(data) });
    assert.equal((await h.run()).status, "partial_success");
    assert.equal((await h.run()).reason_code, "IDENTITY_CONFLICT");
    assert.equal(h.writes.length, 1);
  }
  const h = harness(move, { rights: (after) => (after ? { member_count: 2 } : {}) });
  assert.equal((await h.run()).status, "partial_success");
  assert.equal(h.writes.length, 1);
});

test("源仍存在、目标 ID 被替换、路径漂移和类型变化均不得视为移动成功", async () => {
  for (const change of [
    ({ dir, item }) => (dir === base.id ? { knowledge_list: [{ ...item, parent_folder_id: dir }] } : {}),
    ({ dir, item }) => (dir === dest.folder_id ? { knowledge_list: [{ ...item, media_id: "new" }] } : {}),
    ({ dir }) => (dir === dest.folder_id ? { current_path: [root, { ...parent, name: "更名" }, dest] } : {}),
    ({ dir, item }) => (dir === dest.folder_id ? { knowledge_list: [{ ...item, media_type: 7 }] } : {}),
  ]) {
    const h = harness(move, { list: (v) => (v.after ? change(v) : {}) });
    assert.equal((await h.run()).status, "partial_success");
    assert.equal((await h.run()).readback_verified, false);
    assert.equal(h.writes.length, 1);
  }
});

test("成功码但状态未变化时后续相同请求仅核对，可恢复延迟可见的结果", async () => {
  for (const input of [move, rename]) {
    let visible = false;
    const h = harness(input, {
      list: ({ dir, item, after }) =>
        after && !visible
          ? {
              knowledge_list:
                dir === base.id ? [{ ...item, title: file.title, parent_folder_id: base.id }] : [],
            }
          : {},
    });
    assert.equal((await h.run()).status, "accepted_unverified");
    assert.equal((await h.run()).status, "accepted_unverified");
    visible = true;
    assert.equal((await h.run()).status, "verified");
    assert.equal(h.writes.length, 1);
  }
});

test("回执断流后只读核对，禁止换名、切换操作或抢占待核对的目标名称", async () => {
  const h = harness(rename, { reply: interrupted });
  for (let i = 0; i < 2; i++) {
    const result = await h.run();
    assert.equal(result.status, "unknown");
    assert.equal(result.reason_code, "WRITE_OUTCOME_UNKNOWN");
    assert.equal(result.readback_verified, true);
  }
  await assert.rejects(h.run({ ...rename, name: "另一次" }), { code: "BUSY" });
  await assert.rejects(h.run({ ...rename, media_id: "other" }), { code: "BUSY" });
  await assert.rejects(h.run(move, "ima_move_knowledge"), { code: "BUSY" });
  assert.equal(h.writes.length, 1);
});

test("改名和移动互斥，不同服务独立，前置失败会释放锁", async () => {
  let missing = true;
  const h = harness(rename, { list: () => (missing ? { knowledge_list: [] } : {}) });
  await assert.rejects(h.run(), { code: "IDENTITY_CONFLICT" });
  missing = false;
  const first = h.run();
  await assert.rejects(h.run(move, "ima_move_knowledge"), { code: "BUSY" });
  assert.equal((await harness(rename).run()).status, "verified");
  assert.equal((await first).status, "verified");
  assert.equal(h.writes.length, 1);
});

test("仅核对参数不能发起写入，服务重启、参数不匹配或类型错误时拒绝", async () => {
  for (const input of [rename, move, folder]) {
    const h = harness(input);
    await assert.rejects(h.run({ ...input, reconcile_only: true }), { code: "NO_PENDING" });
    await assert.rejects(h.run({ ...input, reconcile_only: "true" }), { code: "INVALID_INPUT" });
    assert.equal(h.calls.length, 0);
    assert.equal(h.writes.length, 0);
  }
});

test("回执丢失后延迟可见，原参数仅核对，确认状态后允许从新位置或新标题继续改名", async () => {
  for (const input of [rename, move, folder]) {
    let visible = false;
    const next = {
      ...file,
      media_id: input.media_id,
      title: input.name ?? input.title,
      folder_id: input.dst_folder_id ?? input.folder_id,
      name: input === folder ? "最终目录" : "最终文件.pdf",
    };
    const h = harness(input, {
      visible: (after) => after && visible,
      title: (count) => (count === 2 ? next.name : undefined),
      reply: () => (h.writes.length === 1 ? interrupted() : ok({})),
    });
    const check = { ...input, reconcile_only: true };
    for (const args of [input, input, check]) {
      const result = await h.run(args);
      assert.equal(result.status, "unknown");
      assert.equal(result.reason_code, "WRITE_OUTCOME_UNKNOWN");
      assert.equal(result.state_verified, false);
    }
    await assert.rejects(h.run(next, "ima_rename_knowledge"), { code: "BUSY" });
    await assert.rejects(h.run({ ...input, media_id: "other" }), { code: "BUSY" });
    visible = true;
    for (const args of [check, input]) {
      const result = await h.run(args);
      assert.equal(result.status, "unknown");
      assert.equal(result.state_verified, true);
      assert.equal(result.readback_verified, true);
      assert.equal(result.changed, undefined);
    }
    assert.equal(h.writes.length, 1);
    assert.equal((await h.run(next, "ima_rename_knowledge")).status, "verified");
    assert.equal(h.writes.length, 2);
    assert.equal(h.writes[1].body.name, next.name);
    assert.ok(h.writes.every((w) => !Object.hasOwn(w.body, "reconcile_only")));
  }
});

test("未决移动的错误父链、共享属性和跨库回读不释放保护，核实原路径后仅解除互斥", async () => {
  for (const bad of [
    { rights: () => ({ member_count: 2 }) },
    {
      list: ({ dir }) =>
        dir === dest.folder_id ? { current_path: [root, { ...parent, name: "已变更" }, dest] } : {},
    },
    {
      list: ({ entries }) => ({ knowledge_list: entries.map((e) => ({ ...e, knowledge_base_id: "other" })) }),
    },
    { info: () => ({ kb_id: "other" }) },
    { info: () => ({ parent_folder_id: parent.folder_id }) },
    { info: () => ({ title: [move.title] }) },
  ]) {
    let invalid = false;
    const h = harness(move, {
      rights: (after) => (after && invalid ? bad.rights?.() : {}),
      list: (v) => (v.after && invalid ? bad.list?.(v) : {}),
      info: (after) => (after && invalid ? bad.info?.() : {}),
      reply: () => {
        invalid = true;
        return ok({});
      },
    });
    const check = { ...move, reconcile_only: true };
    for (const args of [move, check]) {
      const result = await h.run(args);
      assert.equal(result.status, "unknown");
      assert.equal(result.reason_code, "INVALID_RESPONSE");
      assert.equal(result.state_verified, false);
      assert.match(result.readback_error, /^(IDENTITY_CONFLICT|BASE_NOT_ALLOWED)$/);
      await assert.rejects(h.run(rename, "ima_rename_knowledge"), { code: "BUSY" });
    }
    invalid = false;
    const result = await h.run(check);
    assert.equal(result.status, "unknown");
    assert.equal(result.state_verified, true);
    assert.equal(h.writes.length, 1);
  }
});

test("恢复后的旧请求即使遇到过期的源目录快照也不会再次提交", async () => {
  for (const input of [move, rename]) {
    let visible = true;
    const h = harness(input, { visible: (after) => after && visible, reply: interrupted });
    assert.equal((await h.run()).state_verified, true);
    visible = false;
    for (const args of [input, { ...input, reconcile_only: true }]) {
      const result = await h.run(args);
      assert.equal(result.state_verified, false);
      assert.equal(result.status, "unknown");
    }
    assert.equal(h.writes.length, 1);
  }
});

test("目标名已释放时允许另一个对象使用，核对先前记录不会误删新对象的未决保护", async () => {
  const second = { ...rename, media_id: "second", title: "另一份.pdf" };
  let current = rename;
  const h = harness(rename, {
    list: ({ item, after }) => ({
      knowledge_list: [
        {
          ...item,
          media_id: current.media_id,
          title: after && current === rename ? rename.name : current.title,
        },
      ],
    }),
    info: (after) => ({
      media_id: current.media_id,
      title: after && current === rename ? rename.name : current.title,
    }),
    reply: interrupted,
  });
  assert.equal((await h.run()).state_verified, true);
  current = second;
  assert.equal((await h.run(second)).state_verified, false);
  current = rename;
  assert.equal((await h.run({ ...rename, reconcile_only: true })).state_verified, true);
  const count = h.calls.length;
  await assert.rejects(h.run({ ...rename, media_id: "third" }), { code: "BUSY" });
  assert.equal(h.calls.length, count);
  assert.equal(h.writes.length, 2);
});

test("详情、目录及路径的跨库证据必须在整理前阻止写入", async () => {
  for (const input of [rename, move]) {
    for (const options of [
      { list: ({ entries }) => ({ knowledge_list: entries.map((e) => ({ ...e, kb_id: "other" })) }) },
      { list: ({ path }) => ({ current_path: path.map((e) => ({ ...e, knowledge_base_id: "other" })) }) },
      { info: () => ({ kb_id: "other" }) },
      { info: () => ({ knowledge_base_id: null }) },
      { info: () => ({ title: {} }) },
    ]) {
      const h = harness(input, options);
      await assert.rejects(h.run(), { code: /^(IDENTITY_CONFLICT|INVALID_RESPONSE)$/ });
      assert.equal(h.writes.length, 0);
    }
  }
});
