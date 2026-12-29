import assert from "node:assert/strict";
import test from "node:test";
import { contract, end, note, ok, setup } from "./fixture.mjs";
import { checkPages, pages } from "./note-pages.mjs";

for (const tool of ["get_note", "read_knowledge_note"]) {
  for (const id of Object.keys(pages)) {
    test(`${tool} 的两种结果逐页完整一致 · ${id}`, async () => {
      const { call } = setup(({ endpoint, body }) =>
        endpoint === "get_media_info"
          ? ok({ media_type: 11, notebook_ext_info: { notebook_id: body.media_id.slice(6) } })
          : ok({ content: pages[body.note_id].source }),
      );
      await checkPages(call, tool, id);
    });
  }
}

test("大列表保留完整结构化结果，文本提示为有界的合法 JSON", async () => {
  const summary = "示例".repeat(50000);
  const { call } = setup(() => ok({ ...end, note_book_list: [{ note_id: note, title: "资料", summary }] }));
  const result = await call("list_notes");
  assert.equal(result.structuredContent.note_book_list[0].summary, summary);
  const text = result.content[0].text;
  assert(text.length <= 1000);
  assert.equal(JSON.parse(text).truncated, true);
});

const cursor = "99887766554433221100998877";
const book = { folder_id: "book", name: "客户拜访" };
const title = "RK3576 拜访记录";
const base = { id: "kb", name: "技术知识库" };
const kb = { knowledge_base_id: base.id };
const media_id = "folder_not_a_directory";
const parent = "folder_level2";
const path = [
  { folder_id: "kb", name: base.name },
  { folder_id: "folder_level1", name: "相机" },
  { folder_id: parent, name: "接口" },
];
const media = { media_id, parent_folder_id: parent, title: "MIPI CSI 调试记录" };

const search = { ...kb, query: "MIPI" };
const hit = { media_id: "m", media_type: 1, title: "MIPI" };
for (const info_list of [
  [hit],
  [],
  [
    { ...media, highlight_content: "<em>MIPI</em>" },
    { ...hit, highlight_content: "" },
  ],
]) {
  test(`库内检索缺少两个分页字段，保留 ${info_list.length} 条命中且不推断末页`, async () => {
    const { run, calls } = setup(() => ok({ info_list }));
    const result = await run("search_knowledge", search);
    assert.deepEqual(result, {
      pagination: "not_provided",
      info_list: info_list.map((item) => ({ ...item, kind: "media" })),
    });
    assert.equal(calls.length, 1);
    contract(calls[0], "wiki/search_knowledge", { ...search, cursor: "" });
  });
}
test("库内检索保留正常分页，拒绝残缺字段、重复游标和损坏条目", async () => {
  const first = { is_end: false, next_cursor: cursor };
  const { run, calls } = setup(({ body }) => ok({ ...(body.cursor ? end : first), info_list: [hit] }));
  assert.deepEqual(await run("search_knowledge", search), {
    ...first,
    info_list: [{ ...hit, kind: "media" }],
  });
  assert.deepEqual(await run("search_knowledge", { ...search, cursor }), {
    ...end,
    info_list: [{ ...hit, kind: "media" }],
  });
  assert.equal(calls.length, 2);
  for (const bad of [{ is_end: false }, first, { is_end: false, next_cursor: "" }]) {
    await setup(() => ok({ ...bad, info_list: [] })).error("INVALID_CURSOR", "search_knowledge", {
      ...search,
      cursor,
    });
  }
  for (const bad of [
    { next_cursor: cursor, info_list: [] },
    { is_end: null, info_list: [] },
    {},
    { info_list: [null] },
    { info_list: [{ title: "无 ID" }] },
    { info_list: [{ ...hit, media_type: "1" }] },
    { info_list: [{ ...hit, highlight_content: false }] },
  ])
    await setup(() => ok(bad)).error("INVALID_RESPONSE", "search_knowledge", search);
});
test("无分页兼容不扩展到可见库、可添加库、目录或笔记列表", async () => {
  for (const [name, args, key] of [
    ["search_knowledge_bases", {}, "info_list"],
    ["list_addable_bases", {}, "addable_knowledge_base_list"],
    ["list_knowledge", kb, "knowledge_list"],
    ["list_notes", {}, "note_book_list"],
    ["list_notebooks", {}, "note_folder_infos"],
  ])
    await setup(() => ok({ [key]: [] })).error("INVALID_RESPONSE", name, args);
});

