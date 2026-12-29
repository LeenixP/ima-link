import assert from "node:assert/strict";
import test from "node:test";
import { capabilities } from "../dist/server.js";
import { config } from "../dist/config.js";
import { auth, write, ok, setup, end, interrupted } from "./fixture.mjs";

const read = { ...auth, IMA_ENABLE_MANAGEMENT: "true" };
const managed = { ...write, IMA_ENABLE_MANAGEMENT: "true" };
const info = {
  kb_id: "kb",
  kb_name: "demo",
  base_type: "个人知识库",
  role_type: "创建者",
  member_count: "1",
};
const target = { knowledge_base_id: "kb" };
test("管理授权与独立建库开关仅在进程内生效", () => {
  const normal = capabilities(config({ IMA_ALLOW_CREATE_BASE: "true" }));
  assert.equal(normal.tools.length, 21);
  assert.deepEqual(normal.extensionEndpoints, []);
  const reader = capabilities(config({ ...read, IMA_ALLOW_CREATE_BASE: "true" }));
  assert.equal(reader.tools.length, 23);
  assert.equal(reader.extensionEndpoints.length, 2);
  assert.equal(reader.privateBaseCreation, false);
  const enabled = capabilities(config(managed));
  assert.ok(enabled.tools.includes("ima_create_notebook"));
  assert.ok(enabled.tools.includes("ima_move_knowledge"));
  assert.ok(!enabled.tools.includes("ima_create_knowledge_base"));
  const full = capabilities(
    config({
      ...managed,
      IMA_ALLOW_CREATE_BASE: "true",
      IMA_ALLOW_REMOTE: "true",
      IMA_UPLOAD_ROOT: "in",
      IMA_DOWNLOAD_ROOT: "out",
    }),
  );
  assert.equal(full.tools.length, 43);
  assert.equal(full.endpoints.length, 17);
  assert.equal(full.extensionEndpoints.length, 11);
  assert.equal(full.privateBaseCreation, true);
});
test("公开广场按真实字段查询，敏感扩展字段不可透出", async () => {
  const { run, calls } = setup(
    () =>
      ok({
        items: [
          {
            ...info,
            creator: "hidden",
            content_count: "23",
            match_reasons: ["词条"],
            headers: { key: "hidden" },
          },
        ],
        next_cursor: "",
      }),
    read,
  );
  const data = await run("search_square", { query: "工业网关" });
  assert.deepEqual(calls[0].body, { question: "工业网关", limit: 20, cursor: "" });
  assert.equal(data.is_end, true);
  assert.equal(data.items[0].id, "kb");
  assert.doesNotMatch(JSON.stringify(data), /hidden/);
  await setup(() => ok({ items: [], next_cursor: "p" }), read).error("INVALID_CURSOR", "search_square", {
    query: "x",
    cursor: "p",
  });
  await setup(() => ok({ items: [] }), read).error("INVALID_RESPONSE", "search_square", { query: "x" });
  await setup(() => ok({}), auth).error("MANAGEMENT_DISABLED", "search_square", { query: "x" });
});
test("按 ID 核实账号角色时拒绝其他库或额外检索词", async () => {
  const { run, calls } = setup(() => ok({ info_list: [info], ...end }), read);
  const row = (await run("search_knowledge_bases", target)).info_list[0];
  assert.equal(row.role_type, "创建者");
  assert.equal(row.member_count, "1");
  assert.equal(row.base_type, "个人知识库");
  assert.deepEqual(calls[0].body, { ...target, query: "", limit: 20, cursor: "" });
  await setup(() => ok({ ...end, info_list: [{ ...info, kb_id: "other" }] }), read).error(
    "IDENTITY_CONFLICT",
    "search_knowledge_bases",
    target,
  );
  await setup(() => ok({}), auth).error("MANAGEMENT_DISABLED", "search_knowledge_bases", target);
  await setup(() => ok({}), read).error("INVALID_INPUT", "search_knowledge_bases", {
    ...target,
    query: "word",
  });
});
test("仅允许根面包屑的空父 ID，标签必须是有效数组，筛选受独立开关约束", async () => {
  const root = { folder_id: "kb", name: "demo", parent_folder_id: "", file_number: "0", is_top: false };
  const file = { media_id: "m", title: "demo", tags: ["x"], parent_folder_id: "kb", media_type: 13 };
  const q = { ...target, tags: ["x"] };
  const reply = (item, path) => ok({ ...end, knowledge_list: [item], current_path: path });
  const { run, calls } = setup(() => reply(file, [root]), read);
  const d = await run("list_knowledge", q);
  assert.equal(d.current_path[0].parent_folder_id, undefined);
  assert.deepEqual(d.knowledge_list[0].tags, ["x"]);
  assert.deepEqual(calls[0].body.tags, ["x"]);
  await setup(() => reply({ ...file, tags: [1] }, [root]), read).error(
    "INVALID_RESPONSE",
    "list_knowledge",
    q,
  );
  await setup(() => reply(file, [root, { ...root, folder_id: "d" }]), read).error(
    "INVALID_RESPONSE",
    "list_knowledge",
    q,
  );
  await setup(() => reply(file, [{ ...root, folder_id: "other" }]), read).error(
    "INVALID_RESPONSE",
    "list_knowledge",
    q,
  );
  await setup(() => reply(file, [root]), auth).error("MANAGEMENT_DISABLED", "list_knowledge", q);
});
const change = { ...target, current_name: "demo", description: "更新简介" };
function update(opts = {}) {
  let description = "旧简介";
  let reads = 0;
  return setup(({ endpoint, body }) => {
    if (endpoint === "get_knowledge_base") {
      const row = { id: "kb", name: "demo", description };
      return ok({ infos: { kb: opts.detail ? opts.detail(++reads, row) : row } });
    }
    if (endpoint === "get_addable_knowledge_base_list")
      return ok({ ...end, addable_knowledge_base_list: [{ id: "kb", name: "demo" }] });
    if (endpoint === "search_knowledge_base") return ok({ ...end, info_list: [{ ...info, ...opts.info }] });
    if (endpoint === "update_knowledge_base_basic_info") {
      if (opts.reject) return Response.json({ code: 220030 });
      if (!opts.unchanged) description = body.description;
      return opts.lost ? interrupted() : ok(opts.receipt ?? {});
    }
    throw new Error();
  }, opts.env ?? managed);
}
test("修改简介仅发送 update_fields 3，回读核实，不覆盖其他字段或重复提交", async () => {
  const { run, calls } = update();
  const result = await run("update_base_description", change);
  assert.equal(result.status, "verified");
  assert.equal((await run("update_base_description", change)).changed, false);
  assert.deepEqual(
    calls.filter((c) => c.endpoint === "update_knowledge_base_basic_info").map((c) => c.body),
    [{ id: "kb", current_name: "demo", description: change.description, update_fields: [3] }],
  );
});

