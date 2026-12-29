import assert from "node:assert/strict";
import test from "node:test";
import { auth, contract, end, note, ok, setup } from "./fixture.mjs";

const target = { note_id: note };
const denied = () => Response.json({ code: 210005, msg: "private-upstream-message" });
const page = (content) => ok({ ...target, content });
const tree = (value) => page(JSON.stringify(value));
const signed = "https://example.invalid/file?x-cos-security-token=NEVERRETURN";
const title = "合成会议";

test("仅类型 0 且根元数据齐全的笔记本兼容空 parent，其他 ID 仍严格校验", async () => {
  const root = {
    folder_id: "b",
    name: "测试",
    create_time: "100",
    modify_time: "101",
    note_number: "0",
    parent_folder_id: "",
    folder_type: 0,
  };
  const reply = (changes) => setup(() => ok({ ...end, note_folder_infos: [{ ...root, ...changes }] }));
  const valid = {
    folder_id: "b",
    name: "测试",
    create_time: 100,
    modify_time: 101,
    note_number: 0,
    folder_type: 0,
  };
  assert.deepEqual((await reply({}).run("list_notebooks")).note_folder_infos, [valid]);
  const diagnostic = setup(({ endpoint }) =>
    endpoint === "check_skill_update"
      ? ok({ latest_version: "1.1.11" })
      : ok({ ...end, note_folder_infos: [root] }),
  );
  const result = await diagnostic.run("check_connection");
  assert.equal(result.authenticated, true);
  assert.equal(result.notebooks_readable, true);
  assert.deepEqual(
    diagnostic.calls.map((c) => c.endpoint),
    ["check_skill_update", "list_notebook"],
  );
  assert.deepEqual(diagnostic.calls[1].body, { cursor: "0", limit: 1 });
  assert.equal(JSON.stringify(result).includes(root.name), false);
  assert.deepEqual((await reply({ parent_folder_id: "000" }).run("list_notebooks")).note_folder_infos, [
    { ...valid, parent_folder_id: "000" },
  ]);
  for (const changes of [
    { folder_id: "" },
    { name: " " },
    { create_time: undefined },
    { modify_time: null },
    { note_number: "NaN" },
    { note_number: -1 },
    { folder_type: undefined },
    { folder_type: 1 },
    { folder_type: 2 },
    { folder_type: "0" },
    { parent_folder_id: null },
    { parent_folder_id: " " },
    { parent_folder_id: false },
    { parent_folder_id: 0 },
  ])
    await reply(changes).error("INVALID_RESPONSE", "list_notebooks");
});

test("字符串 total_hit_num 与 format_content 正文高亮保留，标题与片段分开", async () => {
  const snippet = "设备<em>测试</em>片段";
  const { run } = setup(() =>
    ok({
      ...end,
      total_hit_num: "2",
      search_note_infos: [
        { note_book_info: { ...target, title }, highlightInfo: { format_content: snippet } },
        {
          note_book_info: { note_id: "b", title },
          highlightInfo: { doc_title: title, format_content: snippet },
        },
      ],
    }),
  );
  const result = await run("search_notes", { field: "content", query: "测试" });
  assert.equal(result.total_hit_num, 2);
  const [first, second] = result.search_note_infos;
  assert.equal(first.highlightInfo.format_content, snippet);
  assert.equal(first.highlight, snippet);
  assert.equal(first.highlight_content, snippet);
  assert.equal(second.highlight, title);
  assert.equal(second.highlight_content, snippet);
});

test("增量笔记本保留创建时间、修改时间和笔记数，包括十进制字符串和零", async () => {
  const book = { folder_id: "b", name: title, create_time: "100", modify_time: 101, note_number: "0" };
  const { run } = setup(() => ok({ ...end, note_folder_infos: [book], need_update: false }));
  const result = await run("list_notebooks", { version: "v" });
  assert.deepEqual(result.note_folder_infos, [{ ...book, create_time: 100, note_number: 0 }]);
  assert.equal(result.need_update, false);
});

