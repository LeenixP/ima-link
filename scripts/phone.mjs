// Opt-in, scoped live test. No reference transcript, title edit, or note ID
// is needed. Never send response bodies, matched excerpts or credentials to stdout.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { check, CheckError, complete, failure, pages, safeCode, validId } from "./live-checks.mjs";
import { verifiedScope } from "./setup.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const labels = ["IMALINK-3576", "RK3568", "工业网关", "客户技术需求"];
const norm = (s) =>
  s
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
function signals(parts) {
  const flags = labels
    .map(norm)
    .map((key) => parts.some((s) => typeof s === "string" && norm(s.replace(/<\/?em>/gi, "")).includes(key)));
  return { marker: flags[0], chip: flags[1], gateway: flags[2], requirements: flags[3] };
}
function qualifies({ marker, chip, gateway, requirements }) {
  return marker && (chip || gateway || requirements);
}

// A search result alone may be fuzzy. Require a recent, unambiguous identity
// with multiple literal cues in its own metadata or highlight. Don't open a
// note until all scans have finished and the test notebook has been excluded.
export async function discover(call, scope, now = Date.now()) {
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  const known = new Set(
    (await pages(call, "list_notes", { folder_id: scope.book }, "note_book_list")).map((x) => x.note_id),
  );
  const rows = new Map();
  function consider(row, listed) {
    if (
      !validId(row.note_id) ||
      known.has(row.note_id) ||
      row.folder_id === scope.book ||
      /IMALINK-3576\s+(?:QA|\d{4}-\d\d-\d\d)/i.test(row.title)
    )
      return;
    if (!Number.isSafeInteger(row.create_time) || row.create_time < +from || row.create_time > now + 60000)
      return;
    const current = rows.get(row.note_id) ?? { id: row.note_id, listed: false, parts: [] };
    if (current.folder && row.folder_id && current.folder !== row.folder_id) current.conflict = true;
    current.folder ??= row.folder_id;
    current.listed ||= listed;
    current.parts.push(row.title, row.summary, row.highlight, row.highlightInfo?.format_content);
    rows.set(row.note_id, current);
  }
  for (const sort_type of [1, 0]) {
    const page = await call("list_notes", {
      sort_type,
      limit: 20,
      max_pages: 2,
      from_ms: +from,
      time_field: sort_type ? "create_time" : "modify_time",
    });
    check(page.is_end === true, "INCOMPLETE_DISCOVERY", "unverified");
    for (const row of page.note_book_list) consider(row, true);
  }
  for (const query of labels)
    for (const field of ["content", "title"]) {
      const page = await call("search_notes", {
        query,
        field,
        sort_type: 1,
        start: 0,
        end: 20,
        max_pages: 2,
      });
      check(page.is_end === true, "INCOMPLETE_DISCOVERY", "unverified");
      for (const row of page.search_note_infos) consider(row, false);
    }
  const confirmed = [...rows.values()].filter((x) => qualifies(signals(x.parts)));
  check(confirmed.length <= 1, "AMBIGUOUS_PHONE_SAMPLE", "unverified");
  const candidate = confirmed[0];
  if (!candidate) return;
  check(candidate.listed && !candidate.conflict, "UNCONFIRMED_PHONE_ID", "unverified");
  return candidate.id;
}

