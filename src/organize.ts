import * as z from "zod";
import { findPage, id, tool } from "./fields.js";
import { formats } from "./formats.js";
import { type Api, Failure, type Fields, record } from "./http.js";
import { directory, mediaInfo } from "./knowledge.js";
import { verifyPrivate } from "./manage.js";

const key = id.refine((s) => !/\p{Cs}/u.test(s));
const title = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !!s.trim() && !/[\p{Cc}\p{Cs}]/u.test(s));
const completeTitle = title.refine((s) => !/(?:…|\.{3})$/u.test(s.trimEnd()));
const shared = {
  knowledge_base_id: key.describe("白名单内本人创建、仅本人可见且可添加的个人知识库 ID"),
  folder_id: key.optional().describe("当前父目录 ID，仅位于根目录时省略"),
  media_id: key.describe("当前目录条目的稳定 ID，目录使用其 folder_id，不接受笔记 ID"),
  title: completeTitle.describe("当前完整标题或目录名，必须与目录回读逐字一致，不接受省略号结尾"),
  reconcile_only: z.boolean().optional().describe("仅按原参数核对本实例中的未决操作，无匹配记录时也不会写入"),
};
const rename = z
  .strictObject({
    ...shared,
    name: completeTitle
      .refine((s) => s === s.trim() && [...s].length <= 256 && !/[/\\]|^\.{1,2}$/.test(s))
      .describe("新文件名或单层目录名，最多 256 字符，不得与同目录条目重名"),
  })
  .refine((v) => v.title !== v.name && distinct(v));
const move = z
  .strictObject({
    ...shared,
    dst_folder_id: key.describe("同一知识库内已存在的目标子目录 ID，不能与当前父目录相同"),
  })
  .refine(distinct);

type Input = z.output<typeof rename> | z.output<typeof move>;
function distinct(v: {
  knowledge_base_id: string;
  media_id: string;
  folder_id?: string;
  dst_folder_id?: string;
}) {
  const ids = [v.knowledge_base_id, v.media_id, v.folder_id, v.dst_folder_id].filter(
    (value) => value !== undefined,
  );
  return new Set(ids).size === ids.length;
}
function conflict(): never {
  throw new Failure("IDENTITY_CONFLICT", "知识库、完整路径、资料 ID、类型或标题不一致。");
}
function unsupported(): never {
  throw new Failure("UNSUPPORTED_MEDIA", "仅支持已知文件格式及目录改名。禁止操作笔记、未知类型或移动目录。");
}
const fileTypes = new Set<number>(formats.map((item) => item.media_type));
const comparable = (value: string) => value.normalize().toLowerCase();
type Listing = Awaited<ReturnType<typeof directory>>;
type Path = { id: string; name: string }[];
type Item = { title: string; type?: number };
function pathOf(list: Listing, base: string, name: string, parent: string): Path {
  const nodes = list.current_path;
  if (
    !nodes ||
    nodes[0]?.folder_id !== base ||
    nodes[0].name !== name ||
    nodes.at(-1)?.folder_id !== parent ||
    new Set(nodes.map((p) => p.folder_id)).size !== nodes.length ||
    nodes.some(
      (p, i) =>
        !key.safeParse(p.folder_id).success ||
        !completeTitle.safeParse(p.name).success ||
        p.parent_folder_id !== nodes[i - 1]?.folder_id,
    )
  )
    conflict();
  return nodes.map((p) => ({ id: p.folder_id, name: p.name }));
}
function samePath(a: Path, b: Path) {
  if (a.length !== b.length || a.some((p, i) => p.id !== b[i]?.id || p.name !== b[i]?.name)) conflict();
}

