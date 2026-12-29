import { temporary } from "./files.js";
import { type Api, Failure, record } from "./http.js";
import { bytes, remote, safeUrl } from "./network.js";
import { preflight } from "./preflight.js";

export const imageBlock = Symbol("MCP image");
export type WithImage = { [imageBlock]?: { type: "image"; mimeType: string; data: string } };

export async function imageResult(api: Api, buf: Buffer, declared?: string) {
  const name = buf[0] === 137 ? "image.png" : buf[0] === 255 ? "image.jpg" : "image.webp";
  const checked = await temporary(async (file) => {
    await file.writeFile(buf, { signal: api.signal });
    return preflight(file, name, api.signal);
  });
  if (declared && checked.mime !== declared) throw new Failure("IMAGE_MIME", "图片类型和签名不同。");
  if ("cleanup_failed" in checked && checked.cleanup_failed)
    throw new Failure("CLEANUP_FAILED", "图片核验临时文件未能清理。");
  return {
    mime: checked.mime,
    size: buf.length,
    [imageBlock]: { type: "image" as const, mimeType: checked.mime, data: buf.toString("base64") },
  };
}

// Only the exact selected cloud_image may be fetched. Never treat arbitrary
// user-supplied markdown links or embedded text as authorization to browse.
export async function readInlineImage(api: Api, raw: unknown, visible: unknown) {
  const image = record(raw);
  if (
    !api.cfg.mediaRead ||
    image.type !== "cloud_image" ||
    image.mediaType !== 9 ||
    typeof image.id !== "string" ||
    !image.id ||
    record(visible).id !== image.id ||
    typeof image.url !== "string"
  )
    throw new Failure("NOT_IMAGE", "此节点不是已核实的图片块。");
  const max = 5 * 1024 * 1024;
  const prefix = /^data:(image\/(?:png|webp|jpeg));base64,/i.exec(image.url);
  if (prefix) {
    const encoded = image.url.slice(prefix[0].length);
    if (encoded.length > Math.ceil(max / 3) * 4) throw new Failure("FILE_TOO_LARGE", "图片超过预览上限。");
    const data = Buffer.from(encoded, "base64");
    if (data.length > max || data.toString("base64") !== encoded)
      throw new Failure("INVALID_FILE", "图片编码无效。");
    return imageResult(api, data, prefix[1]?.toLowerCase());
  }
  const url = safeUrl(api, image.url);
  if (!/\.ima\.myqcloud\.com$/.test(url.hostname) || !url.searchParams.has("sign"))
    throw new Failure("URL_DENIED", "未确认图片为腾讯授权资源。");
  return remote(api, image.url, async (r) => imageResult(api, await bytes(r, max)), {});
}
