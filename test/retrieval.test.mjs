import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../dist/config.js";
import { Api, Failure } from "../dist/http.js";
import { retrieval } from "../dist/retrieval.js";

const cfg = config({ IMA_OPENAPI_CLIENTID: "synthetic-client", IMA_OPENAPI_APIKEY: "synthetic-key" });
const end = { is_end: true };
const more = (next_cursor) => ({ is_end: false, next_cursor });
const book = (note_id, extra) => ({ note_id, title: "调试", ...extra });
const media = (media_id, extra) => ({ media_id, title: "调试", ...extra });
const folder = (folder_id) => ({ folder_id, name: "目录 " + folder_id });
const listing = (...knowledge_list) => ({ ...end, knowledge_list });
const kb = { knowledge_base_id: "kb" };
const searchKb = { query: "调试", scope: "knowledge", knowledge_base_ids: ["kb"] };

function setup(reply, signal = new AbortController().signal) {
  const calls = [];
  const api = new Api(cfg, signal, {
    backoffMs: 0,
    fetch: async (url, init) => {
      const endpoint = url.split("/").at(-1);
      const body = JSON.parse(init.body);
      calls.push({ endpoint, body });
      const result = reply(endpoint, body);
      return result instanceof Response ? result : Response.json({ code: 0, data: result });
    },
  });
  return {
    calls,
    search: async (args) => retrieval.ima_search_all.run(api, args),
    tree: async (args) => retrieval.ima_get_tree.run(api, args),
  };
}

test("严格只读工具和顶层参数说明，拒绝无效范围、矛盾的目录和越界预算", async () => {
  for (const value of Object.values(retrieval)) {
    assert.equal(value.write, false);
    assert.ok(value.description);
    for (const [key, schema] of Object.entries(value.schema.shape)) assert.ok(schema.description, key);
  }
  const { calls, search, tree } = setup(() => end);
  for (const input of [
    { query: " " },
    { scope: "all", folder_id: "f" },
    { scope: "knowledge", notebook_id: "n" },
    { scope: "notes", knowledge_base_ids: ["x"] },
    { knowledge_base_ids: ["a", "a"] },
    { knowledge_base_ids: ["a", "b"], folder_id: "f" },
    { from_ms: 10, before_ms: 10 },
    { max_pages: 31 },
    { max_results: 201 },
    { max_depth: 0 },
    { offset: -1 },
    { max_details: 11 },
    { media_types: [] },
    { apiKey: "x" },
  ])
    await assert.rejects(search(input), { code: "INVALID_INPUT" });
  await assert.rejects(tree({}), { code: "INVALID_INPUT" });
  await assert.rejects(tree({ ...kb, from_ms: 10, before_ms: 5 }), { code: "INVALID_INPUT" });
  assert.deepEqual(calls, []);
});

test("联合检索按来源轮换翻页，合并笔记标题和正文的相同 ID，保留不同库的同名命中", async () => {
  const id = "90071992547409919999";
  const { search, calls } = setup((endpoint, body) => {
    if (endpoint === "search_note") {
      const note_book_info = book(body.start ? "second" : id);
      return {
        total_hit_num: body.search_type ? "1" : 2,
        is_end: !!(body.start || body.search_type),
        search_note_infos: [{ note_book_info, highlightInfo: { doc_title: "调试标题" } }],
      };
    }
    if (endpoint === "search_knowledge_base")
      return {
        ...(body.cursor ? end : more("base-2")),
        info_list: [{ id: body.cursor ? "b" : "a", name: "可见库" }],
      };
    return { ...end, info_list: [media("same", { parent_folder_id: "dir", highlight_content: "调试片段" })] };
  });
  const result = await search({ query: "调试" });
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    [
      "search_note",
      "search_note",
      "search_knowledge_base",
      "search_note",
      "search_knowledge",
      "search_knowledge_base",
      "search_knowledge",
    ],
  );
  assert.deepEqual(calls[1].body, { search_type: 1, query_info: { content: "调试" }, start: 0, end: 20 });
  assert.equal(calls[3].body.start, 20);
  assert.equal(calls[3].body.end, 40);
  assert.deepEqual(calls[2].body, { cursor: "", query: "", limit: 20 });
  assert.deepEqual(calls[4].body, { cursor: "", query: "调试", knowledge_base_id: "a" });
  assert.equal(result.pages[0].total_hit_num, 2);
  assert.equal(result.pages[1].total_hit_num, 1);
  assert.equal(result.pagination_complete, true);
  assert.equal(result.total, 4);
  assert.equal(result.scanned, 5);
  assert.equal(result.duplicates, 1);
  assert.equal(result.items[0].note_id, id);
  assert.deepEqual(result.items[0].match_basis, ["note_title", "note_content"]);
  assert.deepEqual(
    result.items.slice(2).map((h) => h.knowledge_base_id),
    ["a", "b"],
  );
  assert.equal(result.items[2].parent_folder_id, "dir");
  assert.equal(result.items[2].highlight_content, "调试片段");
  assert.deepEqual(result.items[2].match_basis, ["title_contains", "highlight_content"]);
  assert.equal(result.items[2].content, undefined);
  assert.equal(result.items[2].note_id, undefined);
});

