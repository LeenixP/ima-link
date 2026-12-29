import { basename } from "node:path";
import * as z from "zod";
import { baseId, checkEcho, folderId, id, tool } from "./fields.js";
import { fileName, temporary } from "./files.js";
import { formatFor, formats } from "./formats.js";
import { type Api, Failure, type Fields, record } from "./http.js";
import { publicArticle, publicSource, remote, transfer } from "./network.js";
import { checkDestination, type Target, verifyMedia } from "./target.js";
import { uploadHandle } from "./upload.js";

const targetFields = { knowledge_base_id: baseId, folder_id: folderId.optional() };
const recovery = "请在目标目录按来源和媒体 ID 核对，勿自动重试。";

function problem(error: unknown, submitted = false) {
  const code = error instanceof Failure ? error.code : "IMPORT_FAILED";
  const unknown = code === "WRITE_OUTCOME_UNKNOWN" || (submitted && !(error instanceof Failure));
  return { status: unknown ? "unknown" : "failed", code, recovery: unknown ? recovery : undefined };
}

async function receipt(
  api: Api,
  target: Target,
  path: string[],
  row: Fields,
  type: number,
  title?: string,
): Promise<Fields> {
  const parsed = id.safeParse(row.media_id);
  if (!parsed.success) return { status: "accepted_unverified", recovery };
  const media_id = parsed.data;
  try {
    checkEcho(row.knowledge_base_id, target.knowledge_base_id);
    checkEcho(row.folder_id, target.folder_id ?? target.knowledge_base_id);
    checkEcho(row.parent_folder_id, target.folder_id ?? target.knowledge_base_id);
    if (
      (row.media_type !== undefined && row.media_type !== type) ||
      (row.title !== undefined && title !== undefined && row.title !== title)
    )
      throw new Error();
  } catch {
    return { media_id, status: "partial_success", code: "IDENTITY_CONFLICT", recovery };
  }
  try {
    const evidence = await verifyMedia(api, target, media_id, type, title, undefined, path);
    return { media_id, ...evidence, recovery: evidence.status === "verified" ? undefined : recovery };
  } catch (error) {
    const code = error instanceof Failure ? error.code : "READ_FAILED";
    return {
      media_id,
      status: code === "IDENTITY_CONFLICT" ? "partial_success" : "accepted_unverified",
      code,
      recovery,
    };
  }
}