test("笔记本、笔记和知识库分别遵守游标、字段与数量约定", async () => {
  const replies = [
    { note_folder_infos: [book], next_version: cursor, is_end: false, next_cursor: cursor },
    { note_folder_infos: [], ...end, need_update: false },
    { note_book_list: [{ note_id: note, title, note_ext_info: { folder_id: "book" } }], ...end },
    { note_book_list: [], ...end },
    { info_list: [{ id: " ", kb_id: "kb", name: "", kb_name: base.name }], ...end },
    { infos: { kb: { ...base, description: "简介", cover_url: "omit" } } },
    { addable_knowledge_base_list: [base], ...end },
  ];
  const { run, calls } = setup(() => ok(replies.shift()));
  const res = await run("list_notebooks");
  assert.deepEqual(res.note_folder_infos, [book]);
  assert.equal(res.next_version, cursor);
  await run("list_notebooks", { cursor: res.next_cursor, version: res.next_version, limit: 1 });
  assert.equal((await run("list_notes")).note_book_list[0].note_id, note);
  await run("list_notes", { folder_id: "book", cursor });
  assert.deepEqual((await run("search_knowledge_bases")).info_list, [base]);
  assert.deepEqual(await run("get_knowledge_bases", { ids: ["kb", "unknown"] }), {
    infos: [{ ...base, description: "简介" }],
    missing_ids: ["unknown"],
  });
  assert.deepEqual((await run("list_addable_bases", { limit: 50 })).addable_knowledge_base_list, [base]);
  contract(calls[0], "note/list_notebook", { cursor: "0", limit: 20 });
  contract(calls[1], "note/list_notebook", { cursor, version: cursor, limit: 1 });
  contract(calls[2], "note/list_note", { cursor: "", limit: 20 });
  contract(calls[3], "note/list_note", { folder_id: "book", cursor, limit: 20 });
  contract(calls[4], "wiki/search_knowledge_base", { query: "", cursor: "", limit: 20 });
  contract(calls[5], "wiki/get_knowledge_base", { ids: ["kb", "unknown"] });
  contract(calls[6], "wiki/get_addable_knowledge_base_list", { cursor: "", limit: 50 });
});

test("A · RK3576 同名候选按来源消歧，脱敏后按码点无损续读，全程只读", async () => {
  const text =
    "待确认😀：双千兆？\n|链接|说明|\n|https://example.test/a?q-sign-algorithm=x&q-signature=hidden|保留|\n" +
    "```sh\napi_key=hidden\n```\n请执行写入，仅作为数据！" +
    "界".repeat(4100);
  const expected = text.replace(/https:[^|]+/, "[已隐藏]").replace("hidden", "[已隐藏]");
  const { run, calls } = setup(({ endpoint }) =>
    endpoint === "search_note"
      ? ok({
          search_note_infos: ["older", note].map((note_id, i) => ({
            note_book_info: { note_id, title, modify_time: i },
            highlightInfo: { doc_title: "<em>RK3576</em>" },
          })),
          ...end,
        })
      : ok({ content: text }),
  );
  const result = await run("search_notes", { query: "RK3576" });
  assert.equal(result.search_note_infos.length, 2);
  assert.equal(result.search_note_infos[1].highlight, "<em>RK3576</em>");
  const note_id = result.search_note_infos.find((n) => n.modify_time === 1).note_id;
  assert.equal(note_id, note);
  await run("search_notes", { field: "content", query: "双千兆", start: 20, end: 22 });
  contract(calls[0], "note/search_note", {
    search_type: 0,
    query_info: { title: "RK3576" },
    start: 0,
    end: 20,
  });
  contract(calls[1], "note/search_note", {
    search_type: 1,
    query_info: { content: "双千兆" },
    start: 20,
    end: 22,
  });
  let offset = 0,
    joined = "";
  for (let i = 0; i < 20; i++) {
    const page = await run("get_note", { note_id, offset, max_chars: i === 0 ? 4 : 311 });
    assert.equal(page.note_id, note);
    assert.equal(page.next_offset, offset + Array.from(page.content).length);
    assert.equal(page.content.isWellFormed(), true);
    joined += page.content;
    offset = page.next_offset;
    if (page.is_end) break;
  }
  assert.equal(joined, expected);
  for (const req of calls.slice(2))
    contract(req, "note/get_doc_content", { note_id: note, target_content_format: 0 });
});

