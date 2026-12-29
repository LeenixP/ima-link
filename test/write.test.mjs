import assert from "node:assert/strict";
import test from "node:test";
import { auth, contract, end, interrupted, note, ok, setup, write } from "./fixture.mjs";

const note_id = note;
const media_id = "m1";
const title = "客户拜访纪要";
const content = "# " + title + "\n待确认";
const target = { knowledge_base_id: "kb", folder_id: "d" };
const link = { ...target, note_id, title };
const base = { id: "kb", name: "项目库" };
const root = { folder_id: "kb", name: base.name };
const dir = { folder_id: "d", name: "客户", parent_folder_id: "kb" };
const path = [root, dir];
const entry = { media_id, title, parent_folder_id: "d" };
const list = (items = [], current_path = path) => ok({ ...end, knowledge_list: items, current_path });
const allow = () => ok({ ...end, addable_knowledge_base_list: [base] });
const details = () => ok({ infos: { kb: base } });
const info = () => ok({ media_type: 11, notebook_ext_info: { notebook_id: note_id } });
const pre = () => [allow(), details(), list()];
const submit = () => [...pre(), ok({ media_id })];
const queue = (replies) => setup(() => replies.shift(), write);
const stalled = (_, signal) =>
  new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error("late")), 1000);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
test("B · 新建、追加、挂库分别只写一次，独立搜索并读取关联内容", async () => {
  let stored = "",
    linked = false,
    scans = 0;
  const { run, calls } = setup(({ endpoint, body }) => {
    switch (endpoint) {
      case "import_doc":
        stored = body.content.slice(2);
        return ok({ note_id });
      case "get_doc_content":
        return ok({ content: stored });
      case "list_note":
        return ok(
          body.cursor
            ? { ...end, note_book_list: [{ note_id, title, note_ext_info: { folder_id: "book" } }] }
            : { is_end: false, next_cursor: "p2", note_book_list: [] },
        );
      case "append_doc":
        stored += "\n" + body.content;
        return ok({ note_id });
      case "get_addable_knowledge_base_list":
        return body.cursor
          ? allow()
          : ok({ is_end: false, next_cursor: "p2", addable_knowledge_base_list: [] });
      case "get_knowledge_base":
        return details();
      case "get_knowledge_list":
        scans++;
        return !linked
          ? list()
          : body.cursor
            ? list([entry])
            : ok({ is_end: false, next_cursor: "next", knowledge_list: [], current_path: path });
      case "add_knowledge":
        linked = true;
        return ok({ media_id });
      case "get_media_info":
        return info();
      case "search_note":
        return ok({ ...end, search_note_infos: [{ note_book_info: { note_id, title } }] });
      case "search_knowledge":
        return ok({ ...end, info_list: linked ? [entry] : [] });
      default:
        throw Error("unexpected");
    }
  }, write);
  const created = await run("create_note", { folder_id: "book", content });
  assert.equal(created.status, "verified");
  assert.equal(created.note_id, note_id);
  assert.equal(linked, false);
  const append = { note_id: created.note_id, content: "双千兆需求" };
  const appended = await run("append_note", append);
  assert.equal(appended.status, "verified");
  assert.equal(linked, false);
  const result = await run("add_note_to_knowledge", { ...link, note_id: appended.note_id });
  assert.deepEqual(result, { ...target, note_id, media_id, status: "verified", path: ["kb", "d"] });
  assert.equal(scans, 3);
  const found = await run("search_notes", { query: title });
  assert.equal(found.search_note_infos[0].note_id, note_id);
  const kb = await run("search_knowledge", { knowledge_base_id: "kb", query: title });
  const read = await run("read_knowledge_note", { media_id: kb.info_list[0].media_id });
  assert.equal(read.content, title + "\n待确认\n双千兆需求");
  const writes = calls.filter((r) => ["import_doc", "append_doc", "add_knowledge"].includes(r.endpoint));
  assert.equal(writes.length, 3);
  contract(writes[0], "note/import_doc", { content_format: 1, content, folder_id: "book" });
  contract(writes[1], "note/append_doc", { content_format: 1, ...append });
  contract(writes[2], "wiki/add_knowledge", {
    media_type: 11,
    note_info: { content_id: note_id },
    title,
    ...target,
  });
});
test("服务层默认拒写，参数无法开启写入或绕过白名单", async () => {
  for (const value of [undefined, "False", "FALSE", "false ", "0", ""]) {
    const { calls, error } = setup(() => ok({}), { ...auth, IMA_READ_ONLY: value });
    await error("READ_ONLY", "create_note", { content });
    await error("READ_ONLY", "append_note", { content, note_id });
    await error("READ_ONLY", "add_note_to_knowledge", link);
    assert.equal(calls.length, 0);
  }
  const { calls, error } = setup(() => ok({}), { ...write, IMA_ALLOWED_BASE_IDS: " " });
  await error("BASE_NOT_ALLOWED", "add_note_to_knowledge", link);
  await error("INVALID_INPUT", "add_note_to_knowledge", { ...link, IMA_ALLOWED_BASE_IDS: "kb" });
  await error("INVALID_INPUT", "append_note", { content });
  await error("INVALID_INPUT", "create_note", { content: "  " });
  assert.equal(calls.length, 0);
});
test("可见库不足以授权，未知库、目录或冲突路径拒绝提交", async () => {
  for (const replies of [
    [ok({ ...end, addable_knowledge_base_list: [] })],
    [allow(), ok({ infos: {} })],
    [allow(), details(), list([], [])],
    [allow(), details(), list([], [{ ...root, folder_id: "other" }, dir])],
    [allow(), details(), list([], [root, { ...dir, parent_folder_id: "other" }])],
  ]) {
    const { calls, error } = queue(replies);
    await error("BASE_NOT_ALLOWED", "add_note_to_knowledge", link);
    assert.equal(
      calls.some((r) => r.endpoint === "add_knowledge"),
      false,
    );
  }
});
test("写后 ID、正文与路径不符不报告 verified，追加必须有新增正文", async () => {
  const before = () => ok({ content });
  const ack = () => ok({ note_id });
  const { run } = queue([
    before(),
    ack(),
    before(),
    before(),
    ack(),
    ok({ content: content + "\n" + content }),
    before(),
    ok({ note_id: "other" }),
  ]);
  for (const status of ["accepted_unverified", "verified", "partial_success"])
    assert.equal((await run("append_note", { note_id, content })).status, status);
  const create = queue([
    ack(),
    before(),
    ok({ ...end, note_book_list: [{ note_id, title, note_ext_info: { folder_id: "wrong" } }] }),
  ]);
  assert.equal((await create.run("create_note", { folder_id: "book", content })).status, "partial_success");
  for (const [replies, status] of [
    [[ok({ media_type: 11, notebook_ext_info: { notebook_id: "different" } })], "partial_success"],
    [[info(), list([{ ...entry, parent_folder_id: "wrong" }])], "partial_success"],
    [[info(), list([entry], [root])], "partial_success"],
    [[info(), list()], "accepted_unverified"],
    [[Response.json({ code: 110030 })], "accepted_unverified"],
  ]) {
    const r = await queue([...submit(), ...replies]).run("add_note_to_knowledge", link);
    assert.equal(r.status, status);
    assert.equal(r.note_id, note_id);
    assert.equal(r.media_id, media_id);
    assert(r.recovery);
  }
});
test("根目录挂库省略 folder_id，以库 ID 验证父目录", async () => {
  const { run, calls } = queue([
    allow(),
    details(),
    list([], []),
    ok({ media_id }),
    info(),
    list([{ ...entry, parent_folder_id: "kb" }], []),
  ]);
  const result = await run("add_note_to_knowledge", { note_id, title, knowledge_base_id: "kb" });
  assert.equal(result.status, "verified");
  assert(!Object.hasOwn(calls[3].body, "folder_id"));
});
test("分页环路、扫描上限和明确拒绝均不补写，可按原笔记 ID 恢复", async () => {
  for (const cycle of [false, true]) {
    const { error, calls } = setup(
      (_, __, i) =>
        ok({ is_end: false, next_cursor: String(cycle ? i % 2 : i), addable_knowledge_base_list: [] }),
      write,
    );
    await error(cycle ? "INVALID_CURSOR" : "PAGE_LIMIT", "add_note_to_knowledge", link);
    assert.equal(calls.length, cycle ? 3 : 10);
  }
  const { error, calls, run } = queue([
    ...pre(),
    Response.json({ code: 110030 }),
    ...submit(),
    info(),
    list([entry]),
  ]);
  const failure = await error("PERMISSION_DENIED", "add_note_to_knowledge", link);
  assert.equal(failure.status, "failed");
  assert.equal(failure.note_id, note_id);
  assert.equal(calls.length, 4);
  assert.equal(
    (await run("add_note_to_knowledge", { ...link, note_id: failure.note_id })).status,
    "verified",
  );
  assert.equal(
    calls.some((req) => req.endpoint === "import_doc"),
    false,
  );
});
test("根目录回执或媒体位置与目录不符时不得确认成功", async () => {
  for (const [receipt, metadata] of [
    [{ folder_id: "other" }, {}],
    [{ parent_folder_id: "other" }, {}],
    [{}, { knowledge_base_id: "other" }],
    [{}, { parent_folder_id: "other" }],
  ]) {
    const { run } = queue([
      allow(),
      details(),
      list([], []),
      ok({ media_id, ...receipt }),
      ok({ media_type: 11, notebook_ext_info: { notebook_id: note_id }, ...metadata }),
      list([{ ...entry, parent_folder_id: "kb" }], []),
    ]);
    const r = await run("add_note_to_knowledge", { note_id, title, knowledge_base_id: "kb" });
    assert.equal(r.status, "partial_success");
    assert.equal(r.note_id, note_id);
    assert.equal(r.media_id, media_id);
  }
});
test("授权响应含异常的第二个业务码时停止挂库", async () => {
  for (const retcode of [null, false, "0", {}]) {
    const { calls, error } = queue([
      Response.json({ code: 0, retcode, data: { ...end, addable_knowledge_base_list: [base] } }),
    ]);
    await error("INVALID_RESPONSE", "add_note_to_knowledge", link);
    assert.equal(calls.length, 1);
  }
});
test("代码块中的井号不能当作标题移除，保留形似参数的稳定 ID", async () => {
  const opaque = "ref-token=abc";
  const code = "```sh\n# 保留\n```";
  const after = () => ok({ content: code.replace("# ", "") });
  const ack = () => ok({ note_id: opaque });
  const { run } = queue([ack(), after(), ok({ content: "" }), ack(), after()]);
  const result = await run("create_note", { content: code });
  assert.equal(result.note_id, opaque);
  assert.equal(result.status, "accepted_unverified");
  assert.equal((await run("append_note", { note_id: opaque, content: code })).status, "accepted_unverified");
});
test("三种写入收到 HTTP 200 后断流均不重发，保留已知 ID 和核对提示", async () => {
  for (const [tool, input, prior, endpoint] of [
    ["create_note", { content, folder_id: "book" }, [], "import_doc"],
    ["append_note", { note_id, content }, [ok({ content: "原文" })], "append_doc"],
    ["add_note_to_knowledge", link, pre(), "add_knowledge"],
  ]) {
    const count = prior.length;
    const { calls, error } = setup(() => prior.shift() ?? interrupted(), write);
    const failure = await error("WRITE_OUTCOME_UNKNOWN", tool, input);
    assert.equal(failure.status, "unknown");
    assert.equal(failure.cause, "NETWORK");
    assert(failure.recovery);
    for (const key of ["note_id", "folder_id", "knowledge_base_id"]) assert.equal(failure[key], input[key]);
    assert.equal(calls.length, count + 1);
    assert.equal(calls.filter((r) => r.endpoint === endpoint).length, 1);
  }
});