const edit = "update_base_description";
const reconcile = { ...change, reconcile_only: true };
const next = { ...change, description: "第二次授权修改" };
const submissions = (h) => h.calls.filter((c) => c.endpoint === "update_knowledge_base_basic_info");

test("第二次详情查询必须独立核对 ID 别名、名称和私人属性，拒绝字段类型异常", async () => {
  for (const [value, code] of [
    [{ id: "other" }, "IDENTITY_CONFLICT"],
    [{ kb_id: "other" }, "IDENTITY_CONFLICT"],
    [{ knowledge_base_id: "other" }, "IDENTITY_CONFLICT"],
    [{ kb_name: "异名" }, "IDENTITY_CONFLICT"],
    [{ id: undefined }, "IDENTITY_CONFLICT"],
    [{ is_shared: [false] }, "BASE_NOT_ALLOWED"],
    [{ is_public: true }, "BASE_NOT_ALLOWED"],
    [{ is_personal: false }, "BASE_NOT_ALLOWED"],
    [{ type: 1002 }, "BASE_NOT_ALLOWED"],
    [{ role_type: "成员" }, "BASE_NOT_ALLOWED"],
    [{ base_type: "共享知识库" }, "BASE_NOT_ALLOWED"],
    [{ member_count: "2" }, "BASE_NOT_ALLOWED"],
    [{ description: undefined }, "INVALID_RESPONSE"],
  ]) {
    const h = update({ detail: (i, row) => (i === 2 ? { ...row, ...value } : row) });
    await h.error(code, edit, change);
    assert.equal(submissions(h).length, 0);
  }
});

