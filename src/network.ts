import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { get } from "node:https";
import { Readable } from "node:stream";
import { type Api, Failure, record } from "./http.js";
import { signedQuery } from "./config.js";

function blocked(): never {
  throw new Failure("URL_DENIED", "仅允许安全的公网 HTTPS 请求，不跟随重定向或转发 OpenAPI 认证信息。");
}
const reserved = new BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
  ["168.63.129.16", 32],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  reserved.addSubnet(prefix, bits, isIP(prefix) === 4 ? "ipv4" : "ipv6");

function isPublic(ip: string) {
  if (isIP(ip) === 4) return !reserved.check(ip);
  return isIP(ip) === 6 && /^[23][0-9a-f]{3}:/i.test(ip) && !ip.includes("%") && !reserved.check(ip, "ipv6");
}

export function safeUrl(api: Api, raw: string) {
  if (raw.length > 16384 || /[\\\p{Cc}]/u.test(raw) || !URL.canParse(raw)) blocked();
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    isIP(url.hostname) ||
    !/^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(url.hostname) ||
    /(?:^|\.)(localhost|local|internal|home|lan|arpa|onion|test)$/i.test(url.hostname)
  )
    blocked();
  for (const secret of [api.cfg.clientId, api.cfg.apiKey]) {
    if (secret && (raw.includes(secret) || raw.includes(encodeURIComponent(secret)))) blocked();
  }
  return url;
}
export function publicSource(api: Api, raw: string) {
  const url = safeUrl(api, raw);
  for (const key of url.searchParams.keys()) {
    if (
      signedQuery.test("?" + key + "=") ||
      /^(?:key|api_?key|password|code|credential|ticket|sessionid|secret)$/i.test(key)
    )
      blocked();
  }
  return url;
}
async function resolvePublic(api: Api, url: URL, signal: AbortSignal) {
  const pending =
    api.transport.lookup?.(url.hostname) ??
    lookup(url.hostname, { all: true }).then((rows) => rows.map((row) => row.address));
  const addresses = await new Promise<string[]>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    if (signal.aborted) stop();
  });
  if (!addresses.length || !addresses.every(isPublic)) blocked();
  return addresses.find((ip) => isIP(ip) === 4) ?? addresses[0] ?? blocked();
}

// An official WeChat article is already classified by its exact host and
// resource path. Tencent imports the URL itself. No browser session or local
// GET of a login/verification redirect is required.
export async function publicArticle(api: Api, url: URL) {
  if (
    url.hostname !== "mp.weixin.qq.com" ||
    !(
      /^\/s\/[\w-]+\/?$/.test(url.pathname) ||
      (url.pathname === "/s" && url.searchParams.has("__biz") && url.searchParams.has("mid"))
    )
  )
    return false;
  if (!api.cfg.remote) throw new Failure("REMOTE_DISABLED", "未启用公网链接导入。");
  try {
    await resolvePublic(api, url, AbortSignal.any([api.signal, AbortSignal.timeout(8000)]));
    return true;
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(api.signal.aborted ? "CANCELLED" : "REMOTE_FAILED", "无法确认公众号来源。");
  }
}

// Connect to the validated address only. Retain the original Host/SNI for TLS.
// A new socket per destination prevents connection pooling across trust boundaries.
function pinned(
  url: URL,
  address: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = get(
      {
        hostname: address,
        servername: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        agent: false,
        headers: { ...headers, host: url.hostname, "accept-encoding": "identity" },
        signal,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy();
          reject(new Failure("REMOTE_HTTP", "远端拒绝或重定向了读取请求。", { http_status: res.statusCode }));
          return;
        }
        const safe = new Headers();
        for (const key of [
          "content-type",
          "content-length",
          "content-disposition",
          "content-encoding",
          "content-md5",
          "etag",
        ]) {
          const value = res.headers[key];
          if (typeof value === "string") safe.set(key, value);
        }
        resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { headers: safe }));
      },
    );
    request.on("error", reject);
    request.setTimeout(30000, () => request.destroy(new Error("idle")));
  });
}

export async function remote<T>(
  api: Api,
  raw: string,
  consume: (response: Response, url: URL) => Promise<T>,
  media?: { headers?: unknown },
) {
  if (media ? !api.cfg.mediaRead : !api.cfg.remote)
    throw new Failure("REMOTE_DISABLED", "未启用相应的远程读取权限。");
  const url = safeUrl(api, raw);
  const headers: Record<string, string> = {};
  if (media?.headers != null) {
    for (const [key, value] of Object.entries(record(media.headers))) {
      if (
        !/(?:^|\.)ima\.(?:qq|myqcloud)\.com$|^[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/i.test(
          url.hostname,
        ) ||
        !/^(?:authorization|x-cos-security-token|x-cos-date|x-ima-[\w-]+|accept|referer|user-agent)$/i.test(
          key,
        ) ||
        typeof value !== "string" ||
        /[^\x20-\x7e]/.test(value) ||
        [api.cfg.apiKey, api.cfg.clientId].some((s) => s && value.includes(s))
      )
        blocked();
      headers[key.toLowerCase()] = value;
    }
  }
  const timeout = AbortSignal.timeout(api.transport.timeoutMs ?? 300000);
  const signal = AbortSignal.any([api.signal, timeout]);
  let response: Response | undefined;
  try {
    signal.throwIfAborted();
    await api.progress("HTTPS GET");
    const address = await resolvePublic(api, url, signal);
    signal.throwIfAborted();
    response = await (api.transport.external ?? pinned)(url, address, headers, signal);
    const encoding = response.headers.get("content-encoding");
    if (response.status !== 200 || !response.body || (encoding && encoding !== "identity")) blocked();
    return await consume(response, url);
  } catch (error) {
    if (api.signal.aborted) throw new Failure("CANCELLED", "操作已取消。");
    if (timeout.aborted) throw new Failure("TIMEOUT", "远程读取超时。");
    if (error instanceof Failure) throw error;
    throw new Failure("REMOTE_FAILED", "无法读取远程内容，请核对链接、网络或媒体访问权限。");
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}

export async function transfer(response: Response, max: number, write: (chunk: Buffer) => Promise<void>) {
  const expected = response.headers.get("content-length");
  const tooLarge = () => new Failure("FILE_TOO_LARGE", "远程内容超过大小限制。");
  if (expected && Number(expected) > max) throw tooLarge();
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) blocked();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > max) throw tooLarge();
      await write(Buffer.from(part.value));
    }
    if (size === 0 || (expected !== null && Number(expected) !== size))
      throw new Failure("LENGTH_MISMATCH", "远程内容为空或长度不一致。");
    return size;
  } finally {
    reader.releaseLock();
  }
}
export async function bytes(response: Response, max: number) {
  const chunks: Buffer[] = [];
  await transfer(response, max, async (chunk) => {
    chunks.push(chunk);
  });
  return Buffer.concat(chunks);
}
export async function remoteBytes(api: Api, url: string, maxBytes: number, expectedImage = false) {
  return remote(api, url, async (response) => {
    const data = await bytes(response, maxBytes);
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (
      expectedImage &&
      mime !== (data[0] === 137 ? "image/png" : data[0] === 255 ? "image/jpeg" : "image/webp")
    )
      throw new Failure("IMAGE_MIME", "远程图片类型与响应声明不一致。");
    return data;
  });
}
