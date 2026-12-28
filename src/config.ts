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
  return { clientId, apiKey, configured, writable: env.IMA_READ_ONLY === "false", allowed: new Set(allowed) };
}

export type Config = ReturnType<typeof config>;

// Sanitize before pagination. Preserve table cells, code fences and adjacent Chinese prose.
export function redact(text: string, cfg: Config) {
  const mask = "[已隐藏]";
  let safe = text
    .replace(/https?:\/\/[^\s<>"'|)。，；！？、（）\x60\u4e00-\u9fff]+/gi, (url) =>
      /[?&](?:q-sign[^=]*|q-ak|sig(?:nature)?|token|auth(?:orization)?|access_token|security-token|expires|ossaccesskeyid|x-(?:amz|cos|oss)-[\w-]+)=/i.test(
        url,
      )
        ? mask
        : url,
    )
    .replace(
      /((?:["']?)(?:ima[-_]openapi[-_](?:clientid|apikey)|authorization|(?:tmp)?secret[_-]?(?:id|key)|api[_-]?key|(?:session[_-]?|security[_-]?|access[_-]?)?token|q-signature|x-cos-security-token)["']?[ \t]*[:=][ \t]*["']?(?:Bearer[ \t]+)?)[a-z0-9._~+/%=:@&?-]+/gi,
      "$1" + mask,
    )
    .replace(/\bBearer[ \t]+[a-z0-9._~+/%=-]+/gi, "Bearer " + mask);
  for (const secret of [cfg.apiKey, cfg.clientId].sort((a, b) => b.length - a.length)) {
    if (secret) safe = safe.replaceAll(secret, mask);
  }
  return safe;
}
