import * as z from "zod";
import { findPage, id, identifier, page, records, string, tool } from "./fields.js";
import { type Api, Failure, type Fields, invalid, record } from "./http.js";
import { directory } from "./knowledge.js";

const validId = id.refine((value) => !/\p{Cs}/u.test(value));
const label = (max: number) =>
  z
    .string()
    .min(1)
    .refine(
      (s) => s.length <= 2 * max && s === s.trim() && !/[\p{Cc}\p{Cs}]/u.test(s) && [...s].length <= max,
    );
const recovery = "只读核对名称、稳定 ID、权限和路径。请勿自动重试创建。";

function conflict(): never {
  throw new Failure("IDENTITY_CONFLICT", "同名对象不唯一，或名称、ID、目录路径相互矛盾。");
}
function denied(): never {
  throw new Failure("BASE_NOT_ALLOWED", "未确认知识库属于当前账号、仅本人可见且可添加。");
}
function identity(item: Fields) {
  const key = identifier(item.id ?? item.kb_id);
  const name = string(item.name ?? item.kb_name);
  if (!name.trim() || !validId.safeParse(key).success) invalid();
  if (
    [item.id, item.kb_id, item.knowledge_base_id].some((v) => v !== undefined && v !== key) ||
    [item.name, item.kb_name].some((v) => v !== undefined && v !== name)
  )
    conflict();
  return { key, name };
}

// Search carries ownership and visibility. The other views must not contradict it.
function privateEvidence(item: Fields, required = false) {
  if (
    ((required || item.base_type !== undefined) && item.base_type !== "个人知识库") ||
    ((required || item.role_type !== undefined) && item.role_type !== "创建者") ||
    ((required || item.member_count !== undefined) && item.member_count !== "1" && item.member_count !== 1) ||
    (item.is_personal !== undefined && item.is_personal !== true) ||
    (item.is_shared !== undefined && item.is_shared !== false) ||
    (item.is_public !== undefined && item.is_public !== false) ||
    (item.type !== undefined && item.type !== "KBT_MINE_KB" && item.type !== 1001 && item.type !== "1001")
  )
    denied();
}

async function detail(api: Api, key: string) {
  const { infos } = await api.post("get_knowledge_base", { ids: [key] });
  const map = record(infos);
  if (!Object.hasOwn(map, key)) denied();
  const item = record(map[key]);
  const actual = identity(item);
  if (actual.key !== key) conflict();
  privateEvidence(item);
  return actual.name;
}

// Scan through the last page, including after a match. A partial scan cannot
// establish either absence or uniqueness. Never fall back to fuzzy matching.
async function privateByName(api: Api, name: string, expected?: string, description?: string) {
  async function lookup(search: boolean) {
    let found: string | undefined;
    const seen = new Set<string>();
    await findPage(
      async (cursor) => {
        const data = search
          ? await api.post("search_knowledge_base", { query: name, cursor, limit: 20 })
          : await api.post("get_addable_knowledge_base_list", { cursor, limit: 50 });
        for (const item of records(search ? data.info_list : data.addable_knowledge_base_list)) {
          const actual = identity(item);
          if (seen.has(actual.key) || (actual.key === expected && actual.name !== name)) conflict();
          seen.add(actual.key);
          if (actual.name !== name) continue;
          if (found || (expected && actual.key !== expected)) conflict();
          if (description !== undefined && item.description !== undefined && item.description !== description)
            conflict();
          privateEvidence(item, search);
          found = actual.key;
        }
        return page(data, cursor);
      },
      () => false,
    );
    return found;
  }
  const visible = await lookup(true);
  const addable = await lookup(false);
  if (visible && addable && visible !== addable) conflict();
  if (visible !== addable || (expected && !visible)) denied();
  return visible;
}

// Read-only by design. Newly created bases are not on the local allow-list yet.
export async function verifyPrivate(api: Api, knowledge_base_id: string): Promise<{ name: string }> {
  if (!validId.safeParse(knowledge_base_id).success) throw new Failure("INVALID_INPUT", "知识库 ID 无效。");
  const name = await detail(api, knowledge_base_id);
  await privateByName(api, name, knowledge_base_id);
  return { name };
}

async function notebook(api: Api, folder_name: string) {
  let found: string | undefined;
  const seen = new Set<string>();
  await findPage(
    async (next) => {
      const cursor = next || "0";
      const data = await api.post("list_notebook", { cursor, limit: 20 });
      for (const item of records(data.note_folder_infos)) {
        const key = identifier(item.folder_id);
        if (seen.has(key)) conflict();
        seen.add(key);
        if (string(item.name) !== folder_name) continue;
        if (
          found ||
          !validId.safeParse(key).success ||
          key === "0" ||
          (item.folder_type !== 0 && item.folder_type !== "0") ||
          (item.parent_folder_id !== undefined && item.parent_folder_id !== "")
        )
          conflict();
        found = key;
      }
      return page(data, cursor);
    },
    () => false,
  );
  return { found, body: { folder_name } };
}

