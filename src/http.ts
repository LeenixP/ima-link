import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "./config.js";

export const skillVersion = "1.1.11";
export const extensionReads = { tag_list: "wiki", search_knowledge_base_in_square: "wiki" } as const;
const reads = {
  ...extensionReads,
  check_skill_update: "version",
  check_repeated_names: "wiki",
  list_notebook: "note",
  list_note: "note",
  search_note: "note",
  get_doc_content: "note",
  search_knowledge_base: "wiki",
  get_knowledge_base: "wiki",
  get_addable_knowledge_base_list: "wiki",
  get_knowledge_list: "wiki",
  search_knowledge: "wiki",
  get_media_info: "wiki",
} as const;
export const extensionWrites = {
  add_notebook: "note",
  create_knowledge_base: "wiki",
  create_folder: "wiki",
  tag_add: "wiki",
  tag_remove: "wiki",
  tag_rename: "wiki",
  rename_knowledge: "wiki",
  move_knowledge: "wiki",
  update_knowledge_base_basic_info: "wiki",
} as const;
const writes = {
  ...extensionWrites,
  import_doc: "note",
  append_doc: "note",
  add_knowledge: "wiki",
  create_media: "wiki",
  import_urls: "wiki",
} as const;
export const endpoints = { ...reads, ...writes };
export type Endpoint = keyof typeof endpoints;
export type Fields = Record<string, unknown>;
export class Failure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Fields = {},
  ) {
    super(message);
  }
}
export function invalid(): never {
  throw new Failure("INVALID_RESPONSE", "上游响应缺字段、类型异常或相互矛盾。");
}
export function record(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Fields;
}

async function decode(response: Response, max: number): Promise<Fields> {
  const reader = response.body?.getReader();
  if (!reader) invalid();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    body = "";
  try {
    while (true) {
      // Only a rejected stream read is a transport failure. Decoding and
      // parsing a complete but invalid response must not trigger a retry.
      const { done, value } = await reader.read().catch(() => {
        throw new Failure("NETWORK", "读取响应时连接中断。");
      });
      if (done) break;
      size += value.length;
      if (size > max) {
        void reader.cancel().catch(() => {});
        throw new Failure("RESPONSE_TOO_LARGE", "响应超过安全上限，请缩小查询范围。");
      }
      body += decoder.decode(value, { stream: true });
    }
    return record(JSON.parse(body + decoder.decode()));
  } catch (error) {
    if (error instanceof Failure) throw error;
    invalid();
  } finally {
    reader.releaseLock();
  }
}

function classify(status: number, code?: number) {
  if (status >= 500 || status === 408) return new Failure("UPSTREAM_UNAVAILABLE", "上游服务暂时不可用。");
  if (status === 401 || code === 20004 || code === 200002)
    return new Failure("AUTH_FAILED", "凭证无效，请在启动环境中重新配置。");
  if (status >= 300 && status < 400) return new Failure("REDIRECT", "已拒绝重定向。");
  if (status === 429 || code === 110021 || code === 200001 || code === 20002)
    return new Failure("RATE_LIMITED", "ima 请求受限，请稍后核对。");
  if (status === 403 || [110030, 220030, 210005, 210011, 210034].includes(code ?? 0))
    return new Failure("PERMISSION_DENIED", "无访问权限，请检查账号及共享范围。");
  if ([110010, 110013, 210003, 100003].includes(code ?? 0))
    return new Failure("UPSTREAM_UNAVAILABLE", "上游服务暂时不可用。");
  if (status >= 400) return new Failure("HTTP_ERROR", "ima 拒绝了请求。", { http_status: status });
  if (code) return new Failure("BUSINESS_ERROR", "ima 返回业务错误。", { upstream_code: code });
  return undefined;
}

export type Transport = {
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  backoffMs?: number;
  lookup?: (hostname: string) => Promise<string[]>;
  external?: (
    url: URL,
    address: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ) => Promise<Response>;
};
export class Api {
  private sequence = 0;
  constructor(
    readonly cfg: Config,
    readonly signal: AbortSignal,
    readonly transport: Transport = {},
    private readonly notify?: (progress: number, message: string) => Promise<void>,
  ) {}

  async progress(message: string) {
    // Optional client notifications must never change a write's outcome.
    if (!this.notify || this.signal.aborted) return;
    try {
      await this.notify(++this.sequence, message);
    } catch {
      /* disconnected client */
    }
  }