function assertPage(url: URL) {
  if (
    /(?:^|\.)(?:bilibili\.com|b23\.tv|youtu\.be|youtube\.com|youtube-nocookie\.com)$/i.test(url.hostname) ||
    /\.(?:mp4|webm|mov|mkv|avi|m3u8|flv|ogg|flac|wma|m4v|opus)$/i.test(url.pathname)
  )
    throw new Failure("UNSUPPORTED_MEDIA", "不支持通过该接口添加视频或此音频格式。");
  return url.hostname === "mp.weixin.qq.com" && /^\/s(?:$|\/)/.test(url.pathname) ? 6 : 2;
}
function inferName(response: Response, url: URL, mime: string) {
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename=["]?([^";]+)/i.exec(disposition)?.[1];
  const name =
    (encoded ? decodeURIComponent(encoded) : (plain ?? decodeURIComponent(basename(url.pathname)))) ||
    "download";
  const alias: Record<string, string> = {
    "audio/mp4": "m4a",
    "text/x-markdown": "md",
    "application/markdown": "md",
    "application/md": "md",
    "application/vnd.xmind.workbook": "xmind",
  };
  const suffix = formats.find((f) => f.mime === mime)?.extension ?? alias[mime];
  return fileName(formatFor(name) || !suffix ? name : name + "." + suffix);
}
async function inspect(api: Api, target: Target, raw: string) {
  const url = publicSource(api, raw);
  const type = assertPage(url);
  if (await publicArticle(api, url)) return { page: 6 };
  return remote(api, raw, async (response) => {
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const attached = /attachment/i.test(response.headers.get("content-disposition") ?? "");
    if (!attached && ["text/html", "application/xhtml+xml"].includes(mime)) {
      const expected = formatFor(url.pathname);
      if (expected && expected.media_type !== 20)
        throw new Failure("UNEXPECTED_HTML", "文件链接实际返回网页，未导入。");
      return { page: type };
    }
    if (/^video\//.test(mime)) throw new Failure("UNSUPPORTED_MEDIA", "视频不能通过该接口添加。");
    const name = inferName(response, url, mime);
    const format = formatFor(name);
    if (!format) throw new Failure("UNSUPPORTED_MEDIA", "无法识别文件类型，未导入。");
    const fileResult = await temporary(async (file) => {
      await transfer(response, format.maxBytes, (chunk) => file.writeFile(chunk, { signal: api.signal }));
      return uploadHandle(api, target, file, name);
    });
    return { fileResult };
  });
}

async function importUrls(api: Api, { urls, ...target }: Target & { urls: string[] }) {
  if (!api.cfg.remote) throw new Failure("REMOTE_DISABLED", "未启用远程 URL 导入。");
  const path = await checkDestination(api, target);
  const results: Fields[] = urls.map((_, index) => ({ index, status: "not_started" }));
  const pending = new Map<string, { index: number; type: number }>();
  const seen = new Set<string>();
  for (const [index, raw] of urls.entries()) {
    if (api.signal.aborted) break;
    try {
      const url = publicSource(api, raw);
      if (seen.has(url.href)) {
        results[index] = { index, status: "duplicate_input" };
        continue;
      }
      seen.add(url.href);
      const item = await inspect(api, target, raw);
      if (item.page !== undefined) pending.set(raw, { index, type: item.page });
      else results[index] = { index, ...item.fileResult };
    } catch (error) {
      results[index] = { index, ...problem(error) };
    }
  }
  if (pending.size && !api.signal.aborted) {
    let map: Fields | undefined;
    try {
      const data = await api.post("import_urls", { ...target, urls: [...pending.keys()] });
      map = record(data.results);
    } catch (error) {
      const failure =
        error instanceof Failure && error.code === "INVALID_RESPONSE"
          ? { status: "unknown", recovery }
          : problem(error, true);
      for (const { index } of pending.values()) results[index] = { index, ...failure };
    }
    if (map)
      for (const [url, { index, type }] of pending) {
        const item: Fields = { index, media_type: type, status: "unknown", recovery };
        results[index] = item;
        if (!Object.hasOwn(map, url)) continue;
        try {
          const row = record(map[url]);
          if ((row.url !== undefined && row.url !== url) || !Number.isSafeInteger(row.ret_code)) continue;
          item.ret_code = row.ret_code;
          if (row.ret_code !== 0) {
            if (!row.media_id) results[index] = { index, ret_code: row.ret_code, status: "failed" };
          } else Object.assign(item, await receipt(api, target, path, row, type));
        } catch {
          /* A malformed sibling must never discard confirmed receipts. */
        }
      }
  }
  return { ...target, results, cancelled: api.signal.aborted };
}

export const imports = {
  ima_import_urls: tool(
    "导入 1 至 10 个公开 HTTPS 网页、微信文章或文件链接。逐项按零起始索引返回状态，文件按上传流程查重。",
    z.strictObject({
      ...targetFields,
      urls: z
        .array(z.string().min(1).max(8192))
        .min(1)
        .max(10)
        .describe("公开 HTTPS 地址，不传私密凭证或签名链接"),
    }),
    importUrls,
    true,
  ),
  ima_link_content: tool(
    "按官方 add_knowledge 关联已知 AI 会话 ID 或指定标题的网页、微信文章。会话关联仍待实测。",
    z.strictObject({
      ...targetFields,
      kind: z.enum(["session", "web"]).describe("会话 session 或网页 web"),
      content_id: id.describe("已有会话 ID 或公开 HTTPS 网页地址"),
      title: z.string().trim().min(1).max(512).describe("知识库中的显示标题"),
    }),
    async (api, { kind, content_id, title, ...target }) => {
      const path = await checkDestination(api, target);
      const media_type =
        kind === "session"
          ? 12
          : (await publicArticle(api, publicSource(api, content_id)))
            ? 6
            : await remote(api, content_id, async (response, url) => {
                if (!/^text\/html\b/i.test(response.headers.get("content-type") ?? ""))
                  throw new Failure("NOT_WEBPAGE", "文件链接请使用 ima_import_urls。");
                return assertPage(url);
              });
      try {
        const data = await api.post("add_knowledge", {
          ...target,
          title,
          media_type,
          [kind === "session" ? "session_info" : "web_info"]: { content_id },
        });
        return { ...target, media_type, ...(await receipt(api, target, path, data, media_type, title)) };
      } catch (error) {
        if (error instanceof Failure)
          throw new Failure(error.code, error.message, { ...target, ...problem(error, true) });
        throw error;
      }
    },
    true,
  ),
};