type Listing = Awaited<ReturnType<typeof directory>>;
function pathOf(list: Listing, base: string, name: string, last: string) {
  const path = list.current_path;
  if (
    !path ||
    path[0]?.folder_id !== base ||
    path[0].name !== name ||
    path.at(-1)?.folder_id !== last ||
    new Set(path.map((p) => p.folder_id)).size !== path.length ||
    path.some(
      (p, i) => !validId.safeParse(p.folder_id).success || p.parent_folder_id !== path[i - 1]?.folder_id,
    )
  )
    conflict();
  return path.map((p) => ({ id: p.folder_id, name: p.name }));
}

type Folder = { knowledge_base_id: string; name: string; folder_id?: string };
async function folder(api: Api, { knowledge_base_id, folder_id, name }: Folder) {
  if (!api.cfg.allowed.has(knowledge_base_id)) denied();
  const { name: kb_name } = await verifyPrivate(api, knowledge_base_id);
  const parent = folder_id ?? knowledge_base_id;
  let path: ReturnType<typeof pathOf> = [];
  let found: string | undefined;
  const seen = new Set<string>();
  await findPage(
    async (cursor) => {
      const result = await directory(api, { knowledge_base_id, folder_id, cursor, limit: 50 });
      const here = pathOf(result, knowledge_base_id, kb_name, parent);
      if (path.length && JSON.stringify(path) !== JSON.stringify(here)) conflict();
      path = here;
      for (const item of result.knowledge_list) {
        if (item.kind === "folder") {
          if (seen.has(item.folder_id)) conflict();
          seen.add(item.folder_id);
        }
        if ((item.kind === "folder" ? item.name : item.title) !== name) continue;
        if (
          found ||
          item.kind !== "folder" ||
          item.parent_folder_id !== parent ||
          !validId.safeParse(item.folder_id).success ||
          path.some((p) => p.id === item.folder_id)
        )
          conflict();
        found = item.folder_id;
      }
      return result;
    },
    () => false,
  );
  if (found) {
    const child = await directory(api, { knowledge_base_id, folder_id: found, cursor: "", limit: 1 });
    const actual = pathOf(child, knowledge_base_id, kb_name, found);
    if (JSON.stringify(actual) !== JSON.stringify([...path, { id: found, name }])) conflict();
  }
  const body = {
    knowledge_base_id,
    kb_name,
    name,
    ...(folder_id ? { folder_id, folder_name: path.at(-1)?.name } : {}),
  };
  return { found, body, path };
}

type Operation = "add_notebook" | "create_knowledge_base" | "create_folder";
type Snapshot = { found?: string; body: Fields; path?: ReturnType<typeof pathOf> };
type Attempt = { path?: Snapshot["path"]; receiptId?: string; reason?: string };
// Api instances are per request. The configuration is shared by the requests
// of one server. Keep unresolved submissions fenced even across later calls.
const guards = new WeakMap<Api["cfg"], { active: Set<string>; pending: Map<string, Attempt> }>();

function receiptId(operation: Operation, receipt: Fields, body: Fields) {
  const raw =
    operation === "add_notebook"
      ? receipt.folder_id
      : operation === "create_folder"
        ? receipt.media_id
        : receipt.id;
  const expected =
    operation === "create_folder"
      ? { ...body, parent_folder_id: body.folder_id ?? body.knowledge_base_id, media_type: 99 }
      : body;
  for (const [key, value] of Object.entries(expected)) {
    if (receipt[key] !== undefined && receipt[key] !== value) conflict();
  }
  if (operation === "create_knowledge_base") {
    privateEvidence(receipt);
    if ([receipt.kb_id, receipt.knowledge_base_id].some((v) => v !== undefined && v !== raw)) conflict();
    if (receipt.kb_name !== undefined && receipt.kb_name !== body.name) conflict();
  }
  if (operation === "add_notebook" && receipt.name !== undefined && receipt.name !== body.folder_name)
    conflict();
  if (
    operation === "create_folder" &&
    (raw === body.knowledge_base_id ||
      (raw === body.folder_id && raw !== undefined) ||
      (receipt.title !== undefined && receipt.title !== body.name))
  )
    conflict();
  const result = validId.safeParse(raw);
  return result.success ? result.data : undefined;
}