// Even after finding the ID, finish the scan to rule out later collisions.
async function scan(api: Api, input: Input, kb: string, folder_id: string | undefined, names: string[]) {
  const { knowledge_base_id, media_id } = input;
  const parent = folder_id ?? knowledge_base_id;
  const blocked = new Set(names.map(comparable));
  const seen = new Set<string>();
  let path: Path = [];
  let item: Item | undefined;
  await findPage(
    async (cursor) => {
      const result = await directory(api, { knowledge_base_id, folder_id, cursor, limit: 50 });
      const here = pathOf(result, knowledge_base_id, kb, parent);
      if (path.length) samePath(here, path);
      if (here.some((node) => node.id === media_id)) conflict();
      path = here;
      for (const entry of result.knowledge_list) {
        const folder = entry.kind === "folder";
        const current = folder ? entry.folder_id : entry.media_id;
        const label = folder ? entry.name : entry.title;
        if (
          seen.has(current) ||
          !label.trim() ||
          path.some((p) => p.id === current) ||
          (entry.parent_folder_id !== undefined && entry.parent_folder_id !== parent)
        )
          conflict();
        seen.add(current);
        if (current === media_id) {
          if (entry.parent_folder_id !== parent) conflict();
          item = { title: label, type: folder ? 99 : entry.media_type };
        } else if (blocked.has(comparable(label))) {
          // 已核实的目标名称仅在原条目仍实际占用时阻止抢占。
          if (guards.get(api.cfg)?.recovered.has(JSON.stringify([knowledge_base_id, current])))
            throw new Failure("BUSY", "名称仍由已核对的条目占用。");
          throw new Failure("DUPLICATE_NAME", "存在同名文件或目录，已停止操作。");
        }
      }
      return result;
    },
    () => false,
  );
  return { path, item };
}

async function checkType(api: Api, input: Input, path: Path, item: Item) {
  const { knowledge_base_id, media_id } = input;
  if (item.type === 99) {
    if ("dst_folder_id" in input) unsupported();
    const child = await directory(api, { knowledge_base_id, folder_id: media_id, cursor: "", limit: 1 });
    samePath(pathOf(child, knowledge_base_id, path[0]?.name ?? conflict(), media_id), [
      ...path,
      { id: media_id, name: item.title },
    ]);
    return 99;
  }
  // KnowledgeInfo need not include a type. Only a known file from get_media_info is eligible.
  if (item.type !== undefined && !fileTypes.has(item.type)) unsupported();
  const raw = await api.post("get_media_info", { media_id });
  const info = mediaInfo(raw, media_id);
  if (!fileTypes.has(info.media_type)) unsupported();
  if (
    (item.type !== undefined && info.media_type !== item.type) ||
    (raw.title !== undefined && raw.title !== item.title) ||
    [raw.knowledge_base_id, raw.kb_id].some((v) => v !== undefined && v !== knowledge_base_id) ||
    (info.parent_folder_id !== undefined && info.parent_folder_id !== path.at(-1)?.id)
  )
    conflict();
  return info.media_type;
}

async function inspect(api: Api, input: Input) {
  const { name: kb } = await verifyPrivate(api, input.knowledge_base_id);
  const names = "name" in input ? [input.title, input.name] : [input.title];
  const source = await scan(api, input, kb, input.folder_id, names);
  const target = "dst_folder_id" in input ? await scan(api, input, kb, input.dst_folder_id, names) : source;
  // Every shared ancestor must have the same name, depth and complete prefix.
  if (source !== target) {
    const ids = new Set(source.path.map((p) => p.id));
    let diverged = false;
    for (const [i, node] of target.path.entries()) {
      const other = source.path[i];
      if (other?.id !== node.id || other.name !== node.name) diverged = true;
      if (diverged && ids.has(node.id)) conflict();
    }
  }
  return { kb, source, target };
}

type Paths = { source: Path; target: Path };
type Attempt = Paths & { token: string; type: number; reason?: string };
// One service shares its config across Api instances. Serialize both operations
// per base, and reserve an unresolved object's ID and destination name.
type Guard = { active: Set<string>; pending: Map<string, Attempt>; recovered: Map<string, Attempt> };
const guards = new WeakMap<Api["cfg"], Guard>();