test("按创建时间查找速记候选，跨空命中页续读。上游仅收到官方参数", async () => {
  const metadata = {
    folder_id: "b",
    folder_name: "测试",
    extra: { custom: 42, headers: { x: "NEVERRETURN" } },
  };
  const entry = {
    ...target,
    title,
    create_time: "100",
    modify_time: 201,
    note_ext_info: metadata,
    cover_image: signed,
    summary: "笔记简介",
  };
  const { run, calls } = setup(({ body }) =>
    ok(
      body.cursor === ""
        ? {
            is_end: false,
            next_cursor: "2",
            note_book_list: [
              { ...entry, note_id: "old", create_time: 99 },
              { note_id: "undated", title },
            ],
          }
        : {
            is_end: false,
            next_cursor: "3",
            note_book_list: [entry, { ...entry, note_id: "new", create_time: 200 }],
          },
    ),
  );
  const input = { folder_id: "b", sort_type: 1, limit: 2 };
  const result = await run("list_notes", { ...input, from_ms: 100, before_ms: 200, max_pages: 2 });
  assert.equal(result.is_end, false);
  assert.equal(result.next_cursor, "3");
  assert.deepEqual(result.scope, {
    pages: 2,
    scanned: 4,
    matched: 1,
    missing_metadata: 1,
    time_field: "create_time",
    from_ms: 100,
    before_ms: 200,
  });
  assert.equal(result.note_book_list[0].note_id, note);
  assert.equal(result.note_book_list[0].create_time, 100);
  assert.equal(result.note_book_list[0].note_ext_info.extra.custom, 42);
  assert.equal(result.note_book_list[0].folder_name, "测试");
  assert.doesNotMatch(JSON.stringify(result), /NEVERRETURN|example\.invalid/);
  contract(calls[0], "note/list_note", { ...input, cursor: "" });
  contract(calls[1], "note/list_note", { ...input, cursor: "2" });
});

test("笔记列表三页游标回环不会继续请求或声称完成", async () => {
  const { calls, error } = setup(({ body }) =>
    ok({
      is_end: false,
      next_cursor: body.cursor === "b" ? "a" : "b",
      note_book_list: [],
    }),
  );
  await error("INVALID_CURSOR", "list_notes", { max_pages: 5 });
  assert.equal(calls.length, 3);
});

for (const sort_type of [0, 1, 2, 3]) {
  test("正文搜索与笔记本、时间交集，保留上游命中总数和高亮 · sort_type=" + sort_type, async () => {
    const { run, calls } = setup(({ body }) =>
      ok({
        is_end: body.start === 10,
        total_hit_num: 11,
        search_note_infos: [
          {
            note_book_info: {
              ...target,
              title,
              modify_time: 5,
              note_ext_info: { folder_id: body.start === 10 ? "b" : "c" },
            },
            highlightInfo: { doc_title: "标题", other: "命中片段" },
          },
        ],
      }),
    );
    const result = await run("search_notes", {
      query: "RK3568",
      field: "content",
      folder_id: "b",
      sort_type,
      start: 8,
      end: 10,
      from_ms: 5,
      time_field: "modify_time",
      max_pages: 3,
    });
    assert.equal(result.total_hit_num, 11);
    assert.equal(result.scope.matched, 1);
    assert.equal(result.scope.scanned, 2);
    assert.equal(result.match_field, "content");
    assert.equal(result.search_note_infos[0].highlight, "标题");
    assert.equal(result.search_note_infos[0].highlightInfo.other, "命中片段");
    assert.equal(result.next_start, 12);
    assert.equal(result.is_end, true);
    assert.equal(calls.length, 2);
    for (const [i, start] of [8, 10].entries())
      contract(calls[i], "note/search_note", {
        query_info: { content: "RK3568" },
        search_type: 1,
        start,
        end: start + 2,
        sort_type,
      });
  });
}

test("分页参数、排序、时间、路径、定位词和批量上限在请求前校验", async () => {
  const { error, calls } = setup(() => ok({}));
  for (const [tool, args] of [
    ["list_notes", { sort_type: 3 }],
    ["list_notes", { from_ms: 5, before_ms: 5 }],
    ["list_notes", { max_pages: 11 }],
    ["list_notes", { time_field: "recorded" }],
    ["search_notes", { query: "a", sort_type: 4 }],
    [
      "search_notes",
      { query: "a", start: Number.MAX_SAFE_INTEGER - 1, end: Number.MAX_SAFE_INTEGER, max_pages: 2 },
    ],
    ["get_note", { ...target, revision: "" }],
    ["get_note_structure", { ...target, pointer: "a" }],
    ["get_note_structure", { ...target, pointer: "/~2" }],
    ["get_note_structure", { ...target, target_content_format: 1 }],
    ["get_notes", { note_ids: [] }],
    ["get_notes", { note_ids: [note, note] }],
    ["get_notes", { note_ids: Array.from({ length: 11 }, (_, i) => String(i)) }],
    ["get_recording_evidence", { ...target, markers: [" "] }],
  ])
    await error("INVALID_INPUT", tool, args);
  assert.equal(calls.length, 0);
});