async function ensure(
  api: Api,
  operation: Operation,
  key: string[],
  read: () => Promise<Snapshot>,
): Promise<Fields> {
  const base = operation === "create_knowledge_base";
  if (!api.cfg.manage || (base && !api.cfg.createBase))
    throw new Failure("MANAGEMENT_DISABLED", "启动时未授权此管理操作。");
  const token = JSON.stringify([operation, ...key]);
  const guard = guards.get(api.cfg) ?? { active: new Set<string>(), pending: new Map<string, Attempt>() };
  guards.set(api.cfg, guard);
  if (guard.active.has(token)) throw new Failure("BUSY", "同一目标正在核对或创建，请稍后只读核对。");
  guard.active.add(token);
  const resultKey = base ? "knowledge_base_id" : "folder_id";
  const verified = (value: string, created: boolean) => ({ status: "verified", [resultKey]: value, created });
  try {
    let attempt = guard.pending.get(token);
    if (!attempt) {
      const before = await read();
      if (before.found) return verified(before.found, false);
      if (guard.pending.size >= 128) throw new Failure("BUSY", "待核对创建结果过多。");
      attempt = { path: before.path };
      guard.pending.set(token, attempt);
      try {
        const receipt = await api.post(operation, before.body);
        attempt.receiptId = receiptId(operation, receipt, before.body);
        if (!attempt.receiptId) attempt.reason = "MISSING_RECEIPT_ID";
      } catch (error) {
        if (
          error instanceof Failure &&
          error.code === "BUSINESS_ERROR" &&
          error.details.upstream_code === 210030 &&
          operation === "add_notebook"
        ) {
          attempt.reason = "DUPLICATE_NAME";
        } else if (
          error instanceof Failure &&
          ["IDENTITY_CONFLICT", "BASE_NOT_ALLOWED", "WRITE_OUTCOME_UNKNOWN"].includes(error.code)
        ) {
          attempt.reason = error.code;
        } else {
          guard.pending.delete(token);
          if (error instanceof Failure)
            throw new Failure(error.code, error.message, { ...error.details, status: "failed" });
          throw error;
        }
      }
    }
    const { path, receiptId: expected, reason } = attempt;
    const unknown = reason === "WRITE_OUTCOME_UNKNOWN";
    const duplicate = reason === "DUPLICATE_NAME";
    const result = {
      status: unknown ? "unknown" : duplicate ? "failed" : "accepted_unverified",
      reason_code: reason ?? "NOT_VISIBLE",
      recovery,
      ...(expected ? { receipt_id: expected } : {}),
    };
    try {
      const after = await read();
      if (
        reason === "IDENTITY_CONFLICT" ||
        reason === "BASE_NOT_ALLOWED" ||
        JSON.stringify(path) !== JSON.stringify(after.path) ||
        (expected && after.found && expected !== after.found)
      )
        conflict();
      if (!after.found) return result;
      // A name match after a lost receipt is not proof of creation.
      if (!expected && !duplicate) return { ...result, candidate_id: after.found };
      guard.pending.delete(token);
      return verified(after.found, !duplicate);
    } catch (error) {
      const code = error instanceof Failure ? error.code : "READ_FAILED";
      const mismatch = code === "IDENTITY_CONFLICT" || code === "BASE_NOT_ALLOWED";
      return {
        ...result,
        status: mismatch && !unknown && !duplicate ? "partial_success" : result.status,
        reason_code: reason ?? code,
        readback_error: code,
      };
    }
  } finally {
    guard.active.delete(token);
  }
}

export const management = {
  ima_create_notebook: tool(
    "实验性。新建个人笔记本，按名称和 ID 回读。已有唯一同名笔记本时只核对，created 为 false。",
    z.strictObject({ folder_name: label(256).describe("笔记本名称，不含首尾空白，最多 256 字符") }),
    (api, { folder_name }) => ensure(api, "add_notebook", [folder_name], () => notebook(api, folder_name)),
    true,
  ),
  ima_create_knowledge_base: tool(
    "实验性。仅创建个人知识库，需单独授权。回读创建者、唯一成员和添加权限，不自动加入白名单。同名时只核对。",
    z.strictObject({
      name: label(25).describe("个人知识库名称，1 到 25 字符，不含首尾空白"),
      description: z
        .string()
        .refine((s) => s.length <= 300 && !/\p{Cs}/u.test(s) && !s.includes("\0") && [...s].length <= 150)
        .optional()
        .describe("可选知识库简介，最多 150 字符"),
    }),
    (api, input) =>
      ensure(api, "create_knowledge_base", [input.name], async () => {
        const found = await privateByName(api, input.name, undefined, input.description);
        if (found && (await detail(api, found)) !== input.name) conflict();
        return { found, body: { ...input, type: "KBT_MINE_KB" } };
      }),
    true,
  ),
  ima_create_folder: tool(
    "实验性。仅在明确授权的个人知识库中创建一级或子目录。核对父路径、目录 ID 和完整路径，同名时只核对。",
    z
      .strictObject({
        knowledge_base_id: validId.describe("白名单内的个人知识库 ID"),
        name: label(256).describe("新建的单层目录名，最多 256 字符"),
        folder_id: validId.optional().describe("父目录 ID，根目录必须省略"),
      })
      .refine((v) => v.folder_id !== v.knowledge_base_id),
    (api, input) =>
      ensure(api, "create_folder", [input.knowledge_base_id, input.folder_id ?? "", input.name], () =>
        folder(api, input),
      ),
    true,
  ),
};
