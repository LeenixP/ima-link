import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

const name = "ima-link-test";
const account = createHash("sha256").update("synthetic-client").digest("hex");
const book = "synthetic-book";
const base = "synthetic-base";
const keys = ["documents", "images", "audio", "websites", "notes", "recordings", "nested", "nested/level-2"];
const folders = Object.fromEntries(keys.map((key) => [key, "synthetic-" + key]));
const full = { account, name, book, base, folders };
const personal = {
  role_type: "创建者",
  base_type: "个人知识库",
  member_count: "1",
};
const retry = { IMA_LIVE_RETRY_REJECTED: "true" };
const fixture = "setup-fixture.mjs";

// This file doubles as a local SDK server only when copied under the fixture name.
// The child has a synthetic environment, an isolated disk and no network client.
function server() {
  const root = import.meta.dirname;
  const cloud = join(root, "cloud.json");
  const state = join(root, ".tmp", "round2", "private", "state.json");
  const log = (data) => appendFileSync(join(root, "log.jsonl"), JSON.stringify(data) + "\n");
  const env = process.env;
  const names = env.IMA_TOOLS.split(",");
  log({
    session: names,
    read: env.IMA_READ_ONLY,
    manage: env.IMA_ENABLE_MANAGEMENT,
    allow: env.IMA_ALLOWED_BASE_IDS,
    create: env.IMA_ALLOW_CREATE_BASE,
    remote: env.IMA_ALLOW_REMOTE,
    upload: env.IMA_UPLOAD_ROOT,
  });
  const schema = {
    ima_list_notebooks: z.strictObject({
      cursor: z.string(),
      limit: z.number(),
    }),
    ima_search_knowledge_bases: z.strictObject({
      cursor: z.string(),
      limit: z.number(),
      query: z.string(),
    }),
    ima_list_addable_bases: z.strictObject({
      cursor: z.string(),
      limit: z.number(),
    }),
    ima_get_knowledge_bases: z.strictObject({ ids: z.array(z.string()) }),
    ima_list_knowledge: z.strictObject({
      knowledge_base_id: z.string(),
      folder_id: z.string().optional(),
      cursor: z.string(),
      limit: z.number(),
    }),
    ima_create_notebook: z.strictObject({ folder_name: z.string() }),
    ima_create_knowledge_base: z.strictObject({
      name: z.string().max(25),
      description: z.string().optional(),
    }),
    ima_create_folder: z.strictObject({
      knowledge_base_id: z.string(),
      name: z.string(),
      folder_id: z.string().optional(),
    }),
  };
  function respond(tool, args) {
    const db = JSON.parse(readFileSync(cloud, "utf8"));
    const fault = db.fault;
    log({ tool, args });
    const result = (data, isError = false) => ({
      content: [{ type: "text", text: "synthetic" }],
      structuredContent: data,
      isError,
    });
    const page = (key, values, extra = {}) => {
      if (fault === "loop" && key === "note_folder_infos")
        return result({ [key]: [], is_end: false, next_cursor: "repeat" });
      if (db.paginate && args.cursor !== "next")
        return result({
          [key]: [],
          is_end: false,
          next_cursor: "next",
          ...extra,
        });
      return result({ [key]: values, is_end: true, ...extra });
    };
    const info = { id: db.base, name: db.name };
    if (tool === "ima_list_notebooks") {
      const rows = db.book
        ? [
            {
              folder_id: db.book,
              name: db.name,
              folder_type: 0,
              ...db.notebook,
            },
          ]
        : [];
      if (fault === "missing-type") delete rows[0].folder_type;
      if (db.collision) rows.push({ folder_id: "old-book", name });
      return page("note_folder_infos", rows);
    }
    if (tool === "ima_search_knowledge_bases") {
      const rows = db.base && args.query === db.name ? [{ ...info, ...personal, ...db.privacy }] : [];
      if (db.baseCollision && args.query === name) rows.push({ name, id: "old-base" });
      if (fault === "duplicate") rows.push(...rows);
      return page("info_list", rows);
    }
    if (tool === "ima_list_addable_bases")
      return page(
        "addable_knowledge_base_list",
        db.base && fault !== "no-access" ? [{ ...info, ...db.addable }] : [],
      );
    if (tool === "ima_get_knowledge_bases") {
      assert.deepEqual(args.ids, [db.base]);
      return result({ infos: [{ ...info, ...db.detail }], missing_ids: [] });
    }
    if (tool === "ima_list_knowledge") {
      assert.equal(args.knowledge_base_id, db.base);
      const row = (key) => ({
        folder_id: db.folders[key],
        name: key.split("/").at(-1),
        kind: "folder",
        media_type: 99,
        parent_folder_id: key.includes("/") ? db.folders.nested : db.base,
      });
      const parent = args.folder_id ?? db.base;
      if (parent !== db.base && parent !== db.folders.nested) assert.equal(args.limit, 1);
      const entries = Object.keys(db.folders)
        .map(row)
        .filter((x) => x.parent_folder_id === parent);
      const path = [
        {
          folder_id: db.base,
          name: db.name,
          kind: "folder",
          parent_folder_id: "",
        },
      ];
      if (args.folder_id) {
        const key = Object.keys(db.folders).find((k) => db.folders[k] === parent);
        if (key.includes("/")) path.push(row("nested"));
        path.push(row(key));
        if (key.includes("/") && fault === "path") path[1].name = "wrong";
        if (key.includes("/") && fault === "short") path.splice(1, 1);
        if (key.includes("/") && fault === "missing") path.length = 0;
      }
      if (fault === "parent" && parent === db.folders.nested) entries[0].parent_folder_id = db.base;
      if (fault === "wrong-type" && parent === db.base) entries[0].media_type = 11;
      if (fault === "foreign-entry" && parent === db.base) entries[0].knowledge_base_id = "different";
      if (fault === "foreign-path") path[0].kb_id = "different";
      return page("knowledge_list", entries, { current_path: path });
    }
    const fresh = JSON.parse(readFileSync(state, "utf8"));
    let intent;
    let response;
    if (tool === "ima_create_notebook") {
      assert.equal(args.folder_name, fresh.name);
      intent = fresh.notebookAttempt;
      db.name = args.folder_name;
      db.book = book;
      response = { folder_id: book };
    } else if (tool === "ima_create_knowledge_base") {
      assert.equal(args.name, fresh.name);
      intent = fresh.baseAttempt;
      db.name = args.name;
      db.base = base;
      response = { knowledge_base_id: base, ...db.baseReceipt };
    } else {
      assert.equal(args.knowledge_base_id, base);
      if (args.name === "level-2") assert.equal(args.folder_id, db.folders.nested);
      else assert.equal(args.folder_id, undefined);
      const key = args.folder_id ? "nested/" + args.name : args.name;
      intent = fresh.folderAttempts[key];
      db.folders[key] = folders[key];
      response = { folder_id: db.folders[key] };
    }
    assert.ok(intent.at && intent.code === "pending" && intent.id === undefined);
    if (db.rejection) return result(db.rejection, true);
    if (fault === "reject")
      return result(
        {
          error: { code: "synthetic-private", message: "synthetic-sensitive" },
        },
        true,
      );
    writeFileSync(cloud, JSON.stringify(db));
    if (fault === "lost") return result({ status: "unknown", candidate_id: response.folder_id });
    if (fault === "race") return result({ status: "verified", created: false, ...response });
    if (fault === "delayed")
      return result({
        status: "accepted_unverified",
        receipt_id: response.folder_id,
      });
    if (fault === "contradiction") response.folder_id = "synthetic-wrong";
    return result({ status: "verified", created: true, ...response });
  }
  serveStdio(() => {
    const mcp = new McpServer({ name: "synthetic", version: "1.0.0" });
    for (const tool of names)
      mcp.registerTool(
        tool,
        {
          inputSchema: schema[tool],
          annotations: { readOnlyHint: !tool.startsWith("ima_create_") },
        },
        (args) => respond(tool, args),
      );
    return mcp;
  });
}