function receipt(data: Fields, expected: Fields) {
  for (const [field, value] of Object.entries(expected)) {
    if (data[field] !== undefined && data[field] !== value) conflict();
  }
  if (data.ret_code !== undefined && data.ret_code !== 0) {
    if (!Number.isSafeInteger(data.ret_code)) return "INVALID_RECEIPT";
    throw new Failure("BUSINESS_ERROR", "上游拒绝了本条操作。", { upstream_code: data.ret_code });
  }
}
async function submit(api: Api, input: Input, kb_name: string, attempt: Attempt) {
  const { knowledge_base_id, media_id } = input;
  const expected = {
    knowledge_base_id,
    kb_id: knowledge_base_id,
    kb_name,
    media_id,
    media_type: attempt.type,
  };
  if ("name" in input) {
    const body = { knowledge_base_id, kb_name, media_id, name: input.name };
    const result = await api.post("rename_knowledge", body);
    return receipt(result, {
      ...expected,
      ...body,
      title: input.name,
      parent_folder_id: input.folder_id ?? knowledge_base_id,
    });
  }
  const destination = {
    src_knowledge_base_id: knowledge_base_id,
    dst_knowledge_base_id: knowledge_base_id,
    dst_folder_id: input.dst_folder_id,
    src_knowledge_base_name: kb_name,
    dst_knowledge_base_name: kb_name,
    dst_folder_name: attempt.target.at(-1)?.name ?? conflict(),
  };
  const result = await api.post("move_knowledge", { ...destination, infos: [{ media_id }] });
  const echo = { ...expected, ...destination, title: input.title, parent_folder_id: input.dst_folder_id };
  if (receipt(result, echo)) return "INVALID_RECEIPT";
  const map = record(result.move_results);
  if (Object.keys(map).length !== 1 || !Object.hasOwn(map, media_id)) return "INVALID_RECEIPT";
  const row = record(map[media_id]);
  if (!Object.hasOwn(row, "ret_code")) return "INVALID_RECEIPT";
  return receipt(row, echo);
}

async function verify(api: Api, input: Input, attempt: Attempt) {
  const { source, target } = await inspect(api, input);
  samePath(source.path, attempt.source);
  samePath(target.path, attempt.target);
  const name = "name" in input ? input.name : input.title;
  if ("dst_folder_id" in input && source.item) {
    if (target.item || source.item.title !== input.title) conflict();
    return false;
  }
  if (!target.item) return false;
  if (target.item.title !== name) {
    if ("name" in input && target.item.title === input.title) return false;
    conflict();
  }
  if ((await checkType(api, input, target.path, target.item)) !== attempt.type) conflict();
  return true;
}

