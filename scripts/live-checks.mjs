// No environment, filesystem or network access. All inputs may be untrusted.
import { createHash } from "node:crypto";

export const marker = "IMALINK-3576";
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const validId = (id) =>
  typeof id === "string" && id !== "0" && /^[^\s,\p{Cc}\p{Cs}]{1,2048}$/u.test(id);
const object = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const present = (s) => typeof s === "string" && !!s.trim() && s.isWellFormed();

// Only locally defined reasons may reach the report. Never print an exception,
// SDK message, ID, path, URL, reference, hash, status string or arbitrary code.
export class CheckError extends Error {
  constructor(reason, status = "failed") {
    super(reason);
    this.status = status;
  }
}
export function check(condition, reason, status) {
  if (!condition) throw new CheckError(reason, status);
}
export function failure(error) {
  return error instanceof CheckError
    ? { status: error.status, reason: error.message }
    : { status: "failed", reason: "LIVE_CHECK_FAILED" };
}
const codes = new Set([
  "AUTH_FAILED",
  "RATE_LIMITED",
  "NOT_CONFIGURED",
  "CANCELLED",
  "TIMEOUT",
  "BASE_NOT_ALLOWED",
  "INVALID_RESPONSE",
  "INVALID_INPUT",
  "IDENTITY_CONFLICT",
  "NOTE_CHANGED",
  "INVALID_NOTE_JSON",
  "FIELD_UNAVAILABLE",
  "NO_ORIGINAL",
  "BINARY_MEDIA",
  "NOT_TEXT",
  "INTEGRITY_ERROR",
  "PATH_DENIED",
  "INVALID_FILE",
  "FILE_TOO_LARGE",
  "UNSUPPORTED_MEDIA",
  "FILE_EXISTS",
  "READ_ONLY",
  "UPSTREAM_ERROR",
  "WRITE_OUTCOME_UNKNOWN",
  "COS_OUTCOME_UNKNOWN",
  "COS_TIMEOUT",
  "COS_FAILED",
  "NETWORK",
  "UPSTREAM_UNAVAILABLE",
  "REDIRECT",
  "PERMISSION_DENIED",
  "HTTP_ERROR",
  "BUSINESS_ERROR",
  "RESPONSE_TOO_LARGE",
  "UNEXPECTED_HTML",
  "INVALID_CURSOR",
  "REMOTE_FAILED",
  "SAVE_FAILED",
  "IMAGE_RENDER_UNVERIFIED",
  "CONTENT_MISMATCH",
  "NO_APPEND_DELTA",
  "FOLDER_UNCONFIRMED",
]);
export const safeCode = (code) => (codes.has(code) ? code : "TOOL_FAILED");
export const mustStop = (reason) =>
  [
    "AUTH_FAILED",
    "RATE_LIMITED",
    "NOT_CONFIGURED",
    "CANCELLED",
    "TIMEOUT",
    "BASE_NOT_ALLOWED",
    "IDENTITY_CONFLICT",
    "WRITE_OUTCOME_UNKNOWN",
    "COS_OUTCOME_UNKNOWN",
    "COS_TIMEOUT",
    "PERMISSION_DENIED",
    "RECONCILE_BEFORE_CONTINUING",
    "TRANSPORT_FAILED",
    "INVALID_RECEIPT",
  ].includes(reason);

export function reporter(emit) {
  const counts = { passed: 0, failed: 0, missing: 0, unverified: 0 };
  let observations = 0;
  function record(event, status, fields = {}) {
    check(Object.hasOwn(counts, status), "INVALID_CHECK");
    counts[status]++;
    emit({ event, status, ...fields });
  }
  function observe(event, fields) {
    observations++;
    emit({ event, ...fields });
  }
  function finish() {
    const status = counts.failed
      ? "failed"
      : counts.missing
        ? "missing"
        : counts.unverified || !counts.passed
          ? "unverified"
          : "passed";
    const exit_code = status === "passed" ? 0 : status === "failed" ? 1 : 2;
    emit({ event: "summary", status, ...counts, observations, exit_code });
    return exit_code;
  }
  return { record, observe, finish };
}

