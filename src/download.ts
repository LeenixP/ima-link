import { createHash } from "node:crypto";
import * as z from "zod";
import { redact } from "./config.js";
import { mediaId, noteId, segment, tool } from "./fields.js";
import { openInput, saveOutput, temporary } from "./files.js";
import { formatFor } from "./formats.js";
import { type Api, Failure, type Fields, record } from "./http.js";
import { mediaInfo } from "./knowledge.js";
import { bytes, remote, transfer } from "./network.js";
import { preflight } from "./preflight.js";
import { contentPage, noteBody, revision } from "./structure.js";
import { sanitize } from "./sanitize.js";
import { readNote } from "./notes.js";

export const imageBlock = Symbol("MCP image");
export type WithImage = { [imageBlock]?: { type: "image"; mimeType: string; data: string } };
function access(data: Fields) {
  if (!data.url_info) throw new Failure("NO_ORIGINAL", "媒体未提供原件地址，请在 ima 客户端核对。");
  const info = record(data.url_info);
  if (typeof info.url !== "string" || !info.url) throw new Failure("NO_ORIGINAL", "媒体未提供原件地址。");
  return { url: info.url, headers: info.headers };
}

const readSchema = z.strictObject({
  media_id: mediaId,
  source: z
    .enum(["original", "summary", "parsed"])
    .default("original")
    .describe("读取原始文本或图片、明确的 summary 或 parsed_content 字段，不互相替代"),
  ...segment,
  revision,
});
async function read(api: Api, input: z.output<typeof readSchema>): Promise<Fields & WithImage> {
  const { media_id, source } = input;
  const data = await api.post("get_media_info", { media_id });
  const info = mediaInfo(data, media_id);
  if (source !== "original") {
    const field = source === "summary" ? "summary" : "parsed_content";
    const value = data[field];
    if (typeof value !== "string" && !(source === "parsed" && value && typeof value === "object"))
      throw new Failure("FIELD_UNAVAILABLE", "上游未提供该字段，不能用检索片段替代。", { field });
    const body =
      typeof value === "string" ? redact(value, api.cfg) : JSON.stringify(sanitize(value, api.cfg));
    return {
      media_id,
      media_type: info.media_type,
      source,
      field,
      format: typeof value === "string" ? "text" : "json",
      ...contentPage(body, input),
    };
  }
  if (info.note_id) return { ...info, source, ...(await readNote(api, { ...input, note_id: info.note_id })) };
  const type = info.media_type;
  if (![2, 5, 6, 7, 9, 13, 20].includes(type))
    throw new Failure("BINARY_MEDIA", "请通过受控下载获取原件。", { media_id, media_type: type });
  const link = access(data);
  return remote<Fields & WithImage>(
    api,
    link.url,
    async (response, url) => {
      const contentType = response.headers.get("content-type") ?? "";
      const mime = contentType.split(";")[0]?.toLowerCase().trim();
      if (type === 9) {
        const buf = await bytes(response, 5 * 1024 * 1024);
        const name = buf[0] === 137 ? "image.png" : buf[0] === 255 ? "image.jpg" : "image.webp";
        const checked = await temporary(async (file) => {
          await file.writeFile(buf);
          return preflight(file, name, api.signal);
        });
        return {
          media_id,
          media_type: type,
          source,
          mime: checked.mime,
          size: buf.length,
          [imageBlock]: { type: "image", mimeType: checked.mime, data: buf.toString("base64") },
        };
      }
      if (type === 5 && mime !== "text/csv" && !/\.csv$/i.test(String(data.file_name ?? url.pathname)))
        throw new Failure("BINARY_MEDIA", "Excel 二进制文件请下载后交由客户端读取。");
      const buf = await bytes(response, 10 * 1024 * 1024);
      const charset = contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ?? "utf-8";
      let text: string;
      try {
        text = new TextDecoder(charset, { fatal: true }).decode(buf);
        if (text.includes("\0")) throw new Error();
      } catch {
        throw new Failure("NOT_TEXT", "无法安全解码为文本，请下载原件。");
      }
      if (
        ![2, 6, 20].includes(type) &&
        (mime === "text/html" || /^\s*(?:<!doctype\s+html|<html\b)/i.test(text))
      )
        throw new Failure("UNEXPECTED_HTML", "文本资料返回网页，无法确认原文。");
      // Drop both a full echoed authorization header and its opaque token.
      for (const value of [...Object.values(record(link.headers ?? {})), ...url.searchParams.values()]) {
        if (typeof value === "string" && value.length >= 4) {
          text = text.replaceAll(value, "[已隐藏]");
          const token = value.replace(/^(?:Bearer|Basic) +/i, "");
          if (token.length >= 4 && token !== value) text = text.replaceAll(token, "[已隐藏]");
        }
      }
      return {
        media_id,
        media_type: type,
        source,
        format: mime === "text/html" || type === 20 ? "html" : "text",
        charset,
        ...contentPage(redact(text, api.cfg), input),
      };
    },
    link,
  );
}