test("权限拒绝按库隔离，无分页证据时保留未知命中依据和未来媒体类型", async () => {
  const { search } = setup((_, body) =>
    body.knowledge_base_id === "private"
      ? Response.json({ code: 110030, message: "sensitive" })
      : { info_list: [media("m", { title: "别名", media_type: 1234 })] },
  );
  const result = await search({ ...searchKb, knowledge_base_ids: ["private", "visible"] });
  assert.equal(result.permission_denied, true);
  assert.equal(result.issues[0].knowledge_base_id, "private");
  assert.equal(result.issues[0].code, "PERMISSION_DENIED");
  assert.equal(result.pages[1].pagination, "not_provided");
  assert.equal(result.pagination_complete, false);
  assert.equal(result.truncated, true);
  assert.equal(result.total, null);
  assert.equal(result.items[0].media_type, 1234);
  assert.equal(result.items[0].type_name, "其他媒体");
  assert.deepEqual(result.items[0].match_basis, ["knowledge_search_unspecified"]);
  assert.ok(!JSON.stringify(result).includes("sensitive"));
});

test("同一笔记本和半开时间区间只确认有证据的命中，缺失字段单列", async () => {
  const ext = { note_ext_info: { folder_id: "n" } };
  const { search } = setup(() => ({
    ...end,
    search_note_infos: [
      book("start", { ...ext, create_time: "100" }),
      book("end", { ...ext, create_time: 200 }),
      book("unknown"),
      book("invalid", { ...ext, create_time: "1e2" }),
      book("elsewhere", { note_ext_info: { folder_id: "other" } }),
    ].map((note_book_info) => ({ note_book_info })),
  }));
  const result = await search({
    scope: "notes",
    query: "调试",
    field: "title",
    notebook_id: "n",
    from_ms: 100,
    before_ms: 200,
    time_field: "create_time",
    media_types: [11],
  });
  assert.deepEqual(
    result.items.map((i) => i.note_id),
    ["start"],
  );
  assert.equal(result.missing_metadata, 2);
  assert.equal(result.total, null);
  assert.equal(result.pagination_complete, true);
  assert.deepEqual(result.unverified[0].missing_fields, ["create_time", "folder_id"]);
  assert.deepEqual(result.unverified[1].missing_fields, ["create_time"]);
});

