export function config(env: NodeJS.ProcessEnv) {
  const clientId = env.IMA_OPENAPI_CLIENTID?.trim() ?? "";
  const apiKey = env.IMA_OPENAPI_APIKEY?.trim() ?? "";
  const configured = [clientId, apiKey].every(
    (value) =>
      /^[!-~]{1,4096}$/.test(value) &&
      !/[$<>{}]|^%.*%$|^your[_-]|^(?:IMA_OPENAPI_|replace[_-]?me|undefined|null|placeholder|changeme)/i.test(
        value,
      ),
  );
  const allowed = (env.IMA_ALLOWED_BASE_IDS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const writable = env.IMA_READ_ONLY === "false";
  const uploadRoot = writable ? (env.IMA_UPLOAD_ROOT?.trim() ?? "") : "";
  const downloadRoot = writable ? (env.IMA_DOWNLOAD_ROOT?.trim() ?? "") : "";
  const remote = env.IMA_ALLOW_REMOTE === "true";
  const mediaRead = !!downloadRoot || env.IMA_ALLOW_MEDIA_READ === "true";
  const enabled = env.IMA_TOOLS?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    clientId,
    apiKey,
    configured,
    writable,
    privateOnly: env.IMA_PRIVATE_BASE_ONLY === "true",
    managementEnabled: env.IMA_ENABLE_MANAGEMENT === "true",
    manage: writable && env.IMA_ENABLE_MANAGEMENT === "true",
    createBase: writable && env.IMA_ALLOW_CREATE_BASE === "true",
    allowed: new Set(allowed),
    uploadRoot,
    downloadRoot,
    remote,
    mediaRead,
    filePassword: env.IMA_FILE_PASSWORD ?? "",
    enabled: enabled ? new Set(enabled) : undefined,
  };
}

export type Config = ReturnType<typeof config>;

const mask = "[已隐藏]";
export const signedQuery =
  /[?&](?:q-sign[\w-]*|q-ak|sig(?:n|nature)?|token|auth(?:orization)?|access_token|security-token|expires|ossaccesskeyid|x-(?:amz|cos|oss)-[\w-]+)=/i;

// Bare URLs have no closing delimiter. A decimal point in prose is not a file extension.
function trailingText(url: string) {
  const last = url.slice(Math.max(url.lastIndexOf("&"), url.indexOf("?")));
  const value = last.slice(last.indexOf("=") + 1);
  const extension = signedQuery.test(last)
    ? -1
    : value.search(/\.[a-z][a-z0-9]{0,15}(?=$|[\p{Script=Han}\p{Extended_Pictographic}（])/iu);
  const tail = value.slice(Math.max(0, extension));
  const boundary = tail.search(/[\p{Script=Han}\p{Extended_Pictographic}（]/u);
  return boundary > 0 ? tail.slice(boundary) : "";
}

function redactLinks(text: string) {
  const scheme = /https?:\/\//gi;
  let copied = 0;
  const parts: string[] = [];
  for (let match = scheme.exec(text); match; match = scheme.exec(text)) {
    // Scan each target once. Punctuation in an explicit destination or a balanced filename is data.
    const markdown = text.slice(match.index - 2, match.index) === "](";
    const angle = text.charAt(match.index - 1) === "<";
    const closing: string[] = [];
    let end = scheme.lastIndex;
    for (; end < text.length; end++) {
      const ch = text.charAt(end);
      if (/[\s<>"'|\x60]/u.test(ch)) break;
      const bare = !markdown && !angle && closing.length === 0;
      if (bare && /[。，；！？、】」》*]/u.test(ch)) break;
      if (
        bare &&
        (ch === "h" || ch === "H") &&
        /\p{Script=Han}/u.test(text.charAt(end - 1)) &&
        /^https?:\/\//i.test(text.slice(end, end + 8))
      )
        break;
      if (ch === "(") closing.push(")");
      if (ch === "（") closing.push("）");
      if (ch === "[") closing.push("]");
      if ((ch === ")" || ch === "）" || ch === "]") && closing.pop() !== ch) break;
    }
    scheme.lastIndex = end;
    const url = text.slice(match.index, end);
    if (!signedQuery.test(url)) continue;
    const explicitEnd = (markdown && text[end] === ")") || (angle && text[end] === ">");
    parts.push(text.slice(copied, match.index), mask, explicitEnd ? "" : trailingText(url));
    copied = end;
  }
  return parts.join("") + text.slice(copied);
}

// Sanitize before pagination. Preserve table cells, code fences and adjacent Chinese prose.
export function redact(text: string, cfg: Config) {
  let safe = redactLinks(text);
  for (const secret of [cfg.apiKey, cfg.clientId, cfg.filePassword.length >= 8 ? cfg.filePassword : ""].sort(
    (a, b) => b.length - a.length,
  )) {
    if (secret) safe = safe.replaceAll(secret, mask);
  }
  return safe
    .replace(
      /(?<![\w-])((?:ima[-_]openapi[-_](?:clientid|apikey)|authorization|password|(?:tmp[_-]?)?secret[_-]?(?:id|key)|api[_-]?key|(?:session[_-]?|security[_-]?|access[_-]?)?token|q-signature|x-ima-[\w-]+|x-cos-security-token)["']?[ \t]*[:=][ \t]*["']?(?:(?:Basic|Bearer)[ \t]+)?)[a-z0-9._~+/%=:@&?!-]+/gi,
      "$1" + mask,
    )
    .replace(/\bBearer[ \t]+[a-z0-9._~+/%=-]+/gi, "Bearer " + mask);
}
