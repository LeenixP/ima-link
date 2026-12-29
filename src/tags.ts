import { createHash } from "node:crypto";
import * as z from "zod";
import { checkEcho, cursor, findPage, id, page, records, tool } from "./fields.js";
import { type Api, Failure, type Fields, invalid } from "./http.js";
import { bases, directory } from "./knowledge.js";
import { verifyPrivate } from "./manage.js";

const validId = id.refine((s) => !/\p{Cs}/u.test(s));
const base = validId.describe("知识库 ID，写入时必须是白名单内的单人自建个人库");
// Compare conservatively for collisions only. Send the exact original name to ima.
function comparable(value: string) {
  return value
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .trim()
    .toUpperCase();
}
function validName(value: string) {
  return (
    value === value.trim() &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value) &&
    !!comparable(value)
  );
}
const label = z
  .string()
  .min(1)
  .max(50)
  .refine((s) => validName(s) && [...s].length <= 25);
const change = z
  .strictObject({
    knowledge_base_id: base,
    action: z
      .enum(["add", "remove", "rename"])
      .describe("add 关联或创建标签，remove 仅解除单条关联，rename 全库改名"),
    tag_name: label.describe("标签名，改名时填写旧名称，1 到 25 个字符，无首尾空白"),
    media_id: validId.optional().describe("add 和 remove 必填，来自目标目录的资料 ID，不能是文件夹"),
    folder_id: validId.optional().describe("资料所在的子目录 ID，根目录或全库改名时省略"),
    title: z
      .string()
      .min(1)
      .max(4096)
      .refine(validName)
      .optional()
      .describe("可选资料完整标题，提供时必须与目录逐字一致，仅用于 add 和 remove"),
    new_tag_name: label.optional().describe("仅 rename 必填，全库不能有同名标签，1 到 25 个字符"),
  })
  .refine(({ knowledge_base_id, action, tag_name, new_tag_name, media_id, folder_id, title }) =>
    action === "rename"
      ? !!new_tag_name &&
        comparable(new_tag_name) !== comparable(tag_name) &&
        !folder_id &&
        !media_id &&
        !title
      : !!media_id &&
        !new_tag_name &&
        folder_id !== knowledge_base_id &&
        media_id !== knowledge_base_id &&
        media_id !== folder_id,
  );
type Change = z.infer<typeof change>;
type Base = { knowledge_base_id: string; kb_name: string };

function conflict(): never {
  throw new Failure("IDENTITY_CONFLICT", "知识库、目录路径、资料或标签身份不一致，不能安全修改。");
}