// The inventory is an independent acceptance baseline. Do not use a remote
// extension to construct a path or let an empty/short registry count as success.
const types = {
  pdf: 1,
  doc: 3,
  docx: 3,
  ppt: 4,
  pptx: 4,
  xls: 5,
  xlsx: 5,
  csv: 5,
  md: 7,
  markdown: 7,
  png: 9,
  jpg: 9,
  jpeg: 9,
  webp: 9,
  txt: 13,
  xmind: 14,
  mp3: 15,
  m4a: 15,
  wav: 15,
  aac: 15,
  html: 20,
  epub: 21,
};
export function extensions(raw) {
  const items =
    raw === undefined
      ? Object.keys(types)
      : raw.split(",").map((s) => s.trim().toLowerCase().replace(/^\./, ""));
  check(
    items.every((s) => Object.hasOwn(types, s)) && new Set(items).size === items.length,
    "INVALID_EXTENSIONS",
  );
  return items.map((extension) => ({ extension, media_type: types[extension] }));
}
export function publicUrls(raw) {
  let urls;
  try {
    urls = JSON.parse(raw ?? "[]");
  } catch {
    throw new CheckError("INVALID_URLS");
  }
  check(Array.isArray(urls) && urls.length >= 2 && urls.length <= 11, "PUBLIC_TEST_URLS_REQUIRED", "missing");
  const seen = new Set();
  for (const value of urls) {
    check(
      present(value) && value.length <= 8192 && /^https:\/\/[^\s\\]+$/i.test(value) && URL.canParse(value),
      "INVALID_URLS",
    );
    const url = new URL(value);
    check(
      !url.username &&
        !url.password &&
        !url.port &&
        !url.hash &&
        !seen.has(url.href) &&
        ![...url.searchParams.keys()].some((k) =>
          /(?:token|secret|password|cookie|signature|^sig$|^sign$|auth|api[-_]?key|q-sign|q-ak|expires|^x-(?:cos|oss|amz)-)/i.test(
            k,
          ),
        ),
      "INVALID_URLS",
    );
    seen.add(url.href);
  }
  return urls;
}

