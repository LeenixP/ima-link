// 仅由隔离的 stdio 子进程通过 --import 加载。所有上游数据都是合成的。
import dns from "node:dns";
import promises from "node:dns/promises";
import { EventEmitter } from "node:events";
import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";

const trace = process.env.IMA_TEST_TRACE;
if (!trace) throw new Error("仅用于扩展协议测试");
const record = (event) => appendFileSync(trace, event + "\n");
// Modern negotiation may start a discovery process and then a fresh server.
// Track lifecycle separately so both exits and the exact request log are checked.
const lifecycle = (state) => appendFileSync(trace + ".processes", process.pid + " " + state + "\n");
lifecycle("start");
process.once("exit", (code) => lifecycle("exit-" + code));
function unexpected() {
  record("unexpected");
  throw new Error("拒绝未预期的网络请求");
}

// 防止请求未命中替身时访问真实主机，包括 COS 的独立传输路径。
Socket.prototype.connect = unexpected;
http.get = http.request = https.request = dns.lookup = unexpected;
const host = "fixture.ima.qq.com";
const address = "93.184.216.34";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const query = "?q-signature=synthetic-signature";
const authorization = "Bearer synthetic-media";
promises.lookup = async (name, options) => {
  if (name !== host || !options?.all) unexpected();
  record("lookup");
  return [{ address, family: 4 }];
};

https.get = (options, respond) => {
  const { hostname, servername, port, agent, path, signal } = options;
  const headers = new Headers(options.headers);
  const slow = path === "/slow.png" + query;
  if (
    hostname !== address ||
    servername !== host ||
    port !== 443 ||
    agent !== false ||
    (!slow && path !== "/image.png" + query) ||
    headers.get("host") !== host ||
    headers.get("authorization") !== authorization ||
    [...headers.keys()].some((key) => key.startsWith("ima-openapi-")) ||
    JSON.stringify(options.headers).includes("synthetic-openapi-")
  )
    unexpected();
  signal.throwIfAborted();
  const request = new EventEmitter();
  request.setTimeout = () => request;
  const response = new PassThrough();
  response.statusCode = 200;
  response.headers = { "content-type": "image/png", "content-length": String(png.length) };
  queueMicrotask(() => {
    respond(response);
    response.write(png.subarray(0, 8));
    if (slow) {
      signal.addEventListener(
        "abort",
        () => {
          record("transfer-aborted");
          response.destroy(new Error("合成传输被取消"));
        },
        { once: true },
      );
      record("transfer-pending");
    } else {
      record("image");
      response.end(png.subarray(8));
    }
  });
  return request;
};
syncBuiltinESMExports();

const note = "https://ima.qq.com/openapi/note/v1/";
const media = "https://ima.qq.com/openapi/wiki/v1/get_media_info";
const ok = (data) => Response.json({ code: 0, data });
const structure =
  '{"id":9876543210123456789,"段落/备注":["📓合成原句","中文"],"url_info":{"url":"synthetic-private"}}';
const text = "合成纪要📓 https://" + host + "/private" + query;
let written = "";

globalThis.fetch = async (url, init) => {
  const headers = new Headers(init.headers);
  if (
    init.method !== "POST" ||
    init.redirect !== "manual" ||
    init.credentials !== "omit" ||
    headers.get("ima-openapi-clientid") !== "synthetic-openapi-client" ||
    headers.get("ima-openapi-apikey") !== "synthetic-openapi-key" ||
    headers.has("authorization")
  )
    unexpected();
  const body = JSON.parse(init.body);
  if (url === media && ["image", "slow"].includes(body.media_id)) {
    record("media-" + body.media_id);
    return ok({
      media_id: body.media_id,
      media_type: 9,
      file_size: png.length,
      url_info: {
        url: "https://" + host + "/" + body.media_id + ".png" + query,
        headers: { Authorization: authorization },
      },
    });
  }
  if (url === note + "get_doc_content") {
    const { note_id, target_content_format: format } = body;
    if (note_id === "fixture" && [0, 2].includes(format)) {
      record("note-" + format);
      return ok({ note_id, content: format === 2 ? structure : text });
    }
    if (note_id === "created" && format === 0 && written) {
      record("readback");
      return ok({ note_id, content: written });
    }
  }
  if (body.content_format === 1) {
    if (url === note + "import_doc" && !written && body.content === "图前") {
      record("create");
      written = body.content;
      return ok({ note_id: "created" });
    }
    if (url === note + "append_doc" && body.note_id === "created" && written) {
      if (body.content === "![图](data:image/png;base64," + png.toString("base64") + ")") {
        record("append-image");
      } else if (body.content === "图后") {
        record("append-text");
        written += "\n" + body.content;
      } else unexpected();
      return ok({ note_id: "created" });
    }
  }
  unexpected();
};