test("格式 2 先解析和递归脱敏，再按码点切片。分段可拼接，超大整数不失真", async () => {
  const raw = JSON.stringify({
    nested: [{ content: "文字😀" + signed, headers: { authorization: "NEVERRETURN" } }],
    token: "NEVERRETURN",
    detail: auth.IMA_OPENAPI_APIKEY,
    id: "placeholder",
  })
    .replace('"placeholder"', note)
    .replace("x-cos", "\\u0078-cos");
  const { call, calls, run } = setup(() => page(raw));
  let offset = 0,
    body = "",
    revision;
  for (;;) {
    const r = await call("get_note_structure", { ...target, offset, revision, max_chars: 7 });
    assert.doesNotMatch(JSON.stringify(r), /synthetic-|NEVERRETURN|example\.invalid/);
    assert.equal(r.isError, false);
    const p = r.structuredContent;
    assert.deepEqual(JSON.parse(r.content[0].text), p);
    assert.equal(p.fragment, true);
    assert.equal(p.value, undefined);
    assert.equal(p.content.isWellFormed(), true);
    assert.equal(p.next_offset, offset + Array.from(p.content).length);
    body += p.content;
    revision ??= p.revision;
    assert.equal(p.revision, revision);
    if (p.is_end) break;
    offset = p.next_offset;
  }
  const complete = await run("get_note_structure", target);
  assert.equal(complete.fragment, false);
  assert.deepEqual(JSON.parse(body), complete.value);
  assert.equal(complete.value.id, note);
  assert.equal(complete.value.nested[0].content, "文字😀[已隐藏]");
  for (const request of calls)
    contract(request, "note/get_doc_content", { ...target, target_content_format: 2 });
});

test("JSON 子项与字符串按脱敏路径续读，处理转义键、空键、空数组及边界", async () => {
  const key = "组/别~1";
  const pointer = "/组~1别~01";
  const { run, error } = setup(() => tree({ [key]: ["😀甲乙", { "": false }, null, []] }));
  const input = { ...target, pointer, view: "blocks", block_limit: 2 };
  const first = await run("get_note_structure", input);
  assert.deepEqual(
    first.blocks.map((b) => b.pointer),
    [pointer + "/0", pointer + "/1"],
  );
  assert.equal(first.total_blocks, 4);
  assert.equal(first.is_end, false);
  const next = await run("get_note_structure", { ...input, offset: first.next_offset });
  assert.deepEqual(
    next.blocks.map((b) => b.node_type),
    ["null", "array"],
  );
  assert.equal(next.is_end, true);
  const text = await run("get_note_structure", {
    ...target,
    pointer: first.blocks[0].pointer,
    view: "text",
    offset: 1,
    max_chars: 1,
    revision: first.revision,
  });
  assert.equal(text.content, "甲");
  assert.equal(text.total_chars, 3);
  assert.equal((await run("get_note_structure", { ...target, pointer: pointer + "/1/" })).value, false);
  assert.equal((await run("get_note_structure", { ...input, pointer: pointer + "/3" })).total_blocks, 0);
  for (const path of ["/__proto__", "/constructor", pointer + "/00", pointer + "/length", pointer + "/4"])
    await error("POINTER_NOT_FOUND", "get_note_structure", { ...target, pointer: path });
  await error("NOT_STRING", "get_note_structure", { ...target, pointer, view: "text" });
  await error("NOT_CONTAINER", "get_note_structure", { ...input, pointer: pointer + "/0" });
  await error("OFFSET_RANGE", "get_note_structure", { ...input, offset: 5 });
});

test("格式损坏、响应变形与 ID 冲突均不退回未经脱敏的原文", async () => {
  for (const raw of ["", "missing brace NEVERRETURN{", '{"s":']) {
    const e = await setup(() => page(raw)).error("INVALID_NOTE_JSON", "get_note_structure", target);
    assert.doesNotMatch(JSON.stringify(e), /NEVERRETURN/);
  }
  await setup(() => page({})).error("INVALID_RESPONSE", "get_note_structure", target);
  await setup(() => ok({ note_id: "other", content: "{}" })).error(
    "IDENTITY_CONFLICT",
    "get_note_structure",
    target,
  );
  await setup(() => page("[".repeat(100) + "0" + "]".repeat(100))).error(
    "DOCUMENT_LIMIT",
    "get_note_structure",
    target,
  );
});

for (const tool of ["get_note", "get_note_structure"]) {
  test(tool + " 超过 2 MiB 的中文正文和续读版本冲突", async () => {
    const body = "😀".repeat(530000);
    const { run, error } = setup((_, __, i) => tree([i < 3 ? body : "changed"]));
    const first = await run(tool, { ...target, max_chars: 4 });
    assert.equal(first.total_chars, 530004);
    assert.equal(first.content, '["😀😀');
    assert.match(first.revision, /^[a-f0-9]{64}$/);
    const next = { ...target, offset: first.total_chars - 3, revision: first.revision };
    assert.equal((await run(tool, next)).content, '😀"]');
    await error("NOTE_CHANGED", tool, next);
  });
}