  private async once(endpoint: Endpoint, body: Fields) {
    const timeout = AbortSignal.timeout(
      this.transport.timeoutMs ??
        (endpoint === "get_doc_content" ||
        endpoint === "import_urls" ||
        endpoint === "import_doc" ||
        endpoint === "append_doc"
          ? 25000
          : 8000),
    );
    const signal = AbortSignal.any([this.signal, timeout]);
    try {
      const response = await (this.transport.fetch ?? fetch)(
        "https://ima.qq.com/openapi/" +
          (endpoint === "check_skill_update" ? "" : endpoints[endpoint] + "/v1/") +
          endpoint,
        {
          method: "POST",
          signal,
          redirect: "manual",
          credentials: "omit",
          headers: {
            "content-type": "application/json",
            "ima-openapi-clientid": this.cfg.clientId,
            "ima-openapi-apikey": this.cfg.apiKey,
            "ima-openapi-ctx": "skill_version=" + skillVersion,
          },
          body: JSON.stringify(body),
        },
      );
      const { status } = response;
      const json = await decode(
        response,
        this.transport.maxBytes ?? (endpoint === "get_doc_content" ? 32 : 2) * 1024 * 1024,
      ).catch((error) => {
        throw classify(status) ?? error;
      });
      const codes = [json.code, json.retcode].filter((c) => c !== undefined);
      if (!codes.every(Number.isSafeInteger))
        throw classify(status) ?? new Failure("INVALID_RESPONSE", "业务码类型异常。");
      const code = codes.find((c) => c !== 0) ?? codes[0];
      const error = classify(status, typeof code === "number" ? code : undefined);
      if (error) throw error;
      if (code !== 0) invalid();
      return record(json.data);
    } catch (error) {
      if (this.signal.aborted) throw new Failure("CANCELLED", "操作已取消或超过总时限。");
      if (timeout.aborted) throw new Failure("TIMEOUT", "请求超时。");
      if (error instanceof Failure) throw error;
      throw new Failure("NETWORK", "请求失败，请检查网络。");
    }
  }

  async post(endpoint: Endpoint, body: Fields): Promise<Fields> {
    if (!Object.hasOwn(endpoints, endpoint)) invalid();
    const write = Object.hasOwn(writes, endpoint);
    if (write && !this.cfg.writable) throw new Failure("READ_ONLY", "当前处于只读模式。");
    if (Object.hasOwn(extensionReads, endpoint) && !this.cfg.managementEnabled)
      throw new Failure("MANAGEMENT_DISABLED", "未开启扩展接口。");
    if (Object.hasOwn(extensionWrites, endpoint)) {
      if (!this.cfg.manage || (endpoint === "create_knowledge_base" && !this.cfg.createBase))
        throw new Failure("MANAGEMENT_DISABLED", "未授权此管理操作。");
      if (endpoint === "create_knowledge_base" && body.type !== "KBT_MINE_KB")
        throw new Failure("PRIVATE_ONLY", "只允许创建个人知识库。");
      if (
        endpoint === "move_knowledge" &&
        (typeof body.src_knowledge_base_id !== "string" ||
          body.src_knowledge_base_id !== body.dst_knowledge_base_id ||
          !this.cfg.allowed.has(body.src_knowledge_base_id))
      )
        throw new Failure("BASE_NOT_ALLOWED", "仅支持白名单内同库移动。");
      if (
        endpoint === "update_knowledge_base_basic_info" &&
        (typeof body.id !== "string" ||
          !this.cfg.allowed.has(body.id) ||
          !Array.isArray(body.update_fields) ||
          body.update_fields.length !== 1 ||
          body.update_fields[0] !== 3)
      )
        throw new Failure("BASE_NOT_ALLOWED", "仅可更新已授权目标的简介。");
      if (
        ![
          "update_knowledge_base_basic_info",
          "move_knowledge",
          "create_knowledge_base",
          "add_notebook",
        ].includes(endpoint) &&
        (typeof body.knowledge_base_id !== "string" || !this.cfg.allowed.has(body.knowledge_base_id))
      )
        throw new Failure("BASE_NOT_ALLOWED", "目标库没有列入允许范围。");
    }
    if (!this.cfg.configured)
      throw new Failure(
        "NOT_CONFIGURED",
        "在启动环境设置 IMA_OPENAPI_CLIENTID 和 IMA_OPENAPI_APIKEY 后重启，勿在对话中提供。",
      );
    for (let attempt = 0; ; attempt++) {
      if (this.signal.aborted) throw new Failure("CANCELLED", "操作已取消。");
      try {
        await this.progress(endpoint);
        if (this.signal.aborted) throw new Failure("CANCELLED", "请求已取消。");
        return await this.once(endpoint, body);
      } catch (error) {
        if (!(error instanceof Failure)) throw error;
        const retryable = ["UPSTREAM_UNAVAILABLE", "RATE_LIMITED", "TIMEOUT", "NETWORK"].includes(error.code);
        if (write) {
          if (
            [
              "NETWORK",
              "TIMEOUT",
              "CANCELLED",
              "INVALID_RESPONSE",
              "RESPONSE_TOO_LARGE",
              "UPSTREAM_UNAVAILABLE",
            ].includes(error.code)
          )
            throw new Failure(
              "WRITE_OUTCOME_UNKNOWN",
              "可能已写入，禁止自动重试。请按已知 ID 只读核对笔记正文或知识库目录。",
              { cause: error.code },
            );
          throw error;
        }
        if (!retryable || attempt >= 1) throw error;
        await delay(this.transport.backoffMs ?? 400, undefined, { signal: this.signal }).catch(() => {
          throw new Failure("CANCELLED", "操作已取消。");
        });
      }
    }
  }
}