test("简介断流后原参数仅核对，状态延迟生效后释放保护，不能冒认本次修改成功", async () => {
  const opts = { lost: true, unchanged: true };
  const h = update(opts);
  for (const params of [change, change, reconcile]) {
    const result = await h.run(edit, params);
    assert.equal(result.status, "unknown");
    assert.equal(result.reason_code, "WRITE_OUTCOME_UNKNOWN");
    assert.equal(result.readback_error, "NOT_VISIBLE");
    assert.equal(result.state_verified, false);
    assert.equal(result.changed, undefined);
    assert.doesNotMatch(JSON.stringify(result), /旧简介|更新简介/);
  }
  await h.error("BUSY", edit, next);
  await h.error("BUSY", edit, { ...change, current_name: "不同名称" });
  opts.detail = (_, row) => ({ ...row, description: change.description });
  const recovered = await h.run(edit, reconcile);
  assert.equal(recovered.status, "unknown");
  assert.equal(recovered.receipt, "unknown");
  assert.equal(recovered.state_verified, true);
  assert.equal(recovered.changed, undefined);
  opts.detail = undefined;
  assert.equal((await h.run(edit, change)).state_verified, false);
  assert.equal(submissions(h).length, 1);
  opts.lost = false;
  opts.unchanged = false;
  assert.equal((await h.run(edit, next)).status, "verified");
  assert.equal(submissions(h).length, 2);
});

test("已受理简介延迟回读只核实，异常第三种内容不覆盖也不解除保护", async () => {
  const opts = { unchanged: true };
  const h = update(opts);
  assert.equal((await h.run(edit, change)).status, "accepted_unverified");
  opts.detail = (_, row) => ({ ...row, description: "并发修改的内容" });
  const conflict = await h.run(edit, change);
  assert.equal(conflict.status, "partial_success");
  assert.equal(conflict.reason_code, "DESCRIPTION_CONFLICT");
  assert.equal(conflict.state_verified, false);
  await h.error("BUSY", edit, next);
  opts.detail = (_, row) => ({ ...row, description: change.description });
  assert.equal((await h.run(edit, reconcile)).status, "verified");
  await h.error("NO_PENDING", edit, reconcile);
  assert.equal(submissions(h).length, 1);
});

test("简介回执丢失、矛盾和格式错误均不被正确的当前状态掩盖", async () => {
  for (const [opts, status, reason] of [
    [{ lost: true }, "unknown", "WRITE_OUTCOME_UNKNOWN"],
    [{ receipt: { kb_id: "other" } }, "partial_success", "IDENTITY_CONFLICT"],
    [{ receipt: { kb_name: "异名" } }, "partial_success", "IDENTITY_CONFLICT"],
    [{ receipt: { knowledge_base_id: "other" } }, "partial_success", "IDENTITY_CONFLICT"],
    [{ receipt: { description: "不一致" } }, "partial_success", "IDENTITY_CONFLICT"],
    [{ receipt: { is_shared: true } }, "partial_success", "BASE_NOT_ALLOWED"],
    [{ receipt: { update_fields: [1] } }, "unknown", "INVALID_RECEIPT"],
    [{ receipt: { ret_code: "0" } }, "unknown", "INVALID_RECEIPT"],
  ]) {
    const h = update(opts);
    for (const params of [change, reconcile, change]) {
      const result = await h.run(edit, params);
      assert.equal(result.status, status);
      assert.equal(result.reason_code, reason);
      assert.equal(result.state_verified, true);
      assert.equal(result.changed, undefined);
    }
    assert.equal(submissions(h).length, 1);
  }
});