async function snapshot(call, note_id) {
  // The following reads use only the stable ID. No body terms or snippets
  // are sent to either document reader.
  const text = await complete(call, "get_note", { note_id });
  const json = await complete(call, "get_note_structure", { note_id });
  const evidence = await call("get_recording_evidence", { note_id });
  check(
    evidence.note_id === note_id &&
      evidence.sources?.text?.revision === text.revision &&
      evidence.sources?.json?.revision === json.revision,
    "NOTE_CHANGED",
    "unverified",
  );
  return { text, json };
}
export async function examine(call, scope, note_id, record, mode, claim) {
  const { text, json } = await snapshot(call, note_id);
  const parts = [text.body];
  function walk(v) {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (v && typeof v === "object") {
      if (typeof v.text === "string") parts.push(v.text);
      for (const x of Object.values(v)) if (x && typeof x === "object") walk(x);
    }
  }
  walk(json.body);
  const identified = qualifies(signals(parts));
  record({
    stage: "before",
    plain_pages: text.pages,
    json_pages: json.pages,
    content_identity: identified,
    api_pages_complete: true,
    phone_completeness: "unverified",
  });
  if (!mode) return;
  check(identified, "UNCONFIRMED_BODY_IDENTITY", "unverified");
  // Only the controlled test may be linked. Generic technical terms, a
  // summary and a single marker never establish a recording's identity.
  const cues = signals(parts);
  check(
    cues.marker &&
      cues.chip &&
      cues.gateway &&
      parts.some((s) => /录音原文|逐字稿|转写原文/.test(s)) &&
      parts.some((s) => /会议纪要|录音纪要/.test(s)),
    "UNCONFIRMED_RECORDING",
    "unverified",
  );
  const target = { knowledge_base_id: scope.base, folder_id: scope.folders.recordings };
  const list = async () => {
    const page = await call("list_knowledge", { ...target, limit: 50 });
    check(
      page.is_end &&
        page.current_path?.length === 2 &&
        page.current_path[0]?.folder_id === scope.base &&
        page.current_path[1]?.folder_id === target.folder_id &&
        page.current_path[1]?.name === "recordings" &&
        page.current_path[1]?.parent_folder_id === scope.base,
      "INVALID_FOLDER_PARENT",
    );
    return page.knowledge_list;
  };
  const before = await list();
  const association = await claim(note_id, before.length > 0, { text: text.revision, json: json.revision });
  let media_id;
  if (association.existing) {
    check(
      before.length === 1 &&
        before[0].media_type === 11 &&
        before[0].parent_folder_id === target.folder_id &&
        before[0].title === "IMALINK-3576 phone",
      "RECONCILE_BEFORE_CONTINUING",
      "unverified",
    );
    media_id = before[0].media_id;
    check(
      validId(media_id) && media_id === association.media_id,
      "RECONCILE_BEFORE_CONTINUING",
      "unverified",
    );
  } else {
    check(before.length === 0, "UNTRACKED_MEDIA");
    const result = await call("add_note_to_knowledge", { ...target, note_id, title: "IMALINK-3576 phone" });
    check(
      result.status === "verified" && result.note_id === note_id && validId(result.media_id),
      "RECONCILE_BEFORE_CONTINUING",
      "unverified",
    );
    media_id = result.media_id;
    await association.persist(media_id);
  }
  const after = await list();
  check(
    after.length === 1 &&
      after[0].media_id === media_id &&
      after[0].parent_folder_id === target.folder_id &&
      after[0].media_type === 11 &&
      after[0].title === "IMALINK-3576 phone",
    "IDENTITY_CONFLICT",
  );
  const info = await call("get_media_info", { media_id });
  check(
    info.note_id === note_id &&
      info.media_id === media_id &&
      info.media_type === 11 &&
      [undefined, scope.base].includes(info.knowledge_base_id) &&
      [undefined, target.folder_id].includes(info.parent_folder_id),
    "IDENTITY_CONFLICT",
  );
  const a = await complete(call, "read_knowledge_note", { media_id }, { note_id });
  const b = await complete(call, "read_media", { media_id, source: "original" }, { note_id, format: "text" });
  const next = await snapshot(call, note_id);
  let indexed = false;
  for (let n = 0; n < 3 && !indexed; n++) {
    if (n) await wait(1500 * n);
    const r = await call("search_knowledge", { knowledge_base_id: scope.base, query: "IMALINK-3576 phone" });
    indexed = r.info_list.some(
      (row) =>
        row.media_id === media_id &&
        [undefined, scope.base].includes(row.knowledge_base_id) &&
        [undefined, 11].includes(row.media_type) &&
        row.parent_folder_id === target.folder_id,
    );
  }
  const same_text = [a, b, next.text].every(
    (p) => p.revision === text.revision && p.revision === association.text,
  );
  const same_json = next.json.revision === json.revision && next.json.revision === association.json;
  record({ stage: "after", indexed, same_text, same_json, association_verified: true });
  check(same_text && same_json, "NOTE_CHANGED", "unverified");
}
async function main() {
  const env = process.env;
  check(!env.CI && !env.GITHUB_ACTIONS && !env.NODE_TEST_CONTEXT, "ISOLATED_RUN_REQUIRED");
  const mode = env.IMA_LIVE_WRITE === "true";
  const scope = await verifiedScope();
  const cli = await realpath(env.IMA_LIVE_CLI || join(root, "dist/cli.js"));
  const enabled = [
    "list_notes",
    "search_notes",
    "get_note",
    "get_note_structure",
    "get_recording_evidence",
    "list_knowledge",
    "search_knowledge",
    "read_knowledge_note",
    "get_media_info",
    "read_media",
  ];
  if (mode) enabled.push("add_note_to_knowledge");
  const client = new Client({ name: "ima-link-phone", version: "1.0.0" });
  const log = (row) => console.log(JSON.stringify(row));
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli],
        stderr: "ignore",
        env: {
          IMA_OPENAPI_CLIENTID: env.IMA_OPENAPI_CLIENTID,
          IMA_OPENAPI_APIKEY: env.IMA_OPENAPI_APIKEY,
          IMA_PRIVATE_BASE_ONLY: "true",
          IMA_READ_ONLY: String(!mode),
          IMA_ALLOWED_BASE_IDS: mode ? scope.base : "",
          IMA_TOOLS: enabled.map((k) => "ima_" + k).join(","),
        },
      }),
    );
    const call = async (tool, args) => {
      const result = await client.callTool({ name: "ima_" + tool, arguments: args }, { timeout: 90000 });
      if (result.isError || !result.structuredContent)
        throw new CheckError(safeCode(result.structuredContent?.error?.code));
      return result.structuredContent;
    };
    const claim = async (note_id, occupied, versions) => {
      const path = join(root, ".tmp", "round2", "private", "phone-link.json");
      const identity = {
        account: scope.account,
        base: scope.base,
        folder: scope.folders.recordings,
        note_id,
      };
      const receipt = path + ".receipt";
      const body = JSON.stringify({ ...identity, ...versions, at: Date.now() });
      const stat = await lstat(path).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (stat) {
        check(stat.isFile() && stat.nlink === 1 && stat.size <= 16384, "UNCONFIRMED_PHONE_ID");
        const stored = JSON.parse(await readFile(path, "utf8"));
        check(
          Object.entries(identity).every(([k, v]) => v === stored[k]) &&
            stored.text &&
            stored.json &&
            stored.at,
          "UNCONFIRMED_PHONE_ID",
        );
        const prior = await lstat(receipt).catch(() => undefined);
        check(
          prior?.isFile() && prior.nlink === 1 && prior.size < 16384,
          "RECONCILE_BEFORE_CONTINUING",
          "unverified",
        );
        const result = JSON.parse(await readFile(receipt, "utf8"));
        check(result.at === stored.at && validId(result.media_id), "IDENTITY_CONFLICT");
        return { existing: true, media_id: result.media_id, text: stored.text, json: stored.json };
      }
      check(!occupied, "UNTRACKED_MEDIA");
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(body);
        await handle.sync();
      } finally {
        await handle.close();
      }
      return {
        existing: false,
        ...versions,
        async persist(media_id) {
          const ack = await open(receipt, "wx", 0o600);
          try {
            await ack.writeFile(JSON.stringify({ at: JSON.parse(body).at, media_id }));
            await ack.sync();
          } finally {
            await ack.close();
          }
        },
      };
    };
    let note_id;
    for (let i = 0; i < 3 && !note_id; i++) {
      if (i) await wait(15000);
      note_id = await discover(call, scope);
      log({ stage: "discover", attempt: i + 1, confirmed: !!note_id });
    }
    check(note_id, "NO_CONFIRMED_PHONE_SAMPLE", "missing");
    if (mode) {
      const current = await verifiedScope();
      check(
        current.base === scope.base &&
          current.folders.recordings === scope.folders.recordings &&
          scope.book === current.book,
        "IDENTITY_CONFLICT",
      );
    }
    await examine(call, scope, note_id, log, mode, claim);
    // Transport completeness cannot certify the mobile application's content.
    throw new CheckError("PHONE_CONTENT_NOT_CONFIRMED", "unverified");
  } finally {
    await client.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    const result = failure(error);
    console.log(JSON.stringify(result));
    process.exitCode = result.status === "failed" ? 1 : 2;
  });
}