test("批量读取顺序稳定，隔离单篇权限、空正文和格式错误，取消时停止", async () => {
  const note_ids = ["one", "two", "three"];
  for (const format of ["text", "json"]) {
    const { run, calls } = setup(({ body }) =>
      body.note_id === "two" ? denied() : ok({ content: body.note_id === "one" ? '["😀"]' : "" }),
    );
    const result = await run("get_notes", { note_ids, format, max_chars: 3 });
    assert.deepEqual(
      result.items.map((item) => item.note_id),
      note_ids,
    );
    assert.equal(result.items[0].content, '["😀');
    assert.equal(result.items[0].next_offset, 3);
    assert.equal(result.items[1].error.code, "PERMISSION_DENIED");
    if (format === "json") assert.equal(result.items[2].error.code, "INVALID_NOTE_JSON");
    else assert.equal(result.items[2].total_chars, 0);
    assert.equal(result.failed, format === "json" ? 2 : 1);
    assert.doesNotMatch(JSON.stringify(result), /private-upstream-message/);
    assert.deepEqual(
      calls.map((c) => c.body.note_id),
      note_ids,
    );
    assert.ok(calls.every((c) => c.body.target_content_format === (format === "json" ? 2 : 0)));
  }
  const controller = new AbortController();
  const stop = setup(() => {
    controller.abort();
    return ok({ content: "" });
  });
  await stop.error("CANCELLED", "get_notes", { note_ids }, controller.signal);
  assert.equal(stop.calls.length, 1);
  await setup(() => ok({}), {}).error("NOT_CONFIGURED", "get_notes", { note_ids });
});

test("速记证据只定位实有字符串，对照两种格式，按路径提取源片段", async () => {
  const marker = "测试编号";
  const { run, calls } = setup(({ body }) =>
    body.target_content_format === 0
      ? page("😀" + marker)
      : tree({ "甲/乙": [marker, "另一段" + marker], headers: { a: marker } }),
  );
  const result = await run("get_recording_evidence", { ...target, markers: [marker], limit: 1 });
  assert.equal(result.partial, false);
  assert.deepEqual(result.sources.text.hits, [{ marker, location: "value", pointer: "", offset: 1 }]);
  assert.equal(result.sources.text.is_end, true);
  const json = result.sources.json;
  assert.equal(json.is_end, false);
  assert.equal(json.hits[0].pointer, "/甲~1乙/0");
  const next = await run("get_recording_evidence", {
    ...target,
    source: "json",
    start: json.next_start,
    markers: [marker],
  });
  assert.equal(next.sources.json.is_end, true);
  const hit = next.sources.json.hits[0];
  const data = await run("get_note_structure", {
    ...target,
    pointer: hit.pointer,
    view: "text",
    revision: json.revision,
    offset: hit.offset,
  });
  assert.equal(data.content, marker);
  assert.deepEqual(
    calls.map((c) => c.body.target_content_format),
    [0, 2, 2, 2],
  );
  assert.equal(result.transcript, undefined);
  assert.equal(result.summary, undefined);
});

test("速记线索支持键名、无命中与部分失败，不把 summary 或缺字段当成原文结论", async () => {
  const partial = setup(({ body }) =>
    body.target_content_format === 0
      ? ok({ ...target, content: "", summary: "会议纪要" })
      : page("NEVERRETURN"),
  );
  const result = await partial.run("get_recording_evidence", target);
  assert.equal(result.partial, true);
  assert.deepEqual(result.sources.text.hits, []);
  assert.equal(result.sources.json.error.code, "INVALID_NOTE_JSON");
  assert.doesNotMatch(JSON.stringify(result), /NEVERRETURN/);
  const keys = setup(({ body }) => (body.target_content_format === 0 ? denied() : tree({ 词条纪要: 42 })));
  const entry = await keys.run("get_recording_evidence", target);
  assert.equal(entry.sources.text.error.code, "PERMISSION_DENIED");
  assert.deepEqual(entry.sources.json.hits, [
    { marker: "纪要", location: "key", pointer: "/词条纪要", offset: 2 },
  ]);
  const failure = await setup(denied).error("PERMISSION_DENIED", "get_recording_evidence", target);
  assert.deepEqual(Object.keys(failure.sources), ["text", "json"]);
});