test("简介写后及恢复时重新核实私人状态和身份，失败不得放行下一次修改", async () => {
  for (const [value, code] of [
    [{ type: 1004 }, "BASE_NOT_ALLOWED"],
    [{ kb_id: "other" }, "IDENTITY_CONFLICT"],
  ]) {
    const opts = { detail: (i, row) => (i >= 4 && i % 2 === 0 ? { ...row, ...value } : row) };
    const h = update(opts);
    for (const params of [change, reconcile]) {
      const result = await h.run(edit, params);
      assert.equal(result.status, "partial_success");
      assert.equal(result.state_verified, false);
      assert.equal(result.readback_error, code);
    }
    await h.error("BUSY", edit, next);
    opts.detail = undefined;
    assert.equal((await h.run(edit, reconcile)).status, "verified");
    assert.equal(submissions(h).length, 1);
  }
});

test("简介仅核对模式在重启或记录缺失时关闭写入，并发互斥且不同实例隔离", async () => {
  const h = update();
  await h.error("NO_PENDING", edit, reconcile);
  await h.error("INVALID_INPUT", edit, { ...change, reconcile_only: "true" });
  assert.equal(h.calls.length, 0);
  const first = h.run(edit, change);
  await h.error("BUSY", edit, change);
  const other = update();
  await other.error("NO_PENDING", edit, reconcile);
  assert.equal((await other.run(edit, change)).status, "verified");
  assert.equal((await first).status, "verified");
  assert.equal(submissions(h).length, 1);
  assert.equal(submissions(other).length, 1);
});

test("简介明确拒绝可释放本次保护，核对命令不能发起下一次写入", async () => {
  const opts = { reject: true };
  const h = update(opts);
  const error = await h.error("PERMISSION_DENIED", edit, change);
  assert.equal(error.status, "failed");
  await h.error("NO_PENDING", edit, reconcile);
  assert.equal(submissions(h).length, 1);
  opts.reject = false;
  assert.equal((await h.run(edit, change)).status, "verified");
  assert.equal(submissions(h).length, 2);
});
test("简介更新冲突、回执丢失及权限边界", async () => {
  for (const [opts, expected] of [
    [{ lost: true, unchanged: true }, "unknown"],
    [{ receipt: { id: "other" } }, "partial_success"],
    [{ unchanged: true }, "accepted_unverified"],
  ]) {
    const { run, calls } = update(opts);
    assert.equal((await run("update_base_description", change)).status, expected);
    assert.equal(calls.filter((c) => c.endpoint === "update_knowledge_base_basic_info").length, 1);
  }
  for (const [opts, input, code] of [
    [{ env: read }, change, "READ_ONLY"],
    [{ env: write }, change, "MANAGEMENT_DISABLED"],
    [{ info: { member_count: "2" } }, change, "BASE_NOT_ALLOWED"],
    [{}, { ...change, knowledge_base_id: "other" }, "BASE_NOT_ALLOWED"],
    [{}, { ...change, current_name: "other" }, "IDENTITY_CONFLICT"],
    [{}, { ...change, description: "" }, "INVALID_INPUT"],
    [{}, { ...change, is_shared: true }, "INVALID_INPUT"],
  ]) {
    const { error, calls } = update(opts);
    await error(code, "update_base_description", input);
    assert.equal(
      calls.some((c) => c.endpoint === "update_knowledge_base_basic_info"),
      false,
    );
  }
});
