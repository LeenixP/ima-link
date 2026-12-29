// Real local bytes, synthetic OpenAPI/COS. Does not use account configuration.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { service } from "../dist/server.js";
import { config } from "../dist/config.js";
import { formats } from "../dist/formats.js";

const samples = await realpath(resolve(process.argv[2] ?? ".tmp/full-api/samples"));
const out = await mkdtemp(join(await realpath(tmpdir()), "ima-synthetic-"));
const base = { id: "kb", name: "synthetic" };
const metadata = new Map();
const objects = new Map();
const hash = (data, type = "sha256") => createHash(type).update(data).digest("hex");
const response = (data) => Response.json({ code: 0, data });
const call = service(
  config({
    IMA_READ_ONLY: "false",
    IMA_UPLOAD_ROOT: samples,
    IMA_DOWNLOAD_ROOT: out,
    IMA_ALLOWED_BASE_IDS: base.id,
    IMA_OPENAPI_CLIENTID: "synthetic-client",
    IMA_OPENAPI_APIKEY: "synthetic-key",
  }),
  {
    lookup: async () => ["1.1.1.1"],
    external: async (url) => {
      const object = objects.get(url.pathname.slice(1));
      return new Response(object, {
        headers: { "content-length": String(object.length), etag: hash(object, "md5") },
      });
    },
    async fetch(raw, init) {
      const url = new URL(raw);
      if (init.method === "PUT") {
        const bytes = Buffer.from(await new Response(init.body).arrayBuffer());
        objects.set(url.pathname.slice(1), bytes);
        return new Response(null, { headers: { etag: hash(bytes, "md5") } });
      }
      const body = JSON.parse(init.body);
      const media_id = "m" + objects.size;
      switch (url.pathname.split("/").at(-1)) {
        case "get_addable_knowledge_base_list":
          return response({ is_end: true, addable_knowledge_base_list: [base] });
        case "get_knowledge_base":
          return response({ infos: { kb: base } });
        case "get_knowledge_list":
          return response({
            is_end: true,
            knowledge_list: [...metadata.values()],
            current_path: [{ folder_id: "kb", name: "synthetic" }],
          });
        case "check_repeated_names":
          return response({
            results: body.params.map(({ name }) => ({
              name,
              is_repeated: [...metadata.values()].some((m) => m.title === name),
            })),
          });
        case "create_media":
          return response({
            media_id,
            cos_credential: {
              bucket_name: "synthetic-123",
              region: "ap-test",
              token: "synthetic",
              secret_id: "mock-id",
              secret_key: "mock-key",
              start_time: 1700000000,
              expired_time: 4102444800,
              cos_key: media_id,
            },
          });
        case "add_knowledge": {
          const { media_type, media_id, title } = body;
          metadata.set(media_id, { media_type, media_id, title, parent_folder_id: "kb" });
          return response({ media_id });
        }
        case "get_media_info":
          return response({
            ...metadata.get(body.media_id),
            url_info: { url: "https://files.example.org/" + body.media_id },
          });
        default:
          throw new Error("Unexpected OpenAPI call");
      }
    },
  },
);
async function run(tool, args) {
  const result = await call("ima_" + tool, args, AbortSignal.timeout(60000));
  assert.equal(result.isError, false);
  return result.structuredContent;
}
try {
  const input = { knowledge_base_id: "kb", files: formats.map((f) => "IMALINK-3576." + f.extension) };
  const upload = await run("upload_files", input);
  for (const [index, row] of upload.results.entries()) {
    const name = input.files[index];
    const source = await readFile(join(samples, name));
    assert.equal(row.status, "verified", name + " " + row.reason_code);
    assert.equal(row.media_type, formats[index].media_type);
    const data = await run("download_files", {
      files: [{ name, media_id: row.media_id, sha256: hash(source) }],
    });
    assert.equal(data.results[0].status, "saved", name + " " + data.results[0].code);
    assert.equal(hash(await readFile(join(out, name))), hash(source));
    console.log(formats[index].extension, "预检、模拟传输及 SHA256 比对通过");
  }
  const again = await run("upload_files", input);
  assert.equal(again.results.filter((row) => row.status === "skipped_duplicate").length, formats.length);
  assert.equal(upload.verified, formats.length);
  assert.equal(objects.size, formats.length);
  console.log("本地合成链路通过", formats.length, "种格式，未调用真实账号");
} finally {
  await rm(out, { recursive: true, force: true, maxRetries: 3 });
}
