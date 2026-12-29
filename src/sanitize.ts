import { type Config, redact } from "./config.js";
import { Failure } from "./http.js";

// Apply to decoded, untrusted documents before any pagination or export.
// Never project a raw upstream media response into MCP.
const hidden =
  /^(?:proto|prototype|constructor|urlinfo|(?:request|response|http)?headers?|authorization|proxyauthorization|cookies?|setcookie|(?:cos)?credentials?|(?:tmp)?secret(?:id|key)?|(?:access|session|security|refresh|api|cos|id)?token|apikey|password|clientid|coskey|signedurl|downloadurl|(?:q)?signature|(?:xcos|xima|xamz|imaopenapi).*)$/i;
export function sanitize(value: unknown, cfg: Config): unknown {
  let visited = 0;
  function scrub(item: unknown, depth: number): unknown {
    if (++visited > 500000 || depth > 80) throw new Failure("DOCUMENT_LIMIT", "结构超出安全解析上限。");
    if (typeof item === "string") return redact(item, cfg);
    if (Array.isArray(item)) return item.map((v) => scrub(v, depth + 1));
    if (item && typeof item === "object") {
      const result: Record<string, unknown> = Object.create(null);
      for (const [key, val] of Object.entries(item)) {
        const normalized = key.replace(/[^A-Za-z]/g, "");
        if (
          hidden.test(normalized) ||
          /(?:token|authorization|credentials?|secretkey|signature)$/i.test(normalized)
        )
          continue;
        if (key === "url" && (item as Record<string, unknown>).type === "cloud_image") {
          result[key] = "[已隐藏]";
          continue;
        }
        result[redact(key, cfg)] = scrub(val, depth + 1);
      }
      return result;
    }
    return item;
  }
  return scrub(value, 0);
}