const phoneKinds = new Set(["phone", "linked", "multi"]);
const extraFields = ["speaker", "timestamp", "remark", "second_recording", "ai_summary", "overview"];
const refKeys = new Set([
  "kind",
  "transcript",
  "minutes",
  "unique",
  "media_id",
  "from_ms",
  "before_ms",
  "transcript_paths",
  "minutes_paths",
  ...extraFields,
]);
export function references(input) {
  check(object(input), "INVALID_REFERENCE");
  const refs = Object.entries(input);
  check(refs.length > 0, "PHONE_REFERENCE_REQUIRED", "missing");
  check(refs.length <= 20, "INVALID_REFERENCE");
  for (const [id, ref] of refs) {
    check(validId(id) && object(ref) && Object.keys(ref).every((k) => refKeys.has(k)), "INVALID_REFERENCE");
    check(ref.kind, "SAMPLE_KIND_REQUIRED", "missing");
    check(phoneKinds.has(ref.kind) || ref.kind === "markdown" || ref.kind === "audio", "INVALID_SAMPLE_KIND");
    if (!phoneKinds.has(ref.kind)) {
      check(Object.keys(ref).length === 1, "INVALID_CONTROL");
      continue;
    }
    if (ref.kind === "linked") check(validId(ref.media_id), "LINKED_MEDIA_REQUIRED", "missing");
    else check(ref.media_id === undefined, "INVALID_REFERENCE");
    for (const field of ["transcript", "minutes", "unique", ...extraFields]) {
      if (ref[field] !== undefined) check(present(ref[field]), "INVALID_REFERENCE");
    }
    if (ref.from_ms !== undefined || ref.before_ms !== undefined) {
      check(
        Number.isSafeInteger(ref.from_ms) &&
          ref.from_ms >= 0 &&
          Number.isSafeInteger(ref.before_ms) &&
          ref.from_ms < ref.before_ms,
        "INVALID_TIME_RANGE",
      );
    }
    for (const field of ["transcript_paths", "minutes_paths"]) {
      const paths = ref[field];
      if (paths === undefined) continue;
      check(
        Array.isArray(paths) &&
          paths.length > 0 &&
          paths.length <= 5000 &&
          new Set(paths).size === paths.length &&
          paths.every(
            (p) => typeof p === "string" && p.length <= 2048 && /^(?:\/(?:[^~/]|~[01])*)*$/u.test(p),
          ),
        "INVALID_POINTERS",
      );
    }
    if (ref.transcript && ref.minutes) {
      const t = normalize(ref.transcript);
      const m = normalize(ref.minutes);
      check(!t.includes(m) && !m.includes(t), "INDISTINGUISHABLE_REFERENCES");
      if (ref.unique)
        check(t.includes(normalize(ref.unique)) && !m.includes(normalize(ref.unique)), "INVALID_UNIQUE");
      if (ref.second_recording)
        check(
          t.includes(normalize(ref.second_recording)) &&
            !m.includes(normalize(ref.second_recording)) &&
            ref.unique !== ref.second_recording,
          "INVALID_SECOND_RECORDING",
        );
    }
  }
  check(
    refs.some(([, ref]) => phoneKinds.has(ref.kind)),
    "PHONE_REFERENCE_REQUIRED",
    "missing",
  );
  return refs;
}

function normalize(text) {
  return text.replace(/\r\n?/g, "\n").trim();
}
// Only compare literal values. Do not count JSON keys, previews, summaries,
// highlights, titles, or an arbitrary concatenation of unrelated blocks.
const excluded = /^(?:summary|abstract|title|preview|highlight(?:_?content|_?info)?|excerpt|cover_image)$/i;
export function strings(root) {
  const values = [];
  function visit(value) {
    if (typeof value === "string") values.push(normalize(value));
    else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) if (!excluded.test(key)) visit(child);
    }
  }
  visit(root);
  return values;
}
function atPointer(root, pointer) {
  let node = root;
  for (const token of pointer.split("/").slice(1)) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!node || typeof node !== "object" || excluded.test(key) || !Object.hasOwn(node, key)) return;
    node = node[key];
  }
  return typeof node === "string" ? node : undefined;
}
export function comparePhone(root, ref, json) {
  const values = strings(root);
  const comparison = {};
  const anchors = {};
  for (const field of ["transcript", "minutes", "unique", ...extraFields]) {
    if (!ref[field]) continue;
    const expected = normalize(ref[field]);
    const paths = json && ref[field + "_paths"];
    let candidates = values;
    if (paths) {
      const parts = paths.map((path) => atPointer(root, path));
      candidates = parts.every(present) ? [normalize(parts.join("\n"))] : [];
    }
    comparison[field] = candidates.some((text) => (paths ? text === expected : text.includes(expected)));
    if (field === "transcript" || field === "minutes") {
      const chars = Array.from(expected);
      const n = Math.max(1, Math.min(24, Math.floor(chars.length / 3)));
      anchors[field] = [0, Math.floor((chars.length - n) / 2), chars.length - n].map((start) => {
        const fragment = chars.slice(start, start + n).join("");
        return candidates.some((text) => text.includes(fragment));
      });
    }
  }
  const reference_provided = !!ref.transcript && !!ref.minutes;
  const reference_matched =
    reference_provided && comparison.transcript === true && comparison.minutes === true;
  return { reference_provided, reference_matched, matched_reference: reference_matched, comparison, anchors };
}
export function phoneVerdict(ref, results) {
  const matched = (field) => results.some((r) => r.comparison[field] === true);
  const required = ["transcript", "minutes", "unique"];
  if (ref.kind === "multi") required.push("second_recording");
  const missing = required.some((k) => !ref[k]);
  const mismatch = [...new Set([...required, ...extraFields])].some((k) => ref[k] && !matched(k));
  return {
    status: missing ? "missing" : results.length !== 2 ? "unverified" : mismatch ? "failed" : "passed",
    transcript_matched: matched("transcript"),
    minutes_matched: matched("minutes"),
    reference_provided: !!ref.transcript && !!ref.minutes,
    reference_matched: matched("transcript") && matched("minutes"),
    missing_reference: missing,
    sources_checked: results.length,
  };
}