async function execute(api: Api, input: Input): Promise<Fields> {
  const { knowledge_base_id: base, media_id, folder_id, title } = input;
  if (!api.cfg.manage) throw new Failure("MANAGEMENT_DISABLED", "启动时未授权管理操作。");
  if (!api.cfg.allowed.has(base)) throw new Failure("BASE_NOT_ALLOWED", "知识库不在允许范围内。");
  const guard: Guard = guards.get(api.cfg) ?? { active: new Set(), pending: new Map(), recovered: new Map() };
  guards.set(api.cfg, guard);
  const busy = () => new Failure("BUSY", "同库操作进行中或存在待核对写入，请先只读核对。");
  if (guard.active.has(base)) throw busy();
  const destination = "dst_folder_id" in input ? input.dst_folder_id : (folder_id ?? base);
  const desired = "name" in input ? input.name : title;
  const object = JSON.stringify([base, media_id]);
  const token = JSON.stringify([base, media_id, folder_id, title, destination, desired]);
  const slot = JSON.stringify([base, destination, comparable(desired)]);
  guard.active.add(base);
  try {
    let attempt = guard.pending.get(object);
    if (attempt && attempt.token !== token) throw busy();
    const last = guard.recovered.get(object);
    if (!attempt && last?.token === token) attempt = last;
    if (!attempt) {
      if (input.reconcile_only) throw new Failure("NO_PENDING", "当前服务没有匹配的操作记录，未写入。");
      if (guard.pending.has(slot) || guard.pending.size >= 256) throw busy();
      const { kb, source, target } = await inspect(api, input);
      if (last && source.item?.title !== title) throw busy();
      if (!source.item || source.item.title !== title || (target !== source && target.item)) conflict();
      const type = await checkType(api, input, source.path, source.item);
      attempt = { token, type, source: source.path, target: target.path };
      guard.pending.set(object, attempt);
      guard.pending.set(slot, attempt);
      try {
        attempt.reason = await submit(api, input, kb, attempt);
      } catch (error) {
        if (
          error instanceof Failure &&
          ["AUTH_FAILED", "BUSINESS_ERROR", "PERMISSION_DENIED", "RATE_LIMITED", "HTTP_ERROR"].includes(
            error.code,
          )
        ) {
          guard.pending.delete(object);
          guard.pending.delete(slot);
          throw new Failure(error.code, error.message, { ...error.details, status: "failed" });
        }
        attempt.reason = error instanceof Failure ? error.code : "WRITE_OUTCOME_UNKNOWN";
      }
    }
    const result = { knowledge_base_id: base, media_id, media_type: attempt.type };
    let readback = false;
    let problem: string | undefined;
    try {
      readback = await verify(api, input, attempt);
    } catch (error) {
      problem = error instanceof Failure ? error.code : "READ_FAILED";
    }
    if (readback && guard.pending.get(object) === attempt) {
      guard.pending.delete(object);
      guard.pending.delete(slot);
      guard.recovered.delete(object);
      // 解除对象和名称的互斥。保留最近的异常回执，使相同请求只能重读。
      // 已确认的记录可淘汰，仍未核实的操作绝不淘汰。
      if (attempt.reason) {
        const oldest = guard.recovered.keys().next().value;
        if (guard.recovered.size >= 128 && oldest !== undefined) guard.recovered.delete(oldest);
        guard.recovered.set(object, attempt);
      }
    }
    if (readback && !attempt.reason) {
      return {
        ...result,
        status: "verified",
        ...(destination !== base ? { folder_id: destination } : {}),
        title: desired,
      };
    }
    const mismatch = ["IDENTITY_CONFLICT", "BASE_NOT_ALLOWED", "DUPLICATE_NAME", "UNSUPPORTED_MEDIA"];
    return {
      ...result,
      status:
        attempt.reason === "IDENTITY_CONFLICT"
          ? "partial_success"
          : attempt.reason
            ? "unknown"
            : mismatch.includes(problem ?? "")
              ? "partial_success"
              : "accepted_unverified",
      reason_code: attempt.reason ?? problem ?? "NOT_VISIBLE",
      readback_verified: readback,
      state_verified: readback,
      ...(problem ? { readback_error: problem } : {}),
      recovery: readback
        ? "已确认目标状态，无法确认本次写入结果。请勿重复提交。"
        : "在本实例用原参数及 reconcile_only=true 只读核对目录、标题和路径，禁止重新提交。",
    };
  } finally {
    guard.active.delete(base);
  }
}

export const organize = {
  ima_rename_knowledge: tool(
    "实验性。仅重命名单人自建个人库中的文件或目录。核对原名、ID 和完整路径，拒绝笔记及重名。",
    rename,
    execute,
    true,
  ),
  ima_move_knowledge: tool(
    "实验性。仅将文件移动到同一单人自建个人库的子目录。拒绝笔记、目录和重名，回读源及目标位置。",
    move,
    execute,
    true,
  ),
};