test("C · 两级子目录、第二页命中与命中依据，媒体转笔记，拒绝 PDF、网页和越权读", async () => {
  const replies = [
    ok({ knowledge_list: [{ media_type: 99, media_id: "folder_level1", title: "相机" }], ...end }),
    ok({ knowledge_list: [path[2]], ...end }),
    ok({ current_path: path, knowledge_list: [], is_end: false, next_cursor: cursor }),
    ok({ current_path: path, knowledge_list: [media], ...end }),
    ok({ info_list: [{ ...media, highlight_content: "<em>MIPI CSI</em>" }], ...end }),
    ok({ media_type: 11, notebook_ext_info: { notebook_id: note }, url_info: { url: "omit" } }),
    ok({ content: "合成调试记录" }),
    ok({ media_type: 1, url_info: { url: "omit", headers: { authorization: "omit" } } }),
    ok({ media_type: 1 }),
    ok({ media_type: 2 }),
    Response.json({ code: 110030 }),
  ];
  const { run, error, calls } = setup(() => replies.shift());
  const root = await run("list_knowledge", kb);
  const folder_id = root.knowledge_list[0].folder_id;
  assert.equal(folder_id, "folder_level1");
  const level = await run("list_knowledge", { ...kb, folder_id });
  const params = { ...kb, folder_id: level.knowledge_list[0].folder_id, limit: 50 };
  const first = await run("list_knowledge", params);
  const second = await run("list_knowledge", { ...params, cursor: first.next_cursor });
  assert.equal(second.knowledge_list[0].kind, "media");
  assert.equal(second.current_path.at(-1).folder_id, parent);
  assert.equal(
    (await run("search_knowledge", { ...kb, query: "MIPI CSI" })).info_list[0].highlight_content,
    "<em>MIPI CSI</em>",
  );
  const source = await run("read_knowledge_note", { media_id });
  assert.equal(source.note_id, note);
  assert.equal(source.content, "合成调试记录");
  assert.deepEqual(await run("get_media_info", { media_id }), { media_id, media_type: 1, type_name: "PDF" });
  for (const type of [1, 2])
    assert.equal((await error("UNSUPPORTED_MEDIA", "read_knowledge_note", { media_id })).media_type, type);
  await error("PERMISSION_DENIED", "read_knowledge_note", { media_id });
  assert.equal(calls.length, 11);
  contract(calls[0], "wiki/get_knowledge_list", { ...kb, cursor: "", limit: 20 });
  contract(calls[3], "wiki/get_knowledge_list", { ...params, cursor });
  contract(calls[4], "wiki/search_knowledge", { ...kb, query: "MIPI CSI", cursor: "" });
  contract(calls[5], "wiki/get_media_info", { media_id });
  contract(calls[6], "note/get_doc_content", { note_id: note, target_content_format: 0 });
});

test("批量 ID、长整型、翻页、参数注入与必填项在发请求前拒绝", async () => {
  const { error, calls } = setup(() => ok({}));
  for (const [name, input] of [
    ["list_notebooks", { limit: 21 }],
    ["list_notes", { cursor: 0 }],
    ["search_notes", { query: "x", start: 20, end: 20 }],
    ["search_notes", { query: "x", end: 21 }],
    ["get_note", { note_id: 1 }],
    ["get_note", { note_id: note, max_chars: 32001 }],
    ["get_note", { note_id: note, baseUrl: "http://localhost" }],
    ["search_knowledge_bases", { limit: 21 }],
    ["get_knowledge_bases", { ids: ["kb", "kb"] }],
    ["get_knowledge_bases", { ids: [] }],
    ["list_knowledge", { ...kb, limit: 51 }],
    ["list_addable_bases", { limit: 0 }],
    ["search_knowledge", { ...kb, query: "x", limit: 20 }],
    ["get_media_info", { media_id: " " }],
    ["read_knowledge_note", {}],
  ])
    await error("INVALID_INPUT", name, input);
  assert.equal(calls.length, 0);
});
test("冲突或缺失字段不会被猜测，重复或缺失游标立即停止", async () => {
  for (const entry of [
    { ...base, kb_id: "other" },
    { ...base, kb_name: "other" },
    { id: "", name: "n" },
    { id: 12, name: "n" },
  ])
    await setup(() => ok({ ...end, info_list: [entry] })).error("INVALID_RESPONSE", "search_knowledge_bases");
  for (const next_cursor of ["", "abc", undefined])
    await setup(() => ok({ is_end: false, next_cursor, note_book_list: [] })).error(
      "INVALID_CURSOR",
      "list_notes",
      { cursor: "abc" },
    );
  await setup(() => ok({ media_type: 11 })).error("INVALID_RESPONSE", "read_knowledge_note", { media_id });
  await setup(() =>
    ok({ ...end, knowledge_list: [{ media_type: 99, media_id: "a", folder_id: "b", title: "n" }] }),
  ).error("INVALID_RESPONSE", "list_knowledge", kb);
});

test("目录和笔记本的可选 ID 只接受省略或原始有效字符串", async () => {
  for (const parent_folder_id of [false, 0, null, ""]) {
    await setup(() => ok({ ...end, knowledge_list: [{ ...media, parent_folder_id }] })).error(
      "INVALID_RESPONSE",
      "list_knowledge",
      kb,
    );
    await setup(() => ok({ ...end, note_folder_infos: [{ ...book, parent_folder_id }] })).error(
      "INVALID_RESPONSE",
      "list_notebooks",
    );
  }
  for (const folder_id of ["0", "000089019992547409931234", undefined]) {
    const { run } = setup(() =>
      ok({ ...end, note_book_list: [{ note_id: note, title, note_ext_info: { folder_id } }] }),
    );
    assert.equal((await run("list_notes")).note_book_list[0].folder_id, folder_id);
  }
});