export async function pages(call, tool, params, key, cursor = "") {
  const items = [],
    seen = new Set();
  for (let i = 0; i < 10; i++) {
    check(!seen.has(cursor), "CURSOR_CYCLE");
    seen.add(cursor);
    const page = await call(tool, { ...params, cursor });
    check(Array.isArray(page[key]), "INVALID_PAGE");
    if (tool === "list_knowledge" && page.current_path !== undefined) {
      const path = page.current_path;
      const target = params.folder_id ?? params.knowledge_base_id;
      check(
        Array.isArray(path) &&
          (path.length === 0
            ? !params.folder_id
            : path[0].folder_id === params.knowledge_base_id &&
              path.at(-1).folder_id === target &&
              new Set(path.map((p) => p.folder_id)).size === path.length &&
              path.every(
                (p, j) => !j || !p.parent_folder_id || p.parent_folder_id === path[j - 1].folder_id,
              )),
        "IDENTITY_CONFLICT",
      );
    }
    items.push(...page[key]);
    if (page.is_end === true || (tool === "search_knowledge" && page.pagination === "not_provided"))
      return items;
    check(page.is_end === false && present(page.next_cursor), "MISSING_CURSOR");
    cursor = page.next_cursor;
  }
  throw new CheckError("PAGE_LIMIT");
}

// An end flag alone cannot establish a complete read. Pin every page to
// the identity, representation, revision, total code points and digest.
export async function complete(call, tool, args, expected = {}, max_chars = 32000, first) {
  let offset = 0,
    revision = expected.revision,
    total = expected.total_chars;
  const chunks = [];
  for (let page = 1; page <= 1100; page++) {
    const part = page === 1 && first ? first : await call(tool, { ...args, offset, max_chars, revision });
    for (const key of ["note_id", "media_id", "source", "media_type", "field"]) {
      const expectedId = args[key] ?? expected[key];
      if (expectedId !== undefined) check(part[key] === expectedId, "IDENTITY_CONFLICT");
    }
    const format = tool === "get_note_structure" ? "json" : tool === "read_media" ? expected.format : "text";
    check(
      part.format === format && typeof part.content === "string" && part.content.isWellFormed(),
      "FORMAT_MISMATCH",
    );
    revision ??= part.revision;
    total ??= part.total_chars;
    const n = Array.from(part.content).length;
    check(
      typeof revision === "string" &&
        revision === part.revision &&
        total === part.total_chars &&
        Number.isSafeInteger(total) &&
        total >= 0 &&
        n <= max_chars &&
        part.offset === offset &&
        part.next_offset === offset + n &&
        part.next_offset <= total &&
        part.is_end === (part.next_offset === total) &&
        (part.is_end || n > 0),
      "PAGE_MISMATCH",
    );
    chunks.push(part.content);
    if (part.is_end) {
      const content = chunks.join("");
      check(sha256(content) === revision, "DIGEST_MISMATCH");
      if (format !== "json") return { body: content, pages: page, revision };
      try {
        return { body: JSON.parse(content), pages: page, revision };
      } catch {
        throw new CheckError("INVALID_NOTE_JSON");
      }
    }
    offset = part.next_offset;
  }
  throw new CheckError("PAGE_LIMIT");
}