// Keep bounded fingerprints instead of retaining titles, paths or tag lists after a lost receipt.
function fingerprint(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function tagPage(api: Api, target: Base, next: string, keyword?: string) {
  const data = await api.post("tag_list", {
    ...target,
    limit: 50,
    ...(keyword ? { keyword } : {}),
    ...(next ? { cursor: next } : {}),
  });
  checkEcho(data.knowledge_base_id, target.knowledge_base_id);
  if (data.kb_name !== undefined && data.kb_name !== target.kb_name) conflict();
  const items = records(data.items).map(({ tag_name }) => {
    if (typeof tag_name !== "string" || !label.safeParse(tag_name).success) invalid();
    return { tag_name };
  });
  return { ...page(data, next), items };
}

function namesOf(names: string[]) {
  const set = new Set(names);
  if (set.size !== names.length || names.some((name) => !label.safeParse(name).success)) invalid();
  return set;
}

async function allTags(api: Api, target: Base) {
  const names: string[] = [];
  // A keyword search cannot prove absence. Scan to the end, even after finding the old name.
  await findPage(
    (next) => tagPage(api, target, next),
    ({ items }) => {
      for (const item of items) names.push(item.tag_name);
      return false;
    },
  );
  return { identity: fingerprint([target.kb_name]), names: namesOf(names), title: undefined };
}

async function itemTags(api: Api, target: Base, { media_id, folder_id, title }: Change) {
  const { knowledge_base_id, kb_name } = target;
  const parent = folder_id ?? knowledge_base_id;
  let chain: string | undefined;
  let found: { identity: string; names: Set<string>; title: string } | undefined;
  await findPage(
    (next) => directory(api, { knowledge_base_id, folder_id, cursor: next, limit: 50 }),
    ({ current_path: path, knowledge_list }) => {
      if (
        !path ||
        path[0]?.folder_id !== knowledge_base_id ||
        path[0].name !== kb_name ||
        path.at(-1)?.folder_id !== parent ||
        new Set(path.map((p) => p.folder_id)).size !== path.length ||
        path.some(
          (p, i) =>
            p.parent_folder_id !== path[i - 1]?.folder_id ||
            !validId.safeParse(p.folder_id).success ||
            p.folder_id === media_id ||
            !validName(p.name),
        )
      )
        conflict();
      const here = fingerprint(path.map((p) => [p.folder_id, p.name]));
      if (chain !== undefined && chain !== here) conflict();
      chain = here;
      for (const item of knowledge_list) {
        if (item.kind === "folder") {
          if (item.folder_id === media_id) conflict();
          continue;
        }
        if (item.media_id !== media_id) continue;
        if (
          found ||
          item.parent_folder_id !== parent ||
          (title !== undefined && title !== item.title) ||
          !validName(item.title) ||
          /(?:…|\.{3})$/u.test(item.title)
        )
          conflict();
        // Missing tags are not proof that a file has no tags.
        if (!item.tags) invalid();
        found = {
          identity: fingerprint([here, item.media_id, item.media_type, item.title]),
          names: namesOf(item.tags),
          title: item.title,
        };
      }
      return false;
    },
  );
  if (!found) throw new Failure("MEDIA_NOT_FOUND", "指定目录中未找到该资料 ID。");
  return found;
}

async function snapshot(api: Api, input: Change) {
  const { knowledge_base_id } = input;
  const { name: kb_name } = await verifyPrivate(api, knowledge_base_id);
  const target = { knowledge_base_id, kb_name };
  const data = input.action === "rename" ? await allTags(api, target) : await itemTags(api, target, input);
  return { target, ...data };
}

function signature(names: Set<string>) {
  return fingerprint([...names].sort());
}

function prepare(input: Change, names: Set<string>) {
  const { action, tag_name, new_tag_name } = input;
  const alias = (name: string) => {
    const key = comparable(name);
    return [...names].some((s) => s !== name && comparable(s) === key);
  };
  if (alias(tag_name)) conflict();
  const expected = new Set(names);
  if (action === "rename") {
    if (!new_tag_name || names.has(new_tag_name) || alias(new_tag_name))
      throw new Failure("TAG_EXISTS", "目标标签已存在或名称相近，禁止合并。");
    if (!expected.delete(tag_name)) throw new Failure("TAG_NOT_FOUND", "未找到完全匹配的旧标签。");
    expected.add(new_tag_name);
  } else if (action === "add") expected.add(tag_name);
  else expected.delete(tag_name);
  return signature(expected);
}

type Attempt = { key: string; identity: string; before: string; expected: string; unknown: boolean };
// A rename may conflict with any file-level edit. Fence the entire base across
// per-request Api instances until the first write has been reconciled.
const guards = new WeakMap<Api["cfg"], { active: Set<string>; pending: Map<string, Attempt> }>();

async function manage(api: Api, input: Change): Promise<Fields> {
  const { knowledge_base_id: kb, action, tag_name, new_tag_name, media_id, folder_id } = input;
  if (!api.cfg.manage) throw new Failure("MANAGEMENT_DISABLED", "未授权管理操作。");
  if (!api.cfg.allowed.has(kb)) throw new Failure("BASE_NOT_ALLOWED", "目标库没有列入允许范围。");
  const key = fingerprint([action, tag_name, new_tag_name, media_id, folder_id, input.title]);
  const guard = guards.get(api.cfg) ?? { active: new Set<string>(), pending: new Map<string, Attempt>() };
  guards.set(api.cfg, guard);
  let pending = guard.pending.get(kb);
  if (guard.active.has(kb) || (pending && pending.key !== key))
    throw new Failure("BUSY", "该库有执行中或尚待核对的标签操作，请先核对原操作。");
  guard.active.add(kb);
  try {
    if (!pending) {
      const { target, identity, title, names } = await snapshot(api, input);
      const before = signature(names);
      const expected = prepare(input, names);
      if (before === expected) return { ...input, status: "verified", changed: false };
      if (guard.pending.size >= 128) throw new Failure("BUSY", "待核对标签操作过多。");
      pending = { key, identity, before, expected, unknown: false };
      guard.pending.set(kb, pending);
      try {
        const receipt =
          action === "rename"
            ? await api.post("tag_rename", { ...target, old_tag_name: tag_name, new_tag_name })
            : await api.post(action === "add" ? "tag_add" : "tag_remove", {
                ...target,
                item_id: media_id,
                item_name: title,
                tag_name,
              });
        // All three observed success receipts contain only an empty data object.
        pending.unknown = Object.keys(receipt).length !== 0;
      } catch (error) {
        if (error instanceof Failure && error.code !== "WRITE_OUTCOME_UNKNOWN") {
          guard.pending.delete(kb);
          throw new Failure(error.code, error.message, { ...error.details, status: "failed" });
        }
        pending.unknown = true;
      }
    }
    let reason = "NOT_VISIBLE";
    try {
      const after = await snapshot(api, input);
      if (after.identity !== pending.identity) conflict();
      const observed = signature(after.names);
      if (observed === pending.expected) {
        guard.pending.delete(kb);
        if (!pending.unknown) return { ...input, status: "verified", changed: true };
        // We can attest to the state, not who performed the change.
        return { ...input, status: "unknown", reason_code: "WRITE_OUTCOME_UNKNOWN", state_verified: true };
      }
      if (observed !== pending.before) reason = "TAG_SET_CONFLICT";
    } catch (error) {
      reason = error instanceof Failure ? error.code : "READ_FAILED";
    }
    const mismatch = ["IDENTITY_CONFLICT", "BASE_NOT_ALLOWED", "TAG_SET_CONFLICT"].includes(reason);
    return {
      ...input,
      status: pending.unknown ? "unknown" : mismatch ? "partial_success" : "accepted_unverified",
      reason_code: pending.unknown ? "WRITE_OUTCOME_UNKNOWN" : reason,
      state_verified: false,
      readback_error: reason,
      recovery: "禁止重复写入。当前服务实例中以相同参数再次调用只会核对结果。",
    };
  } finally {
    guard.active.delete(kb);
  }
}

export const tags = {
  ima_list_tags: tool(
    "实验性。按知识库 ID 分页列出或搜索标签，每页 50 条。需开启管理扩展，可在只读模式使用。",
    z.strictObject({
      knowledge_base_id: base,
      keyword: label.optional().describe("可选标签名关键词，1 到 25 个字符"),
      cursor,
    }),
    async (api, { knowledge_base_id, keyword, cursor }) => {
      if (!api.cfg.managementEnabled) throw new Failure("MANAGEMENT_DISABLED", "未开启管理扩展。");
      const { infos } = await bases(api, { ids: [knowledge_base_id] });
      const kb_name = infos[0]?.name;
      if (!kb_name) throw new Failure("BASE_NOT_FOUND", "无法确认指定知识库名称。");
      return { knowledge_base_id, ...(await tagPage(api, { knowledge_base_id, kb_name }, cursor, keyword)) };
    },
  ),
  ima_manage_tags: tool(
    "实验性。仅在授权个人库内为单条资料添加或移除标签，或对全库标签改名。禁止合并及删除。写后回读，结果未知时请勿重试写入。",
    change,
    manage,
    true,
  ),
};
