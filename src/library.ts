import { createHash } from "node:crypto";
import * as z from "zod";
import { baseId, cursor, identifier, limit, query, records, string, tool } from "./fields.js";
import { Failure, invalid, record, type Api, type Fields } from "./http.js";
import { verifyPrivate } from "./manage.js";

function conflict(): never {
  throw new Failure("IDENTITY_CONFLICT", "知识库与目标不一致。");
}

// 简介来自第二次详情请求，不能沿用前一次请求的身份和隐私结论。
function checkBase(info: Fields, id: string, name: string) {
  if (
    [info.id, info.kb_id, info.knowledge_base_id].some((v) => v !== undefined && v !== id) ||
    [info.name, info.kb_name, info.current_name].some((v) => v !== undefined && v !== name)
  )
    conflict();
  if (
    (info.base_type !== undefined && info.base_type !== "个人知识库") ||
    (info.role_type !== undefined && info.role_type !== "创建者") ||
    (info.member_count !== undefined && info.member_count !== 1 && info.member_count !== "1") ||
    (info.is_personal !== undefined && info.is_personal !== true) ||
    (info.is_shared !== undefined && info.is_shared !== false) ||
    (info.is_public !== undefined && info.is_public !== false) ||
    (info.type !== undefined && info.type !== "KBT_MINE_KB" && info.type !== 1001 && info.type !== "1001")
  )
    throw new Failure("BASE_NOT_ALLOWED", "知识库详情与本人私有库权限不符。");
}

function digest(value: string) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function description(api: Api, id: string, name: string) {
  if ((await verifyPrivate(api, id)).name !== name) conflict();
  const data = await api.post("get_knowledge_base", { ids: [id] });
  const infos = record(data.infos);
  if (!Object.hasOwn(infos, id)) throw new Failure("BASE_NOT_ALLOWED", "无法核对知识库详情。");
  const info = record(infos[id]);
  if ((info.id ?? info.kb_id) !== id || (info.name ?? info.kb_name) !== name) conflict();
  checkBase(info, id, name);
  return digest(string(info.description));
}