test("按需补媒体信息，验证来源、保留原字段，详情数量独立受限", async () => {
  const { calls, search } = setup((endpoint, body) => {
    if (endpoint === "search_knowledge")
      return {
        ...end,
        info_list: [media("m1"), media("m2"), media("m3"), media("m4", { media_type: 1 })],
      };
    return {
      media_id: body.media_id,
      media_type: 11,
      knowledge_base_id: body.media_id === "m1" ? "kb" : "other",
      notebook_ext_info: { notebook_id: "note" },
      modify_time: "100",
      url_info: { url: "sensitive" },
    };
  });
  const result = await search({ ...searchKb, max_details: 2, media_types: [11], from_ms: 100 });
  assert.equal(calls.length, 3);
  assert.equal(result.details_read, 2);
  assert.equal(result.items[0].note_id, "note");
  assert.equal(result.items[0].media_id, "m1");
  assert.equal(result.items[0].modify_time, "100");
  assert.equal(result.unverified[0].detail_error, "IDENTITY_CONFLICT");
  assert.equal(result.unverified[0].note_id, undefined);
  assert.deepEqual(result.unverified[1].missing_fields, ["media_type", "modify_time"]);
  assert.ok(!JSON.stringify(result).includes("sensitive"));
});

test("可选详情发现库、父目录、媒体 ID 或类型冲突时，即使所有筛选已满足也不能确认命中", async () => {
  for (const conflict of [
    { knowledge_base_id: "elsewhere" },
    { parent_folder_id: "elsewhere" },
    { media_id: "elsewhere" },
    { media_type: 1 },
  ]) {
    const { search } = setup((endpoint) =>
      endpoint === "search_knowledge"
        ? { ...end, info_list: [media("m", { media_type: 11, parent_folder_id: "p" })] }
        : {
            ...kb,
            media_id: "m",
            parent_folder_id: "p",
            media_type: 11,
            notebook_ext_info: { notebook_id: "must-not-merge" },
            ...conflict,
          },
    );
    const result = await search({ ...searchKb, max_details: 1 });
    assert.equal(result.pagination_complete, true);
    assert.equal(result.matched, 0);
    assert.equal(result.total, null);
    assert.deepEqual(result.items, []);
    assert.equal(result.missing_metadata, 1);
    assert.equal(result.unverified[0].media_id, "m");
    assert.equal(result.unverified[0].detail_error, "IDENTITY_CONFLICT");
    assert.ok(result.unverified[0].missing_fields.includes("identity"));
    assert.equal(result.issues[0].code, "IDENTITY_CONFLICT");
    assert.ok(!JSON.stringify(result).includes("must-not-merge"));
  }
});

test("目录回读详情与实际列举位置冲突时单列待核对，其他条目仍正常返回", async () => {
  const { tree } = setup((endpoint) =>
    endpoint === "get_knowledge_list"
      ? listing(media("conflict"), media("ok", { media_type: 1 }))
      : { media_type: 1, parent_folder_id: "elsewhere" },
  );
  const result = await tree({ ...kb, max_details: 1, max_results: 1 });
  assert.equal(result.items[0].media_id, "ok");
  assert.equal(result.matched, 1);
  assert.equal(result.total, null);
  const next = await tree({ ...kb, max_details: 1, max_results: 1, offset: result.next_offset });
  assert.equal(next.unverified[0].detail_error, "IDENTITY_CONFLICT");
  assert.equal(next.unverified[0].listed_folder_id, "kb");
  assert.equal(next.unverified[0].parent_folder_id, undefined);
});

test("跨库重复媒体详情只请求一次，每个来源单独核对归属，预算留给其他媒体", async () => {
  const { calls, search } = setup((endpoint, body) => {
    if (endpoint === "search_knowledge")
      return { ...end, info_list: body.knowledge_base_id === "a" ? [media("m")] : [media("m"), media("n")] };
    return { media_type: 1, knowledge_base_id: body.media_id === "m" ? "a" : "b" };
  });
  const result = await search({
    ...searchKb,
    knowledge_base_ids: ["a", "b"],
    media_types: [1],
    max_details: 2,
  });
  assert.deepEqual(
    calls.slice(2).map((c) => c.body.media_id),
    ["m", "n"],
  );
  assert.equal(result.details_read, 2);
  assert.deepEqual(
    result.items.map((i) => i.media_id),
    ["m", "n"],
  );
  assert.equal(result.unverified[0].knowledge_base_id, "b");
  assert.equal(result.unverified[0].detail_error, "IDENTITY_CONFLICT");
});