test("网络故障、5xx、超时和异常回执不重发，结果未知保留已知 ID", async () => {
  for (const [tool, input, prior, endpoint] of [
    ["create_note", { content }, () => [], "import_doc"],
    ["append_note", { note_id, content }, () => [ok({ content: "原文" })], "append_doc"],
    ["add_note_to_knowledge", link, pre, "add_knowledge"],
  ])
    for (const fail of [
      () => {
        throw Error("network");
      },
      () => new Response("", { status: 503 }),
      () => Response.json({ code: 110021 }, { status: 503 }),
      () => Response.json({ code: 200001 }, { status: 408 }),
      stalled,
      () => new Response("{"),
    ]) {
      const responses = prior();
      const { error, calls } = setup((req, signal) => responses.shift() ?? fail(req, signal), write, {
        timeoutMs: 25,
      });
      const failure = await error("WRITE_OUTCOME_UNKNOWN", tool, input);
      assert.equal(failure.status, "unknown");
      assert.equal(failure.note_id, input.note_id);
      assert.equal(calls.filter((r) => r.endpoint === endpoint).length, 1);
    }
  const { calls, error } = setup(() => Response.json({ code: 110021 }), write);
  await error("RATE_LIMITED", "create_note", { content });
  assert.equal(calls.length, 1);
  const r = await queue([ok({})]).run("create_note", { content });
  assert.equal(r.status, "accepted_unverified");
});
