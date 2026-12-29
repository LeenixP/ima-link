import assert from "node:assert/strict";
import test from "node:test";
import { auth, write, ok, setup, end } from "./fixture.mjs";

const base = { id: "kb", name: "synthetic" };
const scope = { ...base, base_type: "个人知识库", member_count: "1", role_type: "创建者" };
const privateEnv = { ...write, IMA_ENABLE_MANAGEMENT: "true", IMA_ALLOW_REMOTE: "true" };
const root = { folder_id: "kb", name: "synthetic", parent_folder_id: "" };
const listing = (knowledge_list = []) => ok({ ...end, current_path: [root], knowledge_list });
const access = { ...auth, IMA_ALLOW_MEDIA_READ: "true" };
const marker = "do-not-expose";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const node = (url) => ({
  type: "cloud_image",
  mediaType: 9,
  url,
  id: "img",
  children: [{ text: "" }],
  caption: [{ text: "" }],
  isAttachment: true,
});
const args = { note_id: "n", view: "image", pointer: "/0/children/1" };
const raw = (url) =>
  ok({
    content: JSON.stringify([{ type: "cursor-side", children: [{ text: "" }, node(url), { text: "" }] }]),
  });
test("格式 2 按路径回读 Data URL 或腾讯签名图片，输出不包含原始链接或授权", async () => {
  for (const url of ["data:image/png;base64," + png, "https://img.ima.myqcloud.com/a?sign=" + marker]) {
    const { run, call } = setup(() => raw(url), access, {
      lookup: async () => ["1.1.1.1"],
      external: async (_url, _ip, headers) => {
        assert.deepEqual(headers, {});
        return new Response(Buffer.from(png, "base64"));
      },
    });
    const body = await run("get_note_structure", { note_id: "n" });
    assert.equal(body.value[0].children[1].url, "[已隐藏]");
    const result = await call("get_note_structure", { ...args, revision: body.revision });
    assert.equal(result.isError, false);
    assert.equal(result.content[1].type, "image");
    assert.equal(result.content[1].data, png);
    assert.equal(result.content[1].mimeType, "image/png");
    assert.doesNotMatch(JSON.stringify(result), /do-not-expose|myqcloud|sign=/);
  }
});
test("图片读取拒绝无权限、错误类型、伪造主机及非法编码", async () => {
  const denied = setup(() => raw("data:image/png;base64," + png));
  await denied.error("REMOTE_DISABLED", "get_note_structure", args);
  assert.equal(denied.calls.length, 0);
  for (const [url, code] of [
    ["https://ima.myqcloud.com.example.org/x?sign=q", "URL_DENIED"],
    ["https://img.ima.myqcloud.com/x", "URL_DENIED"],
    ["data:image/jpeg;base64," + png, "IMAGE_MIME"],
    ["data:image/png;base64,###", "INVALID_FILE"],
  ]) {
    await setup(() => raw(url), access).error(code, "get_note_structure", args);
  }
});
test("录音类私密字段不能透过嵌套正文", async () => {
  const { call } = setup(() =>
    ok({
      content: JSON.stringify({
        audio_token: marker,
        recordingToken: marker,
        foo: [{ audioAuthorization: marker }],
      }),
    }),
  );
  const r = await call("get_note_structure", { note_id: "n" });
  assert.equal(r.isError, false);
  assert.doesNotMatch(JSON.stringify(r), /do-not-expose/);
});
test("隐私属性类型异常和跨库回显不能在投影时消失", async () => {
  for (const [extra, code] of [
    [{ is_public: "true" }, "INVALID_RESPONSE"],
    [{ is_shared: [true] }, "INVALID_RESPONSE"],
    [{ knowledge_base_id: "wrong" }, "IDENTITY_CONFLICT"],
    [{ member_count: {} }, "INVALID_RESPONSE"],
  ]) {
    await setup(() => ok({ ...end, info_list: [{ ...scope, ...extra }] })).error(
      code,
      "search_knowledge_bases",
    );
  }
  const info = await setup(() => ok({ ...end, info_list: [{ ...scope, type: 1002 }] })).run(
    "search_knowledge_bases",
  );
  assert.equal(info.info_list[0].type, 1002);
  for (const field of ["knowledge_base_id", "kb_id"]) {
    const row = { title: "file", media_id: "m", [field]: "wrong" };
    await setup(() => listing([row])).error("IDENTITY_CONFLICT", "list_knowledge", {
      knowledge_base_id: "kb",
    });
    await setup(() => ok({ ...end, info_list: [row] })).error("IDENTITY_CONFLICT", "search_knowledge", {
      knowledge_base_id: "kb",
      query: "f",
    });
    await setup(() =>
      ok({ ...end, knowledge_list: [], current_path: [{ ...root, [field]: "wrong" }] }),
    ).error("IDENTITY_CONFLICT", "list_knowledge", { knowledge_base_id: "kb" });
  }
  for (const tags of [null, [{ tag_name: "x" }]]) {
    const result = await setup(() => listing([{ title: "file", media_id: "m", tags }])).run(
      "list_knowledge",
      { knowledge_base_id: "kb" },
    );
    assert.equal(result.knowledge_list[0].tags, undefined);
  }
});
test("私人模式在已有白名单基础上拒绝共享、他人创建、多人库", async () => {
  for (const conflict of [
    { is_shared: true },
    { role_type: "成员" },
    { member_count: "2" },
    { type: 1002 },
  ]) {
    const { calls, error } = setup(
      ({ endpoint }) =>
        endpoint === "get_knowledge_base"
          ? ok({ infos: { kb: base } })
          : ok({ ...end, info_list: [{ ...scope, ...conflict }] }),
      { ...write, IMA_PRIVATE_BASE_ONLY: "true" },
    );
    await error("BASE_NOT_ALLOWED", "add_note_to_knowledge", {
      knowledge_base_id: "kb",
      title: "test",
      note_id: "n",
    });
    assert.ok(!calls.some((c) => c.endpoint === "add_knowledge"));
  }
});
test("笔记本类型数字字符串被规范化，异常类型拒绝解析", async () => {
  const folder = { name: "book", folder_id: "b", folder_type: "1" };
  const q = setup(() => ok({ ...end, note_folder_infos: [folder] }));
  assert.equal((await q.run("list_notebooks")).note_folder_infos[0].folder_type, 1);
  folder.folder_type = "unexpected";
  await q.error("INVALID_RESPONSE", "list_notebooks");
});
const request = { knowledge_base_id: "kb", kind: "web", content_id: "https://example.org/", title: "new" };
function named(existing = false, env = privateEnv) {
  let added = existing,
    renamed = false;
  return setup(
    ({ endpoint }) => {
      if (endpoint === "get_knowledge_base") return ok({ infos: { kb: base } });
      if (endpoint === "search_knowledge_base") return ok({ ...end, info_list: [scope] });
      if (endpoint === "get_addable_knowledge_base_list")
        return ok({ ...end, addable_knowledge_base_list: [base] });
      if (endpoint === "get_knowledge_list")
        return listing(
          added
            ? [{ media_id: "m", media_type: 2, title: renamed ? "new" : "old", parent_folder_id: "kb" }]
            : [],
        );
      if (endpoint === "import_urls") {
        added = true;
        return ok({ results: { [request.content_id]: { media_id: "m", ret_code: 0 } } });
      }
      if (endpoint === "get_media_info") return ok({ media_type: 2 });
      if (endpoint === "rename_knowledge") {
        renamed = true;
        return ok({});
      }
      if (endpoint === "add_knowledge") return Response.json({ code: 220001 });
      throw Error();
    },
    env,
    {
      lookup: async () => ["1.1.1.1"],
      external: async () => new Response("page", { headers: { "content-type": "text/html" } }),
    },
  );
}
test("指定网页标题只改名本次新增 ID，旧 ID 不能被更改", async () => {
  for (const existing of [false, true]) {
    const { run, calls } = named(existing);
    assert.equal((await run("link_content", request)).status, existing ? "partial_success" : "verified");
    assert.equal(calls.filter((c) => c.endpoint === "rename_knowledge").length, existing ? 0 : 1);
  }
  const { error, calls } = named(false, { ...write, IMA_ALLOW_REMOTE: "true" });
  await error("MANAGEMENT_DISABLED", "link_content", request);
  assert.equal(calls.length, 0);
  const old = named();
  assert.equal(
    (await old.error("BUSINESS_ERROR", "link_content", { ...request, web_strategy: "direct" })).upstream_code,
    220001,
  );
  assert.equal(old.calls.filter((c) => c.endpoint === "import_urls").length, 0);
});