test("筛选必需字段优先于可选笔记 ID 补全，输出仍按来源顺序", async () => {
  const { calls, search } = setup((endpoint) =>
    endpoint === "search_knowledge"
      ? { ...end, info_list: [media("optional", { media_type: 11 }), media("required")] }
      : { media_type: 11, notebook_ext_info: { notebook_id: "n" } },
  );
  const result = await search({ ...searchKb, media_types: [11], max_details: 1 });
  assert.deepEqual(calls[1].body, { media_id: "required" });
  assert.deepEqual(
    result.items.map((i) => i.media_id),
    ["optional", "required"],
  );
  assert.equal(result.items[1].note_id, "n");
  assert.equal(result.total, 2);
});

test("不同笔记本的同一笔记 ID 和同一位置的不同媒体类型不能静默合并", async () => {
  const { search } = setup((endpoint, body) => {
    if (endpoint === "search_note") {
      const folder_id = body.search_type ? "book-b" : "book-a";
      return { ...end, search_note_infos: [{ note_book_info: book("n", { note_ext_info: { folder_id } }) }] };
    }
    return { ...end, info_list: [media("m", { media_type: 7 }), media("m", { media_type: 1 })] };
  });
  const result = await search({ query: "调试", knowledge_base_ids: ["kb"] });
  assert.equal(result.matched, 0);
  assert.equal(result.total, null);
  assert.equal(result.duplicates, 2);
  assert.equal(result.unverified.length, 2);
  assert.ok(result.unverified.every((i) => i.missing_fields.includes("identity")));
  assert.deepEqual(
    result.issues.map((issue) => issue.code),
    ["IDENTITY_CONFLICT", "IDENTITY_CONFLICT"],
  );
});

test("目录检索复用同位置列表的类型和时间，不把列表项变成命中或混合冲突元数据", async () => {
  const { search, calls } = setup((endpoint) =>
    endpoint === "search_knowledge"
      ? { ...end, info_list: [media("m"), media("conflict", { parent_folder_id: "start", media_type: 1 })] }
      : listing(
          media("m", { media_type: 1, modify_time: "200" }),
          media("conflict", { media_type: 7, modify_time: "300" }),
          media("not-a-hit", { media_type: 1, modify_time: "400" }),
        ),
  );
  const result = await search({ ...searchKb, folder_id: "start", media_types: [1], from_ms: 100 });
  assert.equal(calls.length, 2);
  assert.equal(result.details_read, 0);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].media_id, "m");
  assert.equal(result.items[0].metadata_source, "ima_list_knowledge");
  assert.equal(result.items[0].modify_time, "200");
  assert.equal(result.unverified[0].media_id, "conflict");
  assert.equal(result.unverified[0].modify_time, undefined);
  assert.ok(result.unverified[0].missing_fields.includes("identity"));
  assert.equal(result.total, null);
});

test("无上游关键词命中时不展开目录，根目录即使传入库 ID 也省略 folder_id", async () => {
  const { search, tree, calls } = setup((endpoint) =>
    endpoint === "search_knowledge" ? { ...end, info_list: [] } : listing(),
  );
  const result = await search({ ...searchKb, folder_id: "start" });
  assert.equal(result.total, 0);
  assert.equal(calls.length, 1);
  await tree({ ...kb, folder_id: "kb" });
  assert.deepEqual(calls[1].body, { ...kb, cursor: "", limit: 50 });
});

test("目录路径不能串库，短路径仍需核对与请求重叠的所有层级", async () => {
  const foreign = await setup(() => ({
    ...listing(media("foreign")),
    current_path: [folder("other"), folder("start")],
  })).tree({ ...kb, folder_id: "start" });
  assert.equal(foreign.items.length, 0);
  assert.equal(foreign.issues[0].code, "IDENTITY_CONFLICT");
  const { tree } = setup((_, body) => {
    if (!body.folder_id) return listing(folder("a"));
    if (body.folder_id === "a") return listing(folder("b"));
    return { ...listing(media("wrong")), current_path: [folder("elsewhere"), folder("b")] };
  });
  const result = await tree(kb);
  assert.equal(result.issues[0].code, "IDENTITY_CONFLICT");
  assert.equal(
    result.items.some((i) => i.kind === "media"),
    false,
  );
});

