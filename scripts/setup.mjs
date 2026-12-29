// Only the command below may provision resources. Importing this file performs no I/O.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CheckError, check, failure, pages, safeCode, sha256, validId } from "./live-checks.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = join(root, ".tmp", "round2", "private");
const file = join(dir, "state.json");
const prefix = "ima-link-test";
const folders = [
  "documents",
  "images",
  "audio",
  "websites",
  "notes",
  "recordings",
  "nested",
  "nested/level-2",
];
const reads = [
  "list_notebooks",
  "search_knowledge_bases",
  "list_addable_bases",
  "get_knowledge_bases",
  "list_knowledge",
];
const nonce = () => randomBytes(8).toString("hex");
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
// Only definitive denials may be retried on a separate, explicitly opted-in run.
// Generic business/HTTP errors can hide duplicate names or a lost receipt.
const rejected = new Set([
  "PERMISSION_DENIED",
  "AUTH_FAILED",
  "NOT_CONFIGURED",
  "READ_ONLY",
  "INVALID_INPUT",
  "RATE_LIMITED",
]);

function needsCreate(log, id, attempt) {
  if (!log.write || id !== undefined) return false;
  if (attempt === undefined) return true;
  // Also accept the original journal's exact { at, code } rejection shape.
  return (
    log.retryRejected &&
    object(attempt) &&
    typeof attempt.at === "string" &&
    Number.isFinite(Date.parse(attempt.at)) &&
    rejected.has(attempt.code) &&
    Object.keys(attempt).every((key) => key === "at" || key === "code")
  );
}

