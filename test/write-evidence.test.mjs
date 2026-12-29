import assert from "node:assert/strict";
import test from "node:test";
import { writes } from "../dist/writes.js";
import { end, note, ok, setup, write } from "./fixture.mjs";

const link = { note_id: note, knowledge_base_id: "kb", folder_id: "dir", title: "测试" };

test("未配对代理项在普通写入、图文和挂库中均在任何读写之前拒绝", async () => {
  const { calls, error } = setup(() => ok({}), write);
  for (const invalid of ["\ud800", "\udfff", "前\ud800后", "\udc00\ud800"]) {
    for (const tool of ["create_note", "create_rich_note"]) {
      await error("INVALID_INPUT", tool, { content: invalid });
      await error("INVALID_INPUT", tool, { content: "正文", folder_name: invalid });
      await error("INVALID_INPUT", tool, { content: "正文", folder_id: invalid });
    }
    for (const tool of ["append_note", "append_rich_note"]) {
      await error("INVALID_INPUT", tool, { note_id: note, content: invalid });
      await error("INVALID_INPUT", tool, { note_id: invalid, content: "正文" });
    }
    for (const key of Object.keys(link)) {
      await error("INVALID_INPUT", "add_note_to_knowledge", { ...link, [key]: invalid });
    }
  }
  assert.equal(calls.length, 0);
});

test("新建笔记的笔记本 ID 单独排除字符串零，保留笔记、知识库及子目录的字符串零", async () => {
  const { calls, error } = setup(() => ok({}), write);
  for (const tool of ["create_note", "create_rich_note"])
    await error("INVALID_INPUT", tool, { content: "正文", folder_id: "0" });
  await error("INVALID_INPUT", "create_notes", { notes: [{ content: "正文", folder_id: "0" }] });
  assert.equal(calls.length, 0);
  const ids = { note_id: "0", knowledge_base_id: "0", folder_id: "0", title: "测试📎" };
  assert.deepEqual(writes.ima_add_note_to_knowledge.schema.parse(ids), ids);
});

test("合法代理对、前导零笔记本 ID 和字符串零笔记 ID 在创建及追加时逐字保留", async () => {
  const folder_id = "0000123";
  const note_id = "0";
  const content = "𠮷🙂中文 e\u0301";
  let body = "";
  const { run, calls } = setup((request) => {
    if (request.endpoint === "get_doc_content") return ok({ content: body, note_id });
    if (request.endpoint === "list_note")
      return ok({ ...end, note_book_list: [{ note_id, title: content, note_ext_info: { folder_id } }] });
    body += request.body.content;
    return ok({ note_id });
  }, write);
  const created = await run("create_note", { content, folder_id });
  assert.equal(created.note_id, note_id);
  assert.equal(created.status, "verified");
  assert.equal(calls[0].body.folder_id, folder_id);
  assert.equal(calls[0].body.content, content);
  const appended = await run("append_note", { content, note_id });
  assert.equal(appended.status, "verified");
  assert.equal(calls.at(-2).body.note_id, note_id);
  assert.equal(body, content + content);
});

test("异常回执 ID 不用于回读，追加保留已知 ID 并给出机器可读原因", async () => {
  for (const append of [true, false]) {
    const { run, calls } = setup(
      ({ endpoint }) =>
        endpoint === "get_doc_content" ? ok({ content: "原文" }) : ok({ note_id: "bad\udfff" }),
      write,
    );
    const result = append
      ? await run("append_note", { content: "新增", note_id: note })
      : await run("create_note", { content: "新增" });
    assert.equal(result.status, "accepted_unverified");
    assert.equal(result.reason_code, "MISSING_RECEIPT_ID");
    assert.equal(result.note_id, append ? note : undefined);
    assert.equal(calls.length, append ? 2 : 1);
    assert.equal(calls.at(-1).endpoint, append ? "append_doc" : "import_doc");
  }
});

test("按名称新建也先比对全部正文，区分笔记本、正文和空回读，保留受理凭据", async () => {
  for (const [observed, code] of [
    ["标题\n正文", "FOLDER_NAME_UNCONFIRMED"],
    ["标题", "CONTENT_MISMATCH"],
    ["  ", "EMPTY_READBACK"],
  ]) {
    const { run, calls } = setup(
      ({ endpoint }) => (endpoint === "import_doc" ? ok({ note_id: note }) : ok({ content: observed })),
      write,
    );
    const result = await run("create_note", { content: "# 标题\r\n正文", folder_name: "📚" });
    assert.equal(result.status, "accepted_unverified");
    assert.equal(result.reason_code, code);
    assert.equal(result.note_id, note);
    assert.ok(result.recovery);
    assert.deepEqual(
      calls.map((c) => c.endpoint),
      ["import_doc", "get_doc_content"],
    );
  }
});

test("正文回读取证基于本次追加差量，绝不把旧内容或额外文本作为新增证据", async () => {
  const before = "之前\n目标";
  for (const [after, status, code] of [
    [before, "accepted_unverified", "NO_APPEND_DELTA"],
    [before + "\n ", "accepted_unverified", "NO_APPEND_DELTA"],
    [before + "\n目标额外", "accepted_unverified", "CONTENT_MISMATCH"],
    ["目标", "partial_success", "CONTENT_CONFLICT"],
    [before + "\r\n目标", "verified", undefined],
  ]) {
    const replies = [ok({ content: before }), ok({ note_id: note }), ok({ content: after })];
    const { run, calls } = setup(() => replies.shift(), write);
    const result = await run("append_note", { note_id: note, content: "目标" });
    assert.equal(result.status, status);
    assert.equal(result.reason_code, code);
    assert.equal(result.note_id, note);
    assert.deepEqual(
      calls.map((c) => c.endpoint),
      ["get_doc_content", "append_doc", "get_doc_content"],
    );
  }
});
