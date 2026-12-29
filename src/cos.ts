import { createHash, createHmac } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import https from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type Api, Failure, record } from "./http.js";

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function invalidCredential(): never {
  throw new Failure("COS_INVALID_CREDENTIAL", "COS 临时凭证缺失或格式异常。");
}

function field(value: unknown, pattern: RegExp) {
  if (typeof value !== "string" || !pattern.test(value)) invalidCredential();
  return value;
}

function timestamp(value: unknown) {
  const seconds = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) invalidCredential();
  return seconds;
}

// ima-skills 1.1.11 signs the unescaped object path and two canonical headers.
// The URL, in contrast, needs a percent-encoded path, with no query or fragment.
function signedPut(raw: unknown, size: number, mime: string) {
  const data = record(raw);
  const bucket = field(data.bucket_name, label);
  const region = field(data.region, label);
  const key = field(data.cos_key, /^[^\p{Cc}\\]+$/u);
  const parts = key.split("/");
  if (parts.some((p) => p === "." || p === "..") || Buffer.byteLength(key) > 1024) invalidCredential();
  const host = bucket + ".cos." + region + ".myqcloud.com";
  const url = "https://" + host + "/" + parts.map(encodeURIComponent).join("/");
  const secretId = field(data.secret_id, /^[a-zA-Z0-9_-]+$/);
  const secretKey = field(data.secret_key, /^[!-~]+$/);
  const token = field(data.token, /^[!-~]+$/);
  const start = timestamp(data.start_time);
  const end = timestamp(data.expired_time);
  const now = Math.floor(Date.now() / 1000);
  if (end <= now) throw new Failure("COS_EXPIRED", "COS 临时凭证已过期。");
  if (start > now || end <= start) invalidCredential();

  const period = start + ";" + end;
  const canonical = "put\n/" + key + "\n\ncontent-length=" + size + "&host=" + host + "\n";
  const digest = createHash("sha1").update(canonical).digest("hex");
  const signingKey = createHmac("sha1", secretKey).update(period).digest("hex");
  const signature = createHmac("sha1", signingKey)
    .update("sha1\n" + period + "\n" + digest + "\n")
    .digest("hex");
  const authorization =
    "q-sign-algorithm=sha1&q-ak=" +
    secretId +
    "&q-sign-time=" +
    period +
    "&q-key-time=" +
    period +
    "&q-header-list=content-length;host&q-url-param-list=&q-signature=" +
    signature;
  return {
    url,
    key,
    headers: {
      authorization,
      "x-cos-security-token": token,
      "content-length": String(size),
      "content-type": mime,
    },
  };
}

// Unlike a remote file GET, this is a signed PUT to a fixed COS service host.
// No proxies, redirects, global fetch hooks or OpenAPI headers.
function httpsPut(
  url: string,
  headers: Record<string, string>,
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
) {
  return new Promise<Response>((resolve, reject) => {
    const req = https.request(url, { method: "PUT", headers, agent: false, signal }, (res) => {
      const status = res.statusCode ?? 500;
      if (status < 200 || status > 599) {
        res.destroy();
        reject(new Failure("COS_INVALID_RESPONSE", "COS 回执异常。"));
        return;
      }
      if (![200, 201, 204].includes(status)) {
        res.destroy();
        resolve(new Response(null, { status }));
        return;
      }
      const etag = res.headers.etag;
      const stream = status === 204 ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
      if (!stream) res.resume();
      const response = new Response(stream, { status, headers: etag ? { etag } : {} });
      void sent.then(() => resolve(response), reject);
    });
    req.on("error", reject);
    const sent = pipeline(body, req, { signal });
    void sent.catch(reject);
  });
}

// The caller owns the descriptor. Positional reads avoid both pathname races
// and changes to the file offset made by preflight or a remote downloader.
export async function putObject(
  api: Api,
  file: FileHandle,
  { size, mime }: { size: number; mime: string },
  credential: unknown,
) {
  const { url, headers, key } = signedPut(credential, size, mime);
  const sentFields = [url, key, headers.authorization, headers["x-cos-security-token"]];
  if (
    [api.cfg.clientId, api.cfg.apiKey, api.cfg.filePassword].some(
      (secret) =>
        secret &&
        sentFields.some(
          (field) =>
            field === secret ||
            (secret.length >= 8 && (field.includes(secret) || field.includes(encodeURIComponent(secret)))),
        ),
    )
  )
    invalidCredential();
  const timeout = AbortSignal.timeout(api.transport.timeoutMs ?? 300_000);
  const stop = new AbortController();
  const signal = AbortSignal.any([api.signal, timeout, stop.signal]);
  const md5 = createHash("md5");
  let sent = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        signal.throwIfAborted();
        if (sent === size) return controller.close();
        const block = Buffer.alloc(Math.min(64 * 1024, size - sent));
        const { bytesRead } = await file.read(block, 0, block.length, sent);
        signal.throwIfAborted();
        if (!bytesRead) throw new Failure("FILE_CHANGED", "文件在上传过程中发生变化。");
        const bytes = block.subarray(0, bytesRead);
        md5.update(bytes);
        sent += bytesRead;
        controller.enqueue(bytes);
      },
    },
    { highWaterMark: 0 },
  );
  const options: RequestInit & { duplex: "half" } = {
    method: "PUT",
    redirect: "manual",
    credentials: "omit",
    duplex: "half",
    signal,
    headers,
    body,
  };
  let response: Response | undefined;
  try {
    signal.throwIfAborted();
    response = await (api.transport.fetch
      ? api.transport.fetch(url, options)
      : httpsPut(url, headers, body, signal));
    signal.throwIfAborted();
    const { status } = response;
    if (status === 401 || status === 403) throw new Failure("COS_DENIED", "COS 拒绝临时凭证。");
    if (status >= 300 && status < 400) throw new Failure("COS_REDIRECT", "已拒绝 COS 重定向。");
    if (status >= 400 && status < 500 && status !== 408) throw new Failure("COS_REJECTED", "COS 拒绝上传。");
    if (![200, 201, 204].includes(status) || sent !== size)
      throw new Failure("COS_OUTCOME_UNKNOWN", "未确认 COS 已接收原始文件。");
    // A normal PutObject has an empty response. Never expose XML error bodies.
    if (response.body) {
      const reader = response.body.getReader();
      const cancel = () => void reader.cancel().catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      try {
        if (!(await reader.read()).done) throw new Failure("COS_INVALID_RESPONSE", "COS 回执异常。");
      } finally {
        signal.removeEventListener("abort", cancel);
        reader.releaseLock();
      }
    }
    const etag = response.headers.get("etag")?.replace(/^"|"$/g, "");
    if (etag && /^[\da-f]{32}$/i.test(etag) && md5.digest("hex") !== etag.toLowerCase())
      throw new Failure("COS_INTEGRITY", "COS 回执校验值与上传内容不一致。");
    signal.throwIfAborted();
    return key;
  } catch (error) {
    if (api.signal.aborted) throw new Failure("CANCELLED", "上传已取消。");
    if (timeout.aborted) throw new Failure("COS_TIMEOUT", "COS 上传超时。");
    if (error instanceof Failure) throw error;
    throw new Failure("COS_OUTCOME_UNKNOWN", "COS 连接中断，无法确认上传结果。");
  } finally {
    stop.abort();
    void response?.body?.cancel().catch(() => {});
    void body.cancel().catch(() => {});
  }
}