test("关键词命中的父目录与回读路径冲突时不得仅凭父 ID 确认", async () => {
  const { search } = setup((endpoint) =>
    endpoint === "search_knowledge"
      ? { ...end, info_list: [media("m", { parent_folder_id: "start" })] }
      : { ...listing(), current_path: [folder("other"), folder("start")] },
  );
  const result = await search({ ...searchKb, folder_id: "start" });
  assert.equal(result.matched, 0);
  assert.equal(result.total, null);
  assert.equal(result.unverified[0].source_error, "IDENTITY_CONFLICT");
  assert.equal(result.details_read, 0);
});

test("同一请求内复用拒绝结果，下一次请求重新查询并用详情补无效时间", async () => {
  let denied = true;
  const { search, calls } = setup((endpoint) => {
    if (endpoint === "search_knowledge")
      return { ...end, info_list: [media("m", { modify_time: "invalid" })] };
    if (denied) return Response.json({ code: 110030 });
    return { media_type: 7, modify_time: "123" };
  });
  const args = { ...searchKb, knowledge_base_ids: ["a", "b"], from_ms: 100 };
  const first = await search(args);
  assert.equal(first.details_read, 1);
  assert.equal(first.permission_denied, true);
  assert.equal(first.unverified.length, 2);
  assert.ok(first.unverified.every((item) => item.detail_error === "PERMISSION_DENIED"));
  denied = false;
  const second = await search(args);
  assert.equal(second.details_read, 1);
  assert.equal(second.total, 2);
  assert.ok(second.items.every((item) => item.modify_time === "123"));
  assert.equal(calls.filter((call) => call.endpoint === "get_media_info").length, 2);
});

test("无关键词时按已扫描的最近修改排序，不把未知时间当零", async () => {
  const { search, calls } = setup((endpoint) =>
    endpoint === "list_note"
      ? { ...end, note_book_list: [book("earlier", { modify_time: 0 }), book("unknown")] }
      : listing(media("latest", { modify_time: "20" })),
  );
  const result = await search({ knowledge_base_ids: ["kb"], notebook_id: "book" });
  assert.deepEqual(calls[0].body, { folder_id: "book", cursor: "", limit: 20, sort_type: 0 });
  assert.deepEqual(calls[1].body, { ...kb, cursor: "", limit: 50 });
  assert.deepEqual(
    result.items.map((i) => i.note_id ?? i.media_id),
    ["latest", "earlier", "unknown"],
  );
  assert.equal(result.items[2].modify_time, undefined);
  assert.deepEqual(result.items[0].match_basis, ["listed"]);
});

test("目录分页与递归共享页数上限，父级过滤不影响后代，缺省父目录不伪造", async () => {
  const { tree, calls } = setup((_, body) => {
    if (body.folder_id === "child")
      return {
        ...listing(media("pdf", { media_type: 1, modify_time: 110 }), media("text", { media_type: 13 })),
        current_path: [folder("kb"), folder("start"), folder("child")],
      };
    if (body.cursor === "c") return listing(media("unknown", { media_type: 1 }));
    return { ...more("c"), knowledge_list: [folder("child")] };
  });
  const result = await tree({ ...kb, folder_id: "start", media_types: [1], from_ms: 100, max_details: 0 });
  assert.equal(result.pages_read, 3);
  assert.equal(result.items.length, 1);
  const [item] = result.items;
  assert.deepEqual(
    item.path.map((f) => f.folder_id),
    ["start", "child"],
  );
  assert.equal(item.depth, 2);
  assert.equal(item.media_id, "pdf");
  assert.equal(item.listed_folder_id, "child");
  assert.equal(item.parent_folder_id, undefined);
  assert.equal(result.unverified[0].media_id, "unknown");
  assert.deepEqual(
    calls.map((c) => c.body.folder_id),
    ["start", "child", "start"],
  );
  assert.equal(calls[2].body.cursor, "c");
  assert.equal(result.pagination_complete, true);
});