async function stat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function directory(create) {
  let path = root;
  for (const name of [".tmp", "round2", "private"]) {
    path = join(path, name);
    if (create) {
      await mkdir(path, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
    check((await stat(path))?.isDirectory(), "UNSAFE_STATE_DIRECTORY");
  }
}

// Exclusive directory with a unique owner marker. Reap only a demonstrably
// dead owner. A racing process cannot remove another owner's non-empty lock.
async function acquire() {
  const lock = join(dir, "setup.lock");
  const token = process.pid + "-" + nonce();
  const candidate = join(dir, token);
  await mkdir(candidate, { mode: 0o700 });
  await mkdir(join(candidate, token), { mode: 0o700 });
  try {
    const previous = await stat(lock);
    if (previous) {
      check(previous.isDirectory(), "SETUP_BUSY");
      const names = await readdir(lock);
      check(names.length === 1 && /^[1-9]\d{0,9}-[a-f0-9]{16}$/.test(names[0]), "SETUP_BUSY");
      try {
        process.kill(Number(names[0].split("-")[0]), 0);
        throw new CheckError("SETUP_BUSY");
      } catch (error) {
        check(error.code === "ESRCH", "SETUP_BUSY");
      }
      await rmdir(join(lock, names[0]));
      await rmdir(lock);
    }
    await rename(candidate, lock);
  } catch {
    await rmdir(join(candidate, token));
    await rmdir(candidate);
    throw new CheckError("SETUP_BUSY");
  }
  return async () => {
    await rmdir(join(lock, token));
    await rmdir(lock);
  };
}

async function snapshot() {
  const info = await stat(file);
  if (!info) return undefined;
  check(info.isFile() && info.nlink === 1 && info.size <= 16 * 1024 * 1024, "UNSAFE_STATE_FILE");
  return readFile(file, "utf8");
}

async function journal(account, write) {
  let previous = await snapshot();
  check(previous !== undefined || write, "SETUP_REQUIRED", "missing");
  const state =
    previous === undefined ? { account, name: prefix } : JSON.parse(previous.replace(/^\uFEFF/, ""));
  check(object(state) && state.account === account, "ACCOUNT_MISMATCH");
  check(
    typeof state.name === "string" && /^ima-link-test(?:-[a-zA-Z0-9_-]{1,11})?$/.test(state.name),
    "INVALID_TEST_NAME",
  );
  if (state.folders === undefined) state.folders = {};
  if (state.folderAttempts === undefined) state.folderAttempts = {};
  check(object(state.folders) && object(state.folderAttempts), "INVALID_STATE");
  if (folders.some((key) => state.folders[key] || state.folderAttempts[key]))
    check(state.base || state.baseAttempt?.id, "INVALID_STATE");
  const unchanged = async () => check((await snapshot()) === previous, "STATE_CHANGED");
  async function save() {
    check(write, "READ_ONLY");
    const data = JSON.stringify(state, null, 2) + "\n";
    const temp = join(dir, nonce() + ".tmp");
    const handle = await open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await unchanged();
      await rename(temp, file);
      previous = data;
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  return { state, write, fresh: previous === undefined, save, unchanged };
}

// Never forward the parent process's tool list, roots or persistent allowlist.
async function session(env, tools, base, run) {
  const write = tools.some((name) => name.startsWith("create_"));
  check(!write || env.IMA_LIVE_WRITE === "true", "LIVE_WRITE_REQUIRED");
  const client = new Client({ name: "ima-link-setup", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [env.IMA_LIVE_CLI ? resolve(env.IMA_LIVE_CLI) : join(root, "dist", "cli.js")],
    env: {
      IMA_OPENAPI_CLIENTID: env.IMA_OPENAPI_CLIENTID,
      IMA_OPENAPI_APIKEY: env.IMA_OPENAPI_APIKEY,
      IMA_READ_ONLY: String(!write),
      IMA_ENABLE_MANAGEMENT: String(write),
      IMA_ALLOW_CREATE_BASE: String(tools.includes("create_knowledge_base")),
      IMA_ALLOWED_BASE_IDS: base ?? "",
      IMA_TOOLS: tools.map((name) => "ima_" + name).join(","),
    },
    stderr: "ignore",
  });
  try {
    await client.connect(transport);
    const list = await client.listTools();
    check(
      !list.nextCursor &&
        list.tools.length === tools.length &&
        tools.every((name) =>
          list.tools.some((t) => t.name === "ima_" + name && t.annotations?.readOnlyHint === !write),
        ),
      "TOOL_SCOPE_MISMATCH",
    );
    return await run(async (tool, args) => {
      check(tools.includes(tool), "TOOL_SCOPE_MISMATCH");
      const response = await client.callTool({ name: "ima_" + tool, arguments: args }, { timeout: 60000 });
      const data = response.structuredContent;
      if (response.isError || !object(data) || data.error) {
        const error = data?.error;
        const code = safeCode(error?.code);
        if (write && rejected.has(code)) {
          // A denial alongside a candidate, receipt or conflicting status is ambiguous.
          check(
            response.isError === true &&
              Object.keys(data).length === 1 &&
              [undefined, "failed"].includes(error.status) &&
              Object.keys(error).every((key) => ["code", "message", "status"].includes(key)),
            "INVALID_RECEIPT",
          );
        }
        throw new CheckError(code);
      }
      return data;
    });
  } finally {
    await client.close();
  }
}

const books = (read) => pages(read, "list_notebooks", { limit: 20 }, "note_folder_infos", "0");
const visible = (read, name) =>
  pages(read, "search_knowledge_bases", { query: name, limit: 20 }, "info_list");
const addable = (read) => pages(read, "list_addable_bases", { limit: 50 }, "addable_knowledge_base_list");

function match(items, field, id, name) {
  const rows = items.filter(
    (row) =>
      row.name === name ||
      (id && row[field] === id) ||
      (field === "id" && (row.kb_name === name || (id && [row.kb_id, row.knowledge_base_id].includes(id)))),
  );
  if (!id) {
    check(!rows.length, "NAME_CONFLICT");
    return;
  }
  check(rows.length === 1 && rows[0][field] === id && rows[0].name === name, "IDENTITY_CONFLICT");
  return rows[0];
}

async function notebook(read, name, id) {
  const row = match(await books(read), "folder_id", id, name);
  if (row)
    check(row.folder_type === 0 && [undefined, ""].includes(row.parent_folder_id), "IDENTITY_CONFLICT");
}

// Search provides positive ownership evidence. No other view or creation
// receipt may contradict it, including through a different ID/name alias.
function checkPrivateEvidence(item, name, id) {
  check(
    [item.id, item.knowledge_base_id, item.kb_id].every((value) => value === undefined || value === id) &&
      [item.name, item.kb_name].every((value) => value === undefined || value === name),
    "IDENTITY_CONFLICT",
  );
  check(
    [undefined, 1001, "1001", "KBT_MINE_KB"].includes(item.type) &&
      [undefined, false].includes(item.is_shared) &&
      [undefined, false].includes(item.is_public) &&
      [undefined, true].includes(item.is_personal) &&
      [undefined, "个人知识库"].includes(item.base_type) &&
      [undefined, "创建者"].includes(item.role_type) &&
      [undefined, 1, "1"].includes(item.member_count),
    "PRIVATE_OWNER_REQUIRED",
  );
}

async function privateBase(read, name, id) {
  const meta = match(await visible(read, name), "id", id, name);
  const allowed = match(await addable(read), "id", id, name);
  if (!id) return;
  check(
    meta.base_type === "个人知识库" && meta.role_type === "创建者" && [1, "1"].includes(meta.member_count),
    "PRIVATE_OWNER_REQUIRED",
  );
  const details = await read("get_knowledge_bases", { ids: [id] });
  check(
    Array.isArray(details.infos) &&
      details.infos.length === 1 &&
      Array.isArray(details.missing_ids) &&
      details.missing_ids.length === 0,
    "IDENTITY_CONFLICT",
  );
  const detail = match(details.infos, "id", id, name);
  for (const item of [meta, allowed, detail]) checkPrivateEvidence(item, name, id);
}

function folderRow(row, parent, breadcrumb = false) {
  check(
    row.kind === "folder" &&
      (row.media_type === undefined || row.media_type === 99) &&
      ((breadcrumb && row.parent_folder_id === undefined) ||
        (parent ? row.parent_folder_id === parent : [undefined, ""].includes(row.parent_folder_id))),
    "INVALID_FOLDER_PARENT",
  );
}

async function children(read, state, path, pathOnly = false) {
  const expected = [{ id: state.base, name: state.name }];
  if (path) {
    let key = "";
    for (const name of path.split("/")) {
      key = key ? key + "/" + name : name;
      expected.push({ id: state.folders[key], name });
    }
  }
  const target = {
    knowledge_base_id: state.base,
    folder_id: path ? state.folders[path] : undefined,
  };
  async function checkedPage(tool, args) {
    const page = await read(tool, args);
    const rows = page.current_path;
    check(Array.isArray(rows) && rows.length === expected.length, "INVALID_FOLDER_PATH");
    check(Array.isArray(page.knowledge_list), "INVALID_PAGE");
    for (const item of [page, ...rows, ...page.knowledge_list]) {
      check(
        [undefined, state.base].includes(item.knowledge_base_id) &&
          [undefined, state.base].includes(item.kb_id),
        "IDENTITY_CONFLICT",
      );
    }
    for (const [index, row] of rows.entries()) {
      folderRow(row, expected[index - 1]?.id, true);
      check(row.folder_id === expected[index].id && row.name === expected[index].name, "INVALID_FOLDER_PATH");
    }
    return page;
  }
  // Leaf contents are outside the setup task. Only request the smallest page
  // needed for the server's breadcrumb, irrespective of the number of files.
  if (pathOnly) {
    await checkedPage("list_knowledge", { ...target, cursor: "", limit: 1 });
    return;
  }
  return pages(checkedPage, "list_knowledge", { ...target, limit: 50 }, "knowledge_list");
}

// The journal records the intent before any non-idempotent RPC. A unique
// name alone cannot bind an object, even after an interrupted call.
async function ensure(log, create, { owner, key, attempts, slot, tool, args, lookup }) {
  const attempt = attempts[slot];
  const id = owner[key] ?? attempt?.id;
  check(attempt === undefined || object(attempt), "INVALID_ATTEMPT");
  check(id == null || validId(id), "INVALID_RESOURCE_ID");
  if (attempt?.id != null) check(attempt.id === id, "IDENTITY_CONFLICT");
  await lookup(id);
  if (owner[key]) return;
  check(log.write, "SETUP_REQUIRED", "missing");
  if (attempt && !needsCreate(log, owner[key], attempt)) {
    check(id, "RECONCILE_REQUIRED", "unverified");
    owner[key] = id;
    await log.save();
    return;
  }
  check(create, "SETUP_REQUIRED", "missing");
  const intent = { at: new Date().toISOString(), code: "pending" };
  attempts[slot] = intent;
  await log.save();
  try {
    const receipt = await create(tool, args);
    check(receipt.created === undefined || receipt.created === true, "NAME_CONFLICT");
    const pending = receipt.status === "accepted_unverified";
    const issued = pending
      ? receipt.receipt_id
      : tool === "create_knowledge_base"
        ? receipt.knowledge_base_id
        : receipt.folder_id;
    check((pending || receipt.status === "verified") && validId(issued), "INVALID_RECEIPT");
    if (tool === "create_knowledge_base") checkPrivateEvidence(receipt, args.name, issued);
    intent.id = issued;
    intent.code = receipt.status;
  } catch (error) {
    intent.code = error instanceof CheckError ? error.message : "TRANSPORT_FAILED";
    await log.save();
    // Re-list on any failure, including a lost reply. Never adopt a name match.
    await lookup(undefined);
    throw new CheckError(intent.code, rejected.has(intent.code) ? "failed" : "unverified");
  }
  await log.save();
  await lookup(intent.id);
  owner[key] = intent.id;
  await log.save();
}

async function prepare(env, write) {
  check(!env.CI && !env.GITHUB_ACTIONS && !env.NODE_TEST_CONTEXT, "ISOLATED_RUN_REQUIRED");
  check(!write || env.IMA_LIVE_WRITE === "true", "LIVE_WRITE_REQUIRED");
  check(
    env.IMA_OPENAPI_CLIENTID?.trim() && env.IMA_OPENAPI_APIKEY?.trim(),
    "CREDENTIALS_REQUIRED",
    "missing",
  );
  await directory(write);
  const release = write ? await acquire() : undefined;
  try {
    const log = await journal(sha256(env.IMA_OPENAPI_CLIENTID.trim()), write);
    log.retryRejected = write && env.IMA_LIVE_RETRY_REJECTED === "true";
    const { state } = log;
    return await session(env, reads, undefined, async (read) => {
      if (log.fresh) {
        const known = [...(await books(read)), ...(await addable(read)), ...(await visible(read, prefix))];
        // The base name is limited to 25 characters.
        if (known.some((row) => row.name === prefix))
          state.name = prefix + "-" + randomBytes(5).toString("hex");
        await log.save();
      }
      const { name } = state;
      const resources = [
        {
          owner: state,
          key: "book",
          attempts: state,
          slot: "notebookAttempt",
          tool: "create_notebook",
          args: { folder_name: name },
          lookup: (id) => notebook(read, name, id),
        },
        {
          owner: state,
          key: "base",
          attempts: state,
          slot: "baseAttempt",
          tool: "create_knowledge_base",
          args: {
            name,
            description: "Private integration testing for ima-link",
          },
          lookup: (id) => privateBase(read, name, id),
        },
      ];
      const missing = resources.filter((r) => needsCreate(log, state[r.key], state[r.slot]));
      for (const resource of resources)
        if (!missing.includes(resource)) await ensure(log, undefined, resource);
      if (missing.length) {
        await session(
          env,
          missing.map((r) => r.tool),
          undefined,
          async (create) => {
            for (const resource of missing) await ensure(log, create, resource);
          },
        );
      }
      const ids = new Set([state.base]);
      const absent = folders.filter((key) => needsCreate(log, state.folders[key], state.folderAttempts[key]));
      async function tree(keys, create) {
        const siblings = new Map();
        for (const key of keys) {
          const parts = key.split("/");
          const child = parts.pop();
          const parent = parts.join("/");
          const folder_id = parent ? state.folders[parent] : undefined;
          check(!parent || validId(folder_id), "INVALID_FOLDER_PARENT");
          await ensure(log, create, {
            owner: state.folders,
            key,
            attempts: state.folderAttempts,
            slot: key,
            tool: "create_folder",
            args: { knowledge_base_id: state.base, name: child, folder_id },
            lookup: async (id) => {
              // Reuse a parent listing only during the read-only phase.
              const rows = siblings.get(parent) ?? (await children(read, state, parent));
              if (!create) siblings.set(parent, rows);
              check(!rows.some((r) => r.kind !== "folder" && r.title === child), "NAME_CONFLICT");
              const item = match(
                rows.filter((r) => r.kind === "folder"),
                "folder_id",
                id,
                child,
              );
              if (!id) return;
              check(!ids.has(id), "IDENTITY_CONFLICT");
              folderRow(item, folder_id ?? state.base);
              await children(read, { ...state, folders: { ...state.folders, [key]: id } }, key, true);
              ids.add(id);
            },
          });
        }
      }
      await tree(folders.filter((key) => !absent.includes(key)));
      if (absent.length) await session(env, ["create_folder"], state.base, (create) => tree(absent, create));
      await log.unchanged();
      return state;
    });
  } finally {
    await release?.();
  }
}

// Never provision or persist anything on behalf of a downstream live test.
export async function verifiedScope(env = process.env) {
  try {
    return await prepare(env, false);
  } catch (error) {
    throw new CheckError(failure(error).reason);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await prepare(process.env, true);
    console.log(
      JSON.stringify({
        status: "verified",
        notebooks: 1,
        bases: 1,
        folders: folders.length,
      }),
    );
  } catch (error) {
    const result = failure(error);
    console.log(JSON.stringify(result));
    process.exitCode = result.status === "failed" ? 1 : 2;
  }
}
