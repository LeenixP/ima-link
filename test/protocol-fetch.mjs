// 仅通过子进程的 --import 加载。记录每次尝试，任何路径都不会落到真实网络。
import { appendFileSync } from "node:fs";
import { pages } from "./note-pages.mjs";

const record = (event) => appendFileSync(process.env.SMOKE_TRACE, `${event}\n`);
const note = "https://ima.qq.com/openapi/note/v1/";
let created;

globalThis.fetch = async (url, init) => {
  const endpoint = url === "https://ima.qq.com/openapi/wiki/v1/get_media_info"
    ? "get_media_info"
    : ["list_notebook", "get_doc_content", "import_doc"].find(name => url === note + name);
  record(endpoint ?? "unexpected");
  const headers = new Headers(init.headers);
  if (!endpoint || init.method !== "POST" ||
      headers.get("ima-openapi-clientid") !== process.env.IMA_OPENAPI_CLIENTID ||
      headers.get("ima-openapi-apikey") !== process.env.IMA_OPENAPI_APIKEY) {
    throw new Error("合成请求地址、方法或鉴权头不符");
  }

  const body = JSON.parse(init.body);
  if (endpoint === "get_media_info" && body.media_id.startsWith("media-")) {
    return Response.json({code:0,data:{media_type:11,notebook_ext_info:{notebook_id:body.media_id.slice(6)}}});
  }
  if (endpoint === "import_doc" && body.content_format === 1 && body.content === "测试") {
    created = body.content;
    return Response.json({ code: 0, data: { note_id: "created" } });
  }
  if (endpoint === "list_notebook" && body.cursor === "0") {
    return Response.json({ code: 0, data: {
      note_folder_infos: [{ folder_id: "9876543210123456789", name: "测试笔记本" }],
      next_cursor: "", is_end: true,
    } });
  }
  if (endpoint === "get_doc_content" && body.target_content_format === 0) {
    if(Object.hasOwn(pages, body.note_id)) {
      return Response.json({code:0,data:{content:pages[body.note_id].source}});
    }
    if (body.note_id === "created" && created) {
      return Response.json({ code: 0, data: { content: created } });
    }
    if (body.note_id === "denied") {
      return Response.json({ code: 110030, message: "private-upstream-message" });
    }
    if (body.note_id === "read") {
      return Response.json({ code: 0, data: { content: "合成正文📓" } });
    }
    if (body.note_id === "cancel" || body.note_id === "eof") {
      return new Promise((_, reject) => {
        init.signal.throwIfAborted();
        init.signal.addEventListener("abort", () => {
          record(`aborted-${body.note_id}`);
          reject(init.signal.reason);
        }, { once: true });
        record(`pending-${body.note_id}`);
      });
    }
  }
  throw new Error("未预期的合成请求");
};