test("子树关键词检索只收有上游命中证据的资料，直属和递归范围可分开", async () => {
  const { search, calls } = setup((endpoint, body) =>
    endpoint === "search_knowledge"
      ? {
          ...end,
          info_list: [
            media("direct", { parent_folder_id: "start" }),
            media("deep", { parent_folder_id: "nested" }),
            media("outside", { parent_folder_id: "elsewhere" }),
            media("unlocated"),
          ],
        }
      : body.folder_id === "start"
        ? listing(folder("nested"))
        : listing(media("not-a-hit")),
  );
  const args = { ...searchKb, folder_id: "start", max_details: 0 };
  const direct = await search({ ...args, max_depth: 1 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { ...kb, query: "调试", cursor: "" });
  assert.deepEqual(
    direct.items.map((i) => i.media_id),
    ["direct"],
  );
  const subtree = await search(args);
  assert.deepEqual(
    subtree.items.map((i) => i.media_id),
    ["direct", "deep"],
  );
  assert.deepEqual(
    subtree.unverified.map((i) => i.media_id),
    ["unlocated"],
  );
  const incomplete = await search({ ...args, max_pages: 1 });
  assert.deepEqual(
    incomplete.items.map((i) => i.media_id),
    ["direct"],
  );
  assert.deepEqual(incomplete.unverified[0].missing_fields, ["folder_membership"]);
  assert.equal(incomplete.truncated, true);
});

test("目录 ID 环、父目录冲突与无权访问的子目录互相隔离", async () => {
  const { tree, calls } = setup((_, body) => {
    if (!body.folder_id) return listing(folder("child"), folder("denied"), folder("wrong"));
    if (body.folder_id === "denied") return Response.json({ code: 210005 });
    if (body.folder_id === "wrong") return { ...listing(media("conflict")), current_path: [folder("other")] };
    return listing(folder("kb"), media("m", { parent_folder_id: "wrong" }), media("ok"));
  });
  const result = await tree(kb);
  assert.equal(calls.length, 4);
  assert.equal(result.permission_denied, true);
  assert.deepEqual(
    result.items.filter((i) => i.kind === "media").map((i) => i.media_id),
    ["ok"],
  );
  assert.deepEqual(
    result.issues.map((i) => i.code),
    ["REPEATED_FOLDER", "PARENT_CONFLICT", "PERMISSION_DENIED", "IDENTITY_CONFLICT"],
  );
  assert.equal(result.total, null);
  assert.equal(result.truncated, true);
});

test("搜索缺父目录时可用同一 ID 的列表证据，多个位置仍未知，搜索缺分页不扩大目录范围", async () => {
  const { search } = setup((endpoint, body) => {
    if (endpoint === "search_knowledge")
      return {
        info_list: [
          media("located"),
          media("ambiguous"),
          media("outside", { parent_folder_id: "elsewhere" }),
        ],
      };
    return body.folder_id === "start"
      ? listing(folder("child"), media("ambiguous"))
      : listing(media("located"), media("ambiguous"));
  });
  const result = await search({ ...searchKb, folder_id: "start", max_details: 0 });
  assert.deepEqual(
    result.items.map((item) => item.media_id),
    ["located"],
  );
  assert.equal(result.items[0].parent_folder_id, undefined);
  assert.equal(result.items[0].listed_folder_id, "child");
  assert.deepEqual(
    result.unverified.map((item) => item.media_id),
    ["ambiguous"],
  );
  assert.equal(result.pagination_complete, false);
});

test("跨页游标循环停止且保留已读项，异常游标不猜测末页", async () => {
  const { search, calls } = setup((_, body) => ({
    ...more(body.cursor === "a" ? "b" : "a"),
    info_list: [media("item" + body.cursor)],
  }));
  const result = await search(searchKb);
  assert.equal(calls.length, 3);
  assert.equal(result.issues[0].code, "INVALID_CURSOR");
  assert.equal(result.returned, 3);
  assert.equal(result.total, null);
  const malformed = await setup(() => ({ info_list: [], is_end: false })).search(searchKb);
  assert.equal(malformed.issues[0].code, "INVALID_CURSOR");
  assert.equal(malformed.pagination_complete, false);
});

test("总请求预算包含库发现、失败及空页，未读来源不能报告为完整", async () => {
  const { search, calls } = setup((endpoint, body) => {
    if (endpoint === "search_knowledge_base")
      return {
        ...end,
        info_list: [
          { id: "denied", name: "甲" },
          { id: "a", name: "乙" },
          { id: "b", name: "丙" },
        ],
      };
    if (body.knowledge_base_id === "denied") return Response.json({ code: 110030 });
    return { ...more("next"), info_list: [] };
  });
  const result = await search({ scope: "knowledge", query: "调试", max_pages: 3 });
  assert.equal(calls.length, 3);
  assert.equal(result.pending_sources, 2);
  assert.deepEqual(
    result.pending.map((item) => item.knowledge_base_id),
    ["b", "a"],
  );
  assert.equal(result.pages[2].next_cursor, "next");
  assert.equal(result.pages[2].count, 0);
  assert.ok(result.limits.includes("max_pages"));
  assert.equal(result.total, null);
  assert.equal(result.permission_denied, true);
  const shallow = await setup(() => listing(folder("nested"))).tree({ ...kb, max_depth: 1 });
  assert.ok(shallow.limits.includes("max_depth"));
  assert.equal(shallow.pages_read, 1);
});

test("结果条数上限覆盖已确认和待核对项，用 next_offset 续读", async () => {
  const { search } = setup(() => ({
    ...end,
    info_list: [media("m1", { media_type: 1 }), media("m2"), media("m3"), media("m4", { media_type: 7 })],
  }));
  const args = { ...searchKb, media_types: [1], max_details: 0, max_results: 2 };
  const first = await search(args);
  assert.equal(first.pagination_complete, true);
  assert.equal(first.truncated, true);
  assert.equal(first.returned, 2);
  assert.equal(first.matched, 1);
  assert.equal(first.missing_metadata, 2);
  assert.equal(first.next_offset, 2);
  assert.equal(first.items[0].media_id, "m1");
  assert.equal(first.unverified[0].media_id, "m2");
  const last = await search({ ...args, offset: first.next_offset });
  assert.equal(last.returned, 1);
  assert.equal(last.next_offset, undefined);
  assert.equal(last.unverified[0].media_id, "m3");
  const all = await search({ ...searchKb, max_results: 1 });
  assert.equal(all.total, 4);
  assert.equal(all.returned, 1);
});

test("异常大的单页受全局扫描上限保护", async () => {
  const { search } = setup(() => ({
    ...end,
    info_list: Array.from({ length: 2001 }, (_, i) => media("m" + i)),
  }));
  const result = await search({ ...searchKb, max_results: 200 });
  assert.equal(result.returned, 200);
  assert.equal(result.scanned, 2000);
  assert.equal(result.pages[0].processed, 2000);
  assert.ok(result.limits.includes("scan_limit"));
  assert.equal(result.total, null);
});

test("取消、鉴权失败和缺凭证直接终止，不误报空结果", async () => {
  const { search, calls } = setup(() => end, AbortSignal.abort());
  await assert.rejects(
    search({ query: "调试" }),
    (error) => error instanceof Failure && error.code === "CANCELLED",
  );
  assert.equal(calls.length, 0);
  const denied = setup(() => Response.json({ code: 20004 }));
  await assert.rejects(denied.search({ query: "调试" }), { code: "AUTH_FAILED" });
  assert.equal(denied.calls.length, 1);
  const api = new Api(config({}), new AbortController().signal);
  await assert.rejects(retrieval.ima_get_tree.run(api, kb), { code: "NOT_CONFIGURED" });
});