const downloadItem = z.strictObject({
  media_id: mediaId,
  name: z.string().min(1).max(240).describe("输出目录下的文件名，匹配媒体扩展名，未知类型可用 .bin"),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional()
    .describe("可选已知 SHA256，校验失败不保存"),
});
async function download(api: Api, { media_id, name, sha256 }: z.output<typeof downloadItem>) {
  const data = await api.post("get_media_info", { media_id });
  const info = mediaInfo(data, media_id);
  const type = info.media_type;
  const format = formatFor(name);
  const webpage = type === 2 || type === 6;
  if (!/\.bin$/i.test(name) && !(webpage && format?.extension === "html") && format?.media_type !== type)
    throw new Failure("INVALID_EXTENSION", "输出名称与媒体类型不符。");
  const link = access(data);
  const max = 200 * 1024 * 1024;
  return saveOutput(api, name, (file) =>
    remote(
      api,
      link.url,
      async (response) => {
        if (!webpage && type !== 20 && /^text\/html\b/i.test(response.headers.get("content-type") ?? ""))
          throw new Failure("UNEXPECTED_HTML", "二进制或文本资料返回网页，未保存。");
        const hash = createHash("sha256"),
          md5 = createHash("md5");
        const size = await transfer(response, max, async (chunk) => {
          hash.update(chunk);
          md5.update(chunk);
          await file.writeFile(chunk, { signal: api.signal });
        });
        const expected = response.headers.get("content-md5");
        const etag = response.headers.get("etag")?.replace(/^"|"$/g, "");
        const digest = hash.digest("hex"),
          sum = md5.digest();
        const md5tag = etag && /^[a-f0-9]{32}$/i.test(etag) ? etag.toLowerCase() : undefined;
        if (
          (sha256 && digest !== sha256.toLowerCase()) ||
          (expected && sum.toString("base64") !== expected) ||
          (md5tag && sum.toString("hex") !== md5tag) ||
          (data.file_size !== undefined && Number(data.file_size) !== size)
        )
          throw new Failure("INTEGRITY_ERROR", "文件校验不一致，已停止保存。");
        if (format && !webpage) await preflight(file, name, api.signal, "download");
        return {
          media_id,
          media_type: type,
          size,
          sha256: digest,
          integrity: sha256
            ? "sha256"
            : expected || md5tag
              ? "md5"
              : response.headers.has("content-length")
                ? "length"
                : "computed_only",
        };
      },
      link,
    ),
  );
}

async function saveMany<T>(api: Api, items: T[], run: (item: T) => Promise<Fields>) {
  if (!api.cfg.downloadRoot) throw new Failure("DOWNLOAD_DISABLED", "未配置下载目录。");
  const results: Fields[] = [];
  for (const [index, item] of items.entries()) {
    if (api.signal.aborted) break;
    try {
      results.push({ index, status: "saved", ...(await run(item)) });
    } catch (error) {
      results.push({ index, status: "failed", code: error instanceof Failure ? error.code : "SAVE_FAILED" });
    }
  }
  return { total: items.length, processed: results.length, cancelled: api.signal.aborted, results };
}
export const downloads = {
  ima_read_media: tool(
    "读取获授权的笔记、文本、CSV、原始网页 HTML 或图片。二进制文档和音频请下载。摘要与解析字段需上游实际提供。",
    readSchema,
    read,
  ),
  ima_download_files: tool(
    "流式下载 1 至 20 个媒体原件到指定的独立目录。按索引报告，拒绝覆盖。",
    z.strictObject({
      files: z.array(downloadItem).min(1).max(20).describe("每项含 media_id、输出文件名 name 和可选 sha256"),
    }),
    (api, { files }) => saveMany(api, files, (item) => download(api, item)),
    true,
  ),
  ima_export_notes: tool(
    "导出 1 至 10 篇笔记的脱敏纯文本或格式 2 JSON 到指定的独立目录。",
    z.strictObject({
      notes: z
        .array(z.strictObject({ note_id: noteId, name: z.string().regex(/\.(?:txt|json)$/i) }))
        .min(1)
        .max(10)
        .describe("每项含 note_id、name，后缀 .txt 或 .json"),
    }),
    (api, { notes }) =>
      saveMany(api, notes, ({ note_id, name }) =>
        saveOutput(api, name, async (file) => {
          const json = /\.json$/i.test(name);
          const body = await noteBody(api, note_id, json ? "json" : "text");
          await file.writeFile(body, { signal: api.signal });
          return {
            note_id,
            size: Buffer.byteLength(body),
            sha256: createHash("sha256").update(body).digest("hex"),
          };
        }),
      ),
    true,
  ),
  ima_validate_file: tool(
    "在已授权上传目录内检查单个本地文件类型、签名、大小和音频时长，不发往腾讯。",
    z.strictObject({
      path: z.string().min(1).max(32767).describe("允许上传目录内的文件路径"),
    }),
    async (api, { path }) => {
      const file = await openInput(api, path);
      try {
        return { ...(await preflight(file, path, api.signal)) };
      } finally {
        await file.close();
      }
    },
  ),
};