async function sandbox(t, db, state) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima setup 隔离 "));
  const modules = join(root, "node_modules");
  await symlink(resolve(import.meta.dirname, "../node_modules"), modules, "junction");
  t.after(async () => {
    await unlink(modules);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const scripts = join(root, "scripts");
  await mkdir(scripts);
  for (const file of ["setup.mjs", "live-checks.mjs"])
    await copyFile(resolve(import.meta.dirname, "../scripts", file), join(scripts, file));
  const entry = join(scripts, "setup.mjs");
  const bin = join(root, fixture);
  await copyFile(import.meta.filename, bin);
  const env = {
    IMA_LIVE_CLI: bin,
    IMA_OPENAPI_CLIENTID: " synthetic-client ",
    IMA_OPENAPI_APIKEY: "synthetic-key",
    IMA_LIVE_WRITE: "true",
    IMA_ALLOWED_BASE_IDS: "unrelated",
    IMA_ENABLE_MANAGEMENT: "true",
    IMA_ALLOW_CREATE_BASE: "true",
    IMA_READ_ONLY: "false",
    IMA_UPLOAD_ROOT: "unrelated",
    IMA_ALLOW_REMOTE: "true",
  };
  if (process.platform === "win32") env.SYSTEMROOT = process.env.SYSTEMROOT;
  const setCloud = (value) => writeFile(join(root, "cloud.json"), JSON.stringify({ folders: {}, ...value }));
  await setCloud(db);
  const dir = join(root, ".tmp", "round2", "private");
  const file = join(dir, "state.json");
  if (state) {
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify(state));
  }
  const { verifiedScope } = await import(pathToFileURL(entry).href);
  async function run(overrides = {}) {
    const child = spawn(process.execPath, [entry], {
      cwd: root,
      env: { ...env, ...overrides },
      windowsHide: true,
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (bytes) => {
        output += bytes;
      });
    const code = await new Promise((done, reject) => {
      child.once("error", reject);
      child.once("close", done);
    });
    assert.doesNotMatch(output, /synthetic|unrelated|ima-link-test|state\.json|[a-f0-9]{64}/i);
    return { code, ...JSON.parse(output) };
  }
  const logs = async () =>
    (await readFile(join(root, "log.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  return {
    run,
    file,
    dir,
    logs,
    setCloud,
    scope: () => verifiedScope(env),
    state: async () => JSON.parse(await readFile(file, "utf8")),
    writes: async () => (await logs()).filter((r) => r.tool?.startsWith("ima_create_")),
  };
}

if (basename(import.meta.filename) === fixture) server();
else {
  test("setup 仅在隔离环境显式开启写权限时启动，读取入口不初始化状态", async (t) => {
    const box = await sandbox(t);
    for (const env of [
      { IMA_LIVE_WRITE: "1" },
      { CI: "true" },
      { NODE_TEST_CONTEXT: "child" },
      { IMA_OPENAPI_APIKEY: "" },
    ])
      assert.notEqual((await box.run(env)).code, 0);
    await assert.rejects(box.scope());
    await assert.rejects(box.state(), { code: "ENOENT" });
    await assert.rejects(box.logs(), { code: "ENOENT" });
  });

  for (const collision of ["collision", "baseCollision", "none"]) {
    test("setup 初始化、跨页核对、幂等恢复与会话隔离 " + collision, async (t) => {
      const box = await sandbox(t, { [collision]: true, paginate: true });
      assert.deepEqual(await box.run(), {
        code: 0,
        status: "verified",
        notebooks: 1,
        bases: 1,
        folders: 8,
      });
      const state = await box.state();
      assert.equal(state.account, account);
      assert.equal(state.book, book);
      assert.equal(state.base, base);
      assert.deepEqual(state.folders, folders);
      if (collision === "none") assert.equal(state.name, name);
      else assert.match(state.name, /^ima-link-test-[a-f0-9]{10}$/);
      assert.equal(state.notebookAttempt.id, book);
      assert.equal(state.baseAttempt.id, base);
      for (const key of keys) assert.equal(state.folderAttempts[key].id, folders[key]);
      assert.equal((await box.run()).code, 0);
      assert.deepEqual(await box.scope(), state);
      const writes = await box.writes();
      assert.equal(writes.length, 10);
      assert.equal(writes[0].args.folder_name, state.name);
      assert.equal(writes[1].args.name, state.name);
      const events = await box.logs();
      const sessions = events.filter((e) => e.session);
      assert.deepEqual(
        sessions.map((s) => [s.read, s.manage, s.allow, s.create]),
        [
          ["true", "false", "", "false"],
          ["false", "true", "", "true"],
          ["false", "true", base, "false"],
          ["true", "false", "", "false"],
          ["true", "false", "", "false"],
        ],
      );
      assert.ok(sessions.every((s) => !s.upload && !s.remote));
      assert.ok(events.findIndex((e) => e.tool === "ima_get_knowledge_bases") < events.indexOf(sessions[2]));
    });
  }

  test("已有私有状态保留扩展字段，凭回执 ID 回读恢复，忽略无关进程权限", async (t) => {
    const state = structuredClone({
      ...full,
      other: { preserved: 1 },
      folderAttempts: {},
    });
    delete state.folders.images;
    state.folderAttempts.images = { at: 42, code: 0, id: folders.images };
    const box = await sandbox(t, full, state);
    await assert.rejects(box.scope(), /SETUP_REQUIRED/);
    assert.equal((await box.run()).code, 0);
    assert.deepEqual(await box.scope(), { ...state, folders });
    assert.deepEqual(await box.writes(), []);
    assert.ok((await box.logs()).filter((e) => e.session).every((s) => s.read === "true"));
  });

  test("仅有写入意图而无稳定 ID 时，即使未查到同名资源也不重放", async (t) => {
    const state = {
      account,
      name,
      notebookAttempt: { at: 1, code: "pending" },
    };
    const box = await sandbox(t, {}, state);
    assert.equal((await box.run()).reason, "RECONCILE_REQUIRED");
    assert.deepEqual(await box.state(), state);
    assert.deepEqual(await box.writes(), []);
    assert.ok((await box.logs()).filter((e) => e.session).every((s) => s.read === "true"));
  });

  test("补建缺失目录前先验证已有路径，有冲突则不开写入会话", async (t) => {
    const state = structuredClone(full);
    delete state.folders.documents;
    const box = await sandbox(t, { ...state, fault: "path" }, state);
    assert.equal((await box.run()).reason, "INVALID_FOLDER_PATH");
    assert.deepEqual(await box.writes(), []);
    assert.ok((await box.logs()).filter((e) => e.session).every((s) => !s.allow));
  });

  test("不匹配账号、状态文件硬链接或其他进程正在准备时拒绝访问", async (t) => {
    const box = await sandbox(t, full, full);
    assert.equal((await box.run({ IMA_OPENAPI_CLIENTID: "different" })).reason, "ACCOUNT_MISMATCH");
    const lock = join(box.dir, "setup.lock");
    await mkdir(join(lock, process.pid + "-0011223344556677"), {
      recursive: true,
    });
    assert.equal((await box.run()).reason, "SETUP_BUSY");
    await link(box.file, join(box.dir, "unsafe"));
    await assert.rejects(box.scope(), /UNSAFE_STATE_FILE/);
    await assert.rejects(box.logs(), { code: "ENOENT" });
  });

  test("身份、可见性、可添加权限或详情不符时，拒绝授权任何目录", async (t) => {
    const box = await sandbox(t, full, { ...full, folders: {} });
    for (const diff of [
      { book: "changed" },
      { base: "changed" },
      { fault: "duplicate" },
      { fault: "no-access" },
      { privacy: { role_type: "成员" } },
      { privacy: { member_count: "2" } },
      { privacy: { base_type: "共享知识库" } },
      { privacy: { member_count: null } },
      { detail: { is_shared: true } },
      { detail: { name: "changed" } },
      { detail: { id: "changed" } },
    ]) {
      await box.setCloud({ ...full, ...diff });
      assert.notEqual((await box.run()).code, 0);
    }
    assert.ok((await box.logs()).filter((e) => e.session).every((s) => s.read === "true" && !s.allow));
  });

  test("只读核验拒绝游标循环、目录 ID 替换、错误父子关系和不完整路径", async (t) => {
    const box = await sandbox(t, full, full);
    for (const fault of ["loop", "path", "short", "missing", "parent", "wrong-type"]) {
      await box.setCloud({ ...full, fault });
      await assert.rejects(box.scope(), /CURSOR_CYCLE|INVALID_FOLDER/);
    }
    await box.setCloud({ ...full, folders: { ...folders, audio: "changed" } });
    await assert.rejects(box.scope(), /IDENTITY_CONFLICT/);
    assert.deepEqual(await box.state(), full);
    assert.deepEqual(await box.writes(), []);
  });

  test("自建笔记本只接受投影后的数值 0，缺失或其他类型均不得作为写入目标", async (t) => {
    const box = await sandbox(t, full, full);
    for (const folder_type of [1, 2, "0", "1", false, null, [0]]) {
      await box.setCloud({ ...full, notebook: { folder_type } });
      await assert.rejects(box.scope(), /IDENTITY_CONFLICT/);
    }
    await box.setCloud({ ...full, fault: "missing-type" });
    assert.equal((await box.run(retry)).reason, "IDENTITY_CONFLICT");
    await box.setCloud({
      ...full,
      notebook: { folder_type: 0, parent_folder_id: "" },
    });
    assert.equal((await box.scope()).book, book);
    assert.deepEqual(await box.writes(), []);
  });

  test("搜索、可添加、详情三路均检查个人库类型和隐私，不接受冲突或非标量值", async (t) => {
    const box = await sandbox(t, full, full);
    await box.setCloud({
      ...full,
      privacy: { type: 1001, member_count: 1, is_personal: true },
      addable: { type: "1001", is_shared: false },
      detail: {
        type: "KBT_MINE_KB",
        is_public: false,
        knowledge_base_id: base,
        kb_id: base,
        kb_name: name,
      },
    });
    assert.equal((await box.scope()).base, base);
    for (const [source, evidence] of [
      ["privacy", { type: 1002 }],
      ["addable", { type: "1004" }],
      ["detail", { type: "KBT_SHARED_KB" }],
      ["detail", { type: null }],
      ["privacy", { member_count: [1] }],
      ["addable", { is_shared: true }],
      ["detail", { is_shared: [false] }],
      ["privacy", { is_public: true }],
      ["addable", { is_public: "false" }],
      ["detail", { is_personal: false }],
      ["addable", { role_type: "成员" }],
      ["detail", { base_type: "共享知识库" }],
    ]) {
      await box.setCloud({ ...full, [source]: evidence });
      await assert.rejects(box.scope(), /PRIVATE_OWNER_REQUIRED/);
    }
    assert.ok((await box.logs()).every((e) => !e.session || e.read === "true"));
    assert.deepEqual(await box.writes(), []);
  });

  test("知识库别名、路径节点或目录条目身份冲突时拒绝授予目录写权限", async (t) => {
    const box = await sandbox(t, full, full);
    for (const diff of [
      { privacy: { kb_id: "different" } },
      { addable: { kb_name: "different" } },
      { detail: { knowledge_base_id: "different" } },
      { detail: { kb_id: [base] } },
      { fault: "foreign-entry" },
      { fault: "foreign-path" },
    ]) {
      await box.setCloud({ ...full, ...diff });
      assert.equal((await box.run(retry)).reason, "IDENTITY_CONFLICT");
    }
    assert.deepEqual(await box.writes(), []);
  });

  test("笔记本明确拒绝后仅显式恢复，先复查同名对象，成功后再次运行保持幂等", async (t) => {
    const rejection = {
      error: { code: "PERMISSION_DENIED", status: "failed" },
    };
    const box = await sandbox(t, { rejection });
    assert.deepEqual(await box.run(), {
      code: 1,
      status: "failed",
      reason: "PERMISSION_DENIED",
    });
    const before = await box.state();
    assert.equal(before.notebookAttempt.code, "PERMISSION_DENIED");
    await box.setCloud({});
    assert.equal((await box.run()).reason, "RECONCILE_REQUIRED");
    assert.equal((await box.run({ ...retry, IMA_LIVE_WRITE: "false" })).reason, "LIVE_WRITE_REQUIRED");
    await box.setCloud({ collision: true });
    assert.equal((await box.run(retry)).reason, "NAME_CONFLICT");
    assert.equal((await box.writes()).length, 1);
    assert.deepEqual(await box.state(), before);
    await box.setCloud({});
    assert.equal((await box.run(retry)).code, 0);
    assert.equal((await box.run(retry)).code, 0);
    assert.equal((await box.writes()).length, 11);
    assert.equal((await box.state()).notebookAttempt.id, book);
  });

  test("旧版明确拒绝可恢复建库，已有笔记本不重复创建", async (t) => {
    const baseAttempt = {
      code: "PERMISSION_DENIED",
      at: new Date().toISOString(),
    };
    const box = await sandbox(t, { book, name }, { account, name, book, baseAttempt });
    assert.equal((await box.run(retry)).code, 0);
    const writes = await box.writes();
    assert.equal(writes.length, 9);
    assert.equal(writes[0].tool, "ima_create_knowledge_base");
    assert.equal((await box.state()).baseAttempt.id, base);
  });

  test("建库回执包含共享冲突时，即使后续列表显示个人库也不授予写权限", async (t) => {
    const box = await sandbox(t, { book, name, baseReceipt: { is_shared: true } }, { account, name, book });
    assert.notEqual((await box.run()).code, 0);
    const state = await box.state();
    assert.equal(state.baseAttempt.code, "PRIVATE_OWNER_REQUIRED");
    assert.equal(state.base, undefined);
    assert.notEqual((await box.run(retry)).code, 0);
    assert.equal((await box.writes()).length, 1);
    assert.ok((await box.logs()).every((e) => !e.allow));
  });

  test("目录恢复前必须重新通过私人属性和路径校验，二次回执丢失后禁止继续恢复", async (t) => {
    const partial = structuredClone(full);
    delete partial.folders["nested/level-2"];
    const box = await sandbox(t, { ...partial, rejection: { error: { code: "AUTH_FAILED" } } }, partial);
    assert.equal((await box.run()).reason, "AUTH_FAILED");
    await box.setCloud({ ...partial, detail: { type: 1002 } });
    assert.equal((await box.run(retry)).reason, "PRIVATE_OWNER_REQUIRED");
    assert.equal((await box.writes()).length, 1);
    await box.setCloud({ ...partial, fault: "lost" });
    assert.notEqual((await box.run(retry)).code, 0);
    await box.setCloud(partial);
    assert.equal((await box.run(retry)).reason, "RECONCILE_REQUIRED");
    assert.equal((await box.writes()).length, 2);
  });

  test("显式恢复也不重放未知状态、矛盾拒绝、泛化错误或未决写入", async (t) => {
    const box = await sandbox(t, {}, { account, name });
    for (const rejection of [
      { error: { code: "PERMISSION_DENIED", status: "unknown" } },
      { error: { code: "PERMISSION_DENIED" }, receipt_id: book },
      { error: { code: "AUTH_FAILED", candidate_id: book } },
      { error: { code: "BUSINESS_ERROR", status: "failed" } },
      { error: { code: "WRITE_OUTCOME_UNKNOWN" } },
    ]) {
      await writeFile(box.file, JSON.stringify({ account, name }));
      await box.setCloud({ rejection });
      assert.notEqual((await box.run()).code, 0);
      await box.setCloud({});
      const count = (await box.writes()).length;
      assert.equal((await box.run(retry)).reason, "RECONCILE_REQUIRED");
      assert.equal((await box.writes()).length, count);
    }
  });

  for (const fault of ["lost", "race", "reject", "contradiction"]) {
    test("创建异常后只读回查，不接管同名对象，不重复写入 " + fault, async (t) => {
      const box = await sandbox(t, { fault });
      assert.notEqual((await box.run()).code, 0);
      const events = await box.logs();
      assert.equal(events.at(-1).tool, "ima_list_notebooks");
      const attempt = (await box.state()).notebookAttempt;
      assert.ok(attempt.at);
      if (fault !== "contradiction") assert.equal(attempt.id, undefined);
      assert.notEqual((await box.run()).code, 0);
      assert.equal((await box.writes()).length, 1);
      assert.equal((await box.state()).book, undefined);
    });
  }

  test("目录回执未完成验证时，只凭可信回执 ID 与独立路径回读恢复", async (t) => {
    const partial = { ...full, folders: { ...folders } };
    delete partial.folders["nested/level-2"];
    const box = await sandbox(t, { ...partial, fault: "delayed" }, partial);
    assert.equal((await box.run()).code, 0);
    assert.deepEqual((await box.scope()).folders, folders);
    assert.equal((await box.writes()).length, 1);
  });
}