type Attempt = { name: string; before: string; expected: string; reason?: string };
// 共享同一服务配置的请求共用保护记录。只保存摘要，不保留简介原文。
type Guard = { active: Set<string>; pending: Map<string, Attempt>; recovered: Map<string, Attempt> };
const guards = new WeakMap<Api["cfg"], Guard>();
const schema = z.strictObject({
  knowledge_base_id: baseId,
  current_name: z
    .string()
    .min(1)
    .max(50)
    .refine((v) => !!v.trim() && !/[\p{Cc}\p{Cs}]/u.test(v))
    .describe("目标知识库准确名称，写前二次确认"),
  description: z
    .string()
    .min(1)
    .max(300)
    .refine((v) => v.trim() !== "" && !/\p{Cs}/u.test(v) && !v.includes("\0") && Array.from(v).length <= 150)
    .describe("将替换原简介，最多 150 个字符"),
  reconcile_only: z
    .boolean()
    .optional()
    .describe("仅核对本服务实例中原参数对应的未决更新，找不到记录也绝不发起写入"),
});
async function update(
  api: Api,
  { knowledge_base_id: id, current_name, description: next, reconcile_only }: z.output<typeof schema>,
): Promise<Fields> {
  if (!api.cfg.manage) throw new Failure("MANAGEMENT_DISABLED", "未开启管理扩展。");
  if (!api.cfg.allowed.has(id)) throw new Failure("BASE_NOT_ALLOWED", "目标库不在允许名单。");
  const guard: Guard = guards.get(api.cfg) ?? { active: new Set(), pending: new Map(), recovered: new Map() };
  guards.set(api.cfg, guard);
  const expected = digest(next);
  const matches = (v: Attempt) => v.name === current_name && v.expected === expected;
  let attempt = guard.pending.get(id);
  if (guard.active.has(id) || (attempt && !matches(attempt)))
    throw new Failure("BUSY", "该库有正在执行或尚待核对的简介更新。");
  const last = guard.recovered.get(id);
  if (!attempt && last && matches(last)) attempt = last;
  if (!attempt && reconcile_only) throw new Failure("NO_PENDING", "当前服务没有匹配的更新记录，未写入。");
  guard.active.add(id);
  try {
    const result = { knowledge_base_id: id };
    if (!attempt) {
      const before = await description(api, id, current_name);
      if (before === expected) return { ...result, status: "verified", changed: false };
      attempt = { name: current_name, before, expected };
      guard.pending.set(id, attempt);
      try {
        const ack = await api.post("update_knowledge_base_basic_info", {
          id,
          current_name,
          description: next,
          update_fields: [3],
        });
        checkBase(ack, id, current_name);
        if (ack.description !== undefined && ack.description !== next) conflict();
        if (
          (ack.ret_code !== undefined && ack.ret_code !== 0) ||
          (ack.update_fields !== undefined &&
            (!Array.isArray(ack.update_fields) ||
              ack.update_fields.length !== 1 ||
              ack.update_fields[0] !== 3))
        )
          attempt.reason = "INVALID_RECEIPT";
      } catch (error) {
        if (
          error instanceof Failure &&
          ["AUTH_FAILED", "BUSINESS_ERROR", "PERMISSION_DENIED", "RATE_LIMITED", "HTTP_ERROR"].includes(
            error.code,
          )
        ) {
          guard.pending.delete(id);
          throw new Failure(error.code, error.message, { ...error.details, status: "failed" });
        }
        attempt.reason = error instanceof Failure ? error.code : "WRITE_OUTCOME_UNKNOWN";
      }
    }
    let problem: string | undefined;
    try {
      const observed = await description(api, id, current_name);
      if (observed === expected) {
        guard.pending.delete(id);
        if (!attempt.reason) {
          guard.recovered.delete(id);
          return { ...result, status: "verified", changed: true, receipt: "received" };
        }
        // 已确认当前状态，原回执的不确定性仍然保留。旧请求只能再次核对。
        guard.recovered.set(id, attempt);
      } else problem = observed === attempt.before ? "NOT_VISIBLE" : "DESCRIPTION_CONFLICT";
    } catch (error) {
      problem = error instanceof Failure ? error.code : "READ_FAILED";
    }
    const reason = attempt.reason ?? problem;
    const mismatch = ["IDENTITY_CONFLICT", "BASE_NOT_ALLOWED", "DESCRIPTION_CONFLICT"].includes(reason ?? "");
    return {
      ...result,
      status: mismatch ? "partial_success" : attempt.reason ? "unknown" : "accepted_unverified",
      reason_code: reason,
      receipt: attempt.reason ? "unknown" : "received",
      state_verified: !problem,
      ...(problem ? { readback_error: problem } : {}),
      recovery: problem
        ? "在本实例用原参数及 reconcile_only=true 只读核对，禁止重新提交。"
        : "已核对目标简介，无法确认本次写入结果。请勿重复提交。",
    };
  } finally {
    guard.active.delete(id);
  }
}
export const library = {
  ima_search_square: tool(
    "实验性。只读搜索公开知识库广场，返回库名、ID 和公开计数，不加入或订阅。",
    z.strictObject({ query, cursor, limit: limit(20) }),
    async (api, { query, cursor, limit }) => {
      if (!api.cfg.managementEnabled) throw new Failure("MANAGEMENT_DISABLED", "未开启管理扩展。");
      const data = await api.post("search_knowledge_base_in_square", { question: query, cursor, limit });
      const next_cursor = string(data.next_cursor);
      if (next_cursor && (next_cursor === cursor || next_cursor.length > 8192 || !next_cursor.trim()))
        throw new Failure("INVALID_CURSOR", "公开库查询返回异常游标。");
      const count = (x: unknown) => {
        if (x === undefined) return;
        if (typeof x === "number" && Number.isSafeInteger(x) && x >= 0) return x;
        if (typeof x === "string" && /^\d+$/.test(x)) return x;
        invalid();
      };
      const items = records(data.items).map((v) => ({
        id: identifier(v.kb_id),
        name: string(v.kb_name),
        member_count: count(v.member_count),
        content_count: count(v.content_count),
        match_reasons: Array.isArray(v.match_reasons)
          ? v.match_reasons.filter((x) => typeof x === "string")
          : undefined,
      }));
      return { items, next_cursor, is_end: next_cursor === "" };
    },
  ),
  ima_update_base_description: tool(
    "实验性。仅可替换白名单内单人自建知识库的简介，不修改库名、成员、封面或可见性。",
    schema,
    update,
    true,
  ),
};
