import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { toJSONSchema } from "zod";
import { config } from "../dist/config.js";
import { Api, Failure } from "../dist/http.js";
import { rich } from "../dist/rich.js";

const env = {
  IMA_OPENAPI_CLIENTID: "synthetic-id",
  IMA_OPENAPI_APIKEY: "synthetic-key",
  IMA_READ_ONLY: "false",
};
const id = "90071992547409939999";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==",
  "base64",
);
const dataUrl = (bytes = png, type = "png") => "data:image/" + type + ";base64," + bytes.toString("base64");
const image = (source = dataUrl(), alt = "示意图") => ({ type: "image", source, alt });
const text = (text) => ({ type: "text", text });
const embedded = "![" + image().alt + "](" + dataUrl() + ")";
const content = "前文\n" + embedded + "\n后文";
const ok = (data) => Response.json({ code: 0, data });

// A real PNG with a variable-sized private ancillary chunk, including CRC.
function paddedPng(size) {
  const chunk = Buffer.alloc(size - png.length);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write("raNd", 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
}

function setup({ settings, respond, external, lookup, controller = new AbortController() } = {}) {
  const calls = [],
    sends = [];
  let stored = "已有正文",
    note_id = id;
  const api = new Api(config({ ...env, ...settings }), controller.signal, {
    backoffMs: 0,
    lookup: lookup ?? (async () => []),
    external:
      external ??
      (async () => {
        throw Error("unexpected external request");
      }),
    fetch: async (url, init) => {
      const name = url.split("/").at(-1);
      const body = JSON.parse(init.body);
      calls.push({ name, body });
      if (name === "import_doc" || name === "append_doc") sends.push({ name, body });
      const custom = respond?.(name, body, sends.length);
      if (custom) return custom;
      if (name === "get_doc_content") return ok({ note_id: body.note_id, content: stored });
      if (name === "list_note")
        return ok({
          is_end: true,
          note_book_list: [{ note_id, title: "示例", note_ext_info: { folder_id: body.folder_id } }],
        });
      if (name === "import_doc") {
        stored = "";
        note_id = "new-" + sends.length;
      }
      if (name !== "import_doc" && name !== "append_doc") throw Error("unexpected endpoint");
      if (!body.content.startsWith("![")) stored += body.content.replace(/^# /, "");
      return ok({ note_id });
    },
  });
  return {
    calls,
    sends,
    create: async (input) => rich.ima_create_rich_note.run(api, input),
    append: async (input) => rich.ima_append_rich_note.run(api, { note_id: id, ...input }),
    many: async (notes) => rich.ima_create_notes.run(api, { notes }),
  };
}

test("图文工具均为写入，所有顶层字段有可导出的说明，默认只读", async () => {
  const { create, append, many, calls } = setup({ settings: { IMA_READ_ONLY: undefined } });
  for (const tool of Object.values(rich)) {
    assert.equal(tool.write, true);
    for (const field of Object.values(toJSONSchema(tool.schema, { io: "input" }).properties))
      assert.ok(field.description?.trim());
  }
  for (const run of [create, append, many]) await assert.rejects(run({ content }), { code: "READ_ONLY" });
  assert.equal(calls.length, 0);
});

test("凭证、内容二选一、笔记本、UTF-8 和结构均在访问文件或写入前校验", async () => {
  const missing = setup({ settings: { IMA_OPENAPI_CLIENTID: "" } });
  await assert.rejects(missing.create({ content: "![](example.png)" }), { code: "NOT_CONFIGURED" });
  const { create, many, calls } = setup();
  for (const input of [
    {},
    { content: " " },
    { content, blocks: [image()] },
    { content, folder_id: "0" },
    { content, note_id: id },
    { content: "abc\ud800" },
    { blocks: [image(), text("\udfff")] },
    { content, writable: true },
    { content: "x".repeat(256001) },
    { blocks: [image(), { type: "text", text: "", source: "x" }] },
    { content: "![a](" },
    { blocks: Array(17).fill(image()) },
  ])
    await assert.rejects(create(input), { code: "INVALID_INPUT" });
  await assert.rejects(many(Array(11).fill({ content })), { code: "INVALID_INPUT" });
  assert.equal(calls.length, 0);
});

test("Markdown 新建后顺序追加，核对笔记本和每批正文，不把回执当作图片渲染证明", async () => {
  const { create, sends, calls } = setup();
  const result = await create({
    content: "# 调试\n" + embedded + "\n" + embedded + "\n结果",
    folder_id: "book",
  });
  assert.equal(result.note_id, "new-1");
  assert.equal(result.status, "accepted_unverified");
  assert.equal(result.completed_batches, 4);
  assert.equal(result.verified_batches, 2);
  assert.deepEqual(
    result.batches.map((b) => b.type),
    ["text", "image", "image", "text"],
  );
  assert.deepEqual(sends, [
    { name: "import_doc", body: { content: "# 调试\n", content_format: 1, folder_id: "book" } },
    ...[embedded, embedded, "\n结果"].map((content) => ({
      name: "append_doc",
      body: { content, content_format: 1, note_id: "new-1" },
    })),
  ]);
  assert.equal(calls.filter((c) => c.name === "list_note").length, 1);
  const reads = calls.filter((c) => c.name === "get_doc_content");
  assert.equal(reads.length, 7);
  assert.ok(reads.every(({ body }) => body.note_id === "new-1" && body.target_content_format === 0));
  assert.doesNotMatch(JSON.stringify(result), /base64|调试|示意图/);
});

test("独立图文块合并相邻文本，保留表格、代码、转义和原有正文，仅向指定 ID 追加", async () => {
  const { append, sends } = setup();
  const literal =
    "|图|说明|\n|---|---|\n|1|中文|\n\x60\x60\x60sh\necho '![a](example.png)'\n\x60\x60\x60\n\x60![](sample)\x60\n\\![](other)";
  const result = await append({
    blocks: [text(literal), text("\n🙂"), image(), text("说明"), image(dataUrl(webp, "webp"))],
  });
  assert.equal(result.completed_batches, 4);
  assert.ok(sends.every(({ name, body }) => name === "append_doc" && body.note_id === id));
  assert.deepEqual(
    sends.map((c) => c.body.content),
    [literal + "\n🙂", embedded, "说明", "![示意图](" + dataUrl(webp, "webp") + ")"],
  );
});

test("授权目录相对路径、带空格和括号的中文路径及 file URI 全部转为 Data URL", async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima-rich-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = "调试 图(一).png";
  const path = join(root, name);
  await writeFile(path, png);
  const { create, sends } = setup({ settings: { IMA_UPLOAD_ROOT: root } });
  await assert.rejects(create({ content: "前文![](../sample.png)" }), { code: "PATH_DENIED" });
  const result = await create({
    content: [name, path, pathToFileURL(path).href].map((p) => "![示意图](" + p + ")").join("\n"),
    folder_id: "book",
  });
  assert.equal(result.completed_batches, 3);
  assert.deepEqual(
    sends.map(({ body }) => body.content),
    [embedded, embedded, embedded],
  );
  assert.equal(sends[0].body.folder_id, "book");
  assert.doesNotMatch(JSON.stringify(result), /ima-rich-|\.png|base64/i);
});

test("公网 HTTPS 使用注入的 DNS 和独立传输，无 OpenAPI 请求头或来源泄露", async () => {
  const source = "https://example.org/a(b).jpg?sig=synthetic";
  const requests = [];
  const { append, sends } = setup({
    settings: { IMA_ALLOW_REMOTE: "true" },
    lookup: async () => ["93.184.216.34"],
    external: async (url, ip, headers) => {
      requests.push([url.href, ip, headers]);
      return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
    },
  });
  const result = await append({ content: "![示意图](" + source + ")" });
  assert.deepEqual(requests, [[source, "93.184.216.34", {}]]);
  assert.equal(sends[0].body.content, "![示意图](" + dataUrl(jpeg, "jpeg") + ")");
  assert.doesNotMatch(JSON.stringify(result), /example\.org|synthetic|base64/);
});

test("带临时签名的 HTTPS 图片必须同时通过 MIME 和结构校验，地址不进入提交和回执", async () => {
  const source = "https://example.org/image?signature=temporary-test-value";
  for (const mime of [undefined, "text/html", "image/png", "image/webp", "application/octet-stream"]) {
    const { create, calls } = setup({
      settings: { IMA_ALLOW_REMOTE: "true" },
      lookup: async () => ["93.184.216.34"],
      external: async () => new Response(jpeg, { headers: mime ? { "content-type": mime } : {} }),
    });
    await assert.rejects(create({ blocks: [text("标题"), image(source)] }), { code: "INVALID_IMAGE" });
    assert.equal(calls.length, 0);
  }
  const { create, sends } = setup({
    settings: { IMA_ALLOW_REMOTE: "true" },
    lookup: async () => ["93.184.216.34"],
    external: async () => new Response(jpeg, { headers: { "content-type": "IMAGE/JPEG; charset=binary" } }),
  });
  const result = await create({ blocks: [image(source), text("图后")] });
  assert.equal(result.completed_batches, 2);
  assert.equal(sends[0].body.content, "![示意图](" + dataUrl(jpeg, "jpeg") + ")");
  assert.doesNotMatch(JSON.stringify([result, sends]), /example\.org|temporary-test-value/);
});

test("本地、远程和 Data URL 均拒绝保留头尾签名但内部结构损坏的三种图片，整篇零提交", async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima-rich-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const noData = Buffer.concat([png.subarray(0, 33), png.subarray(-12)]);
  // The original JPEG fixture was three bytes short in its second quantization table.
  const shortTable = Buffer.concat([jpeg.subarray(0, 155), jpeg.subarray(158)]);
  const badFrame = Buffer.from(webp);
  badFrame[23] = 0;
  const fakeJpeg = Buffer.from("ffd8ff00000000000000ffd9", "hex");
  for (const [bytes, type] of [
    [noData, "png"],
    [shortTable, "jpeg"],
    [fakeJpeg, "jpeg"],
    [badFrame, "webp"],
  ]) {
    const name = "样图." + type;
    await writeFile(join(root, name), bytes);
    const { create, calls } = setup({
      settings: { IMA_UPLOAD_ROOT: root, IMA_ALLOW_REMOTE: "true" },
      lookup: async () => ["93.184.216.34"],
      external: async () => new Response(bytes, { headers: { "content-type": "image/" + type } }),
    });
    for (const source of [name, dataUrl(bytes, type), "https://example.org/image"]) {
      await assert.rejects(create({ blocks: [text("未提交"), image(source)] }), { code: "INVALID_IMAGE" });
    }
    assert.equal(calls.length, 0);
  }
});

test("拒绝未授权路径、明文 HTTP、私网解析、重定向、假图片及超限响应，全篇零写入", async () => {
  const disabled = setup();
  await assert.rejects(disabled.create({ content: "![](x.png)" }), { code: "LOCAL_READ_DISABLED" });
  await assert.rejects(disabled.append({ content: "![](https://example.org/x)" }), {
    code: "REMOTE_DISABLED",
  });
  assert.equal(disabled.calls.length, 0);
  const { create, calls } = setup({
    settings: { IMA_ALLOW_REMOTE: "true" },
    lookup: async (host) => [host === "private.example.org" ? "127.0.0.1" : "93.184.216.34"],
    external: async (url) => {
      if (url.pathname === "/redirect") return Response.redirect("https://example.org/next");
      if (url.pathname === "/oversize")
        return new Response(png, { headers: { "content-length": "3145728" } });
      return new Response("<html>login</html>");
    },
  });
  for (const [source, code] of [
    ["http://example.org/x", "URL_DENIED"],
    ["https://private.example.org/x", "URL_DENIED"],
    ["https://example.org/redirect", "URL_DENIED"],
    ["https://example.org/login", "INVALID_IMAGE"],
    ["https://example.org/oversize", "FILE_TOO_LARGE"],
  ])
    await assert.rejects(create({ blocks: [text("第一段"), image(), image(source)] }), { code });
  assert.equal(calls.length, 0);
});

test("Data URL 严格验证 MIME、签名、Base64 及原始大小，允许超过原 256000 字符限制的图片", async () => {
  const { create, calls, sends } = setup();
  const limit = 3 * 1024 * 1024;
  for (const source of [
    dataUrl(png, "jpeg"),
    dataUrl(png, "gif"),
    dataUrl(Buffer.from("html")),
    dataUrl() + "=",
    dataUrl().slice(0, -2),
  ])
    await assert.rejects(create({ content: content + "![](" + source + ")" }), Failure);
  await assert.rejects(create({ blocks: [image(dataUrl(paddedPng(limit)))] }), { code: "IMAGE_TOO_LARGE" });
  assert.equal(calls.length, 0);
  const expected = dataUrl(paddedPng(limit - 1));
  const result = await create({ blocks: [text("标题"), image(expected)] });
  assert.equal(result.completed_batches, 2);
  assert.equal(sends[1].body.content, "![示意图](" + expected + ")");
});

test("回执缺 ID、目标冲突或回读异常时停止，绝不将已知目标 ID 当成成功回执", async () => {
  for (const response of [ok({}), ok({ note_id: "other" })]) {
    const { append, sends } = setup({ respond: (name) => name === "append_doc" && response });
    const result = await append({ content: embedded + "\n后续" });
    assert.equal(sends.length, 1);
    assert.equal(result.note_id, id);
    assert.notEqual(result.status, "verified");
    assert.equal(result.stopped_at, 1);
    assert.ok(result.recovery);
  }
  for (const first of ["文本", embedded]) {
    const { create, sends } = setup({
      respond: (name) => name === "get_doc_content" && Response.json({ code: 210005 }),
    });
    const result = await create({ content: first + embedded + "\n后续" });
    assert.equal(result.status, "accepted_unverified");
    assert.equal(result.batches[0].reason_code, "PERMISSION_DENIED");
    assert.equal(result.stopped_at, 1);
    assert.equal(result.accepted_batches, 1);
    assert.equal(result.completed_batches, 0);
    assert.equal(result.note_id, "new-1");
    assert.equal(sends.length, 1);
  }
  const missing = setup({ respond: (name) => name === "append_doc" && ok({}) });
  const stopped = await missing.append({ content });
  assert.equal(stopped.stopped_at, 1);
  assert.equal(missing.sends.length, 1);
});

test("首图新建核对笔记本位置，追加后原文变动停止后续批次", async () => {
  const wrongFolder = setup({
    respond: (name) =>
      name === "list_note" &&
      ok({
        is_end: true,
        note_book_list: [{ note_id: "new-1", title: "示例", note_ext_info: { folder_id: "other" } }],
      }),
  });
  const result = await wrongFolder.create({ content: embedded + "后文", folder_id: "expected" });
  assert.equal(result.status, "partial_success");
  assert.equal(result.batches[0].reason_code, "IDENTITY_CONFLICT");
  assert.equal(wrongFolder.sends.length, 1);
  const changed = setup({
    respond: (name, _, count) => name === "get_doc_content" && count > 0 && ok({ content: "并发变更" }),
  });
  const conflict = await changed.append({ content: embedded + "后文" });
  assert.equal(conflict.status, "partial_success");
  assert.equal(conflict.stopped_at, 1);
  assert.equal(changed.sends.length, 1);
});

test("表格转纯文本后仍能继续有序写入，明确保留无法完全核对的状态", async () => {
  const { create, sends } = setup({
    respond: (name) => name === "get_doc_content" && ok({ content: "参数 值\n温度 25" }),
  });
  const result = await create({ content: "|参数|值|\n|---|---|\n|温度|25|\n" + embedded });
  assert.equal(result.status, "accepted_unverified");
  assert.equal(result.completed_batches, 2);
  assert.equal(result.verified_batches, 0);
  assert.deepEqual(
    result.batches.map((row) => row.reason_code),
    ["MARKDOWN_TRANSFORMED", "IMAGE_RENDER_UNVERIFIED"],
  );
  assert.equal(sends.length, 2);
});

test("新建的正文为空、不同、仅部分匹配或表格变动时立即停止，按名称指定笔记本也必须核对正文", async () => {
  for (const [first, observed, reason] of [
    ["完整正文", "", "EMPTY_READBACK"],
    ["完整正文", "另一篇", "CONTENT_MISMATCH"],
    ["完整正文", "正文", "CONTENT_MISMATCH"],
    ["完整正文", "完整正文以及其他内容", "CONTENT_MISMATCH"],
    ["|参数|值|\n|---|---|\n|温度|25|", "参数 值\n温度 45", "CONTENT_MISMATCH"],
    ["```sh\n# 保留\n```", "保留", "CONTENT_MISMATCH"],
  ]) {
    for (const target of [{}, { folder_name: "测试" }, { folder_id: "book" }]) {
      const { create, sends } = setup({
        respond: (name) => name === "get_doc_content" && ok({ content: observed }),
      });
      const result = await create({ ...target, blocks: [text(first), image(), text("末段")] });
      assert.equal(result.status, "accepted_unverified");
      assert.equal(result.note_id, "new-1");
      assert.equal(result.accepted_batches, 1);
      assert.equal(result.completed_batches, 0);
      assert.equal(result.stopped_at, 1);
      assert.equal(result.batches[0].reason_code, reason);
      assert.deepEqual(
        sends.map((s) => s.name),
        ["import_doc"],
      );
    }
  }
});

test("追加后没有实质增量、增量不符或原文变化时停止，保留之前图片批次的受理状态", async () => {
  for (const [observed, reason] of [
    ["已有正文", "NO_APPEND_DELTA"],
    ["已有正文\r\n  ", "NO_APPEND_DELTA"],
    ["已有正文\n无关文字", "CONTENT_MISMATCH"],
    ["覆盖原文", "CONTENT_CONFLICT"],
  ]) {
    for (const prior of [0, 1]) {
      const { append, sends } = setup({
        respond: (name, _, count) => name === "get_doc_content" && count > prior && ok({ content: observed }),
      });
      const result = await append({
        blocks: [...(prior ? [image()] : []), text("新增"), image(), text("末段")],
      });
      assert.equal(result.note_id, id);
      assert.equal(result.accepted_batches, prior + 1);
      assert.equal(result.completed_batches, prior);
      assert.equal(result.stopped_at, prior + 1);
      assert.equal(
        result.status,
        prior || reason === "CONTENT_CONFLICT" ? "partial_success" : "accepted_unverified",
      );
      assert.equal(result.batches.at(-1).reason_code, reason);
      assert.equal(sends.length, prior + 1);
    }
  }
});

test("首图回读出现意外正文时不再追加，图片无可见增量仅标记渲染待核对", async () => {
  const { create, sends } = setup({
    respond: (name) => name === "get_doc_content" && ok({ content: "意外文字" }),
  });
  const result = await create({ blocks: [image(), text("后续")] });
  assert.equal(result.status, "partial_success");
  assert.equal(result.batches[0].reason_code, "CONTENT_CONFLICT");
  assert.equal(sends.length, 1);
  const normal = await setup().create({ blocks: [image(), text("后续")] });
  assert.equal(normal.batches[0].reason_code, "IMAGE_RENDER_UNVERIFIED");
  assert.equal(normal.completed_batches, 2);
  assert.equal(normal.verified_batches, 1);
});

test("带标题、表格及 Shell 代码块的完整纯文本转换允许继续，保持受理待核对", async () => {
  const first = "# 调试\n\n|接口|路数|\n|---|---|\n|RS485|4|\n\n```sh\n# 保留\nuname -a\n```\n";
  const plain = "调试\n接口\t路数\nRS485\t4\n# 保留\nuname -a";
  const { append, sends } = setup({
    respond: (name, _, count) => name === "get_doc_content" && count && ok({ content: "已有正文\n" + plain }),
  });
  const result = await append({ blocks: [text(first), image()] });
  assert.equal(result.batches[0].reason_code, "MARKDOWN_TRANSFORMED");
  assert.equal(result.status, "accepted_unverified");
  assert.equal(result.completed_batches, 2);
  assert.equal(sends.length, 2);
});

test("跨文本块的图片引用及代码段统一预检，首批可指定笔记本名称且不传给追加接口", async () => {
  const { many, sends } = setup();
  const result = await many([
    {
      folder_name: "示例本",
      blocks: [
        text("\x60\x60\x60md\n"),
        text("![](demo.png)\n\x60\x60\x60\n![示意图]("),
        text(dataUrl() + ")"),
      ],
    },
    { folder_name: "图片本", content: embedded + "末段" },
    { content: "普通正文" },
  ]);
  assert.equal(result.status, "accepted_unverified");
  assert.equal(result.results[2].status, "verified");
  assert.deepEqual(
    sends.map((s) => s.body.folder_name),
    ["示例本", undefined, "图片本", undefined, undefined],
  );
  assert.equal(sends[1].body.content, embedded);
  assert.equal(sends[2].body.content, embedded);
});

test("预检拒绝只有魔数的截断数据，远程读取期间取消不会提交文字", async () => {
  const controller = new AbortController();
  const { create, calls } = setup({
    settings: { IMA_ALLOW_REMOTE: "true" },
    controller,
    lookup: async () => ["93.184.216.34"],
    external: async () => {
      controller.abort();
      throw Error("cancelled");
    },
  });
  for (const [bytes, type] of [
    [png, "png"],
    [jpeg, "jpeg"],
    [webp, "webp"],
  ])
    await assert.rejects(create({ blocks: [image(dataUrl(bytes.subarray(0, 12), type))] }), {
      code: "INVALID_IMAGE",
    });
  await assert.rejects(create({ content: "文字![](https://example.org/test)" }), { code: "CANCELLED" });
  assert.equal(calls.length, 0);
});

test("1.1.11 规模超限中止同篇写入，已完成批次、未完成位置和原 ID 可追溯", async () => {
  for (const code of [100009, 210009]) {
    for (const at of [2, 3]) {
      const { create, sends } = setup({
        respond: (name, _, count) => name === "append_doc" && count === at && Response.json({ code }),
      });
      await assert.rejects(create({ content: content + embedded }), (error) => {
        assert.equal(error.code, "BUSINESS_ERROR");
        assert.equal(error.details.upstream_code, code);
        assert.equal(error.details.note_id, "new-1");
        assert.equal(error.details.completed_batches, at - 1);
        assert.equal(error.details.total_batches, 4);
        assert.equal(error.details.stopped_at, at);
        assert.equal(error.details.status, "partial_success");
        assert.match(error.details.recovery, /拆分到多篇/);
        return true;
      });
      assert.equal(sends.length, at);
    }
  }
});

test("图片提交断流或取消不盲重试，明确标识未知批次且不回显图片或异常详情", async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController();
    const { create, sends } = setup({
      controller,
      respond: (name) => {
        if (name === "append_doc") {
          if (abort) controller.abort();
          throw new Error("synthetic transport detail");
        }
      },
    });
    await assert.rejects(create({ content }), (error) => {
      assert.equal(error.code, "WRITE_OUTCOME_UNKNOWN");
      assert.equal(error.details.status, "unknown");
      assert.equal(error.details.note_id, "new-1");
      assert.equal(error.details.completed_batches, 1);
      assert.equal(error.details.stopped_at, 2);
      assert.equal(error.details.batches.at(-1).status, "unknown");
      assert.doesNotMatch(JSON.stringify(error), /base64|synthetic|后文/);
      return true;
    });
    assert.equal(sends.length, 2);
  }
});

test("批量按篇隔离预检及提交失败，按输入序号返回每篇稳定 ID 和独立状态", async () => {
  const { many, sends } = setup({
    respond(name, body) {
      if (name === "import_doc" && body.content === "失败") return Response.json({ code: 210005 });
    },
  });
  const result = await many([
    { content: "# 普通", folder_id: "book" },
    { content: "![](data:image/png;base64,AQID)" },
    { content: "失败" },
    { blocks: [text("图文"), image()] },
    { content: "末篇" },
  ]);
  assert.equal(result.status, "partial_success");
  assert.equal(result.not_started, 0);
  assert.deepEqual(
    result.results.map((r) => [r.index, r.note_id, r.status, r.code]),
    [
      [1, "new-1", "verified", undefined],
      [2, undefined, "failed", "INVALID_IMAGE"],
      [3, undefined, "failed", "PERMISSION_DENIED"],
      [4, "new-3", "accepted_unverified", undefined],
      [5, "new-5", "verified", undefined],
    ],
  );
  assert.equal(sends[0].body.folder_id, "book");
  assert.equal(sends.filter((s) => s.name === "import_doc").length, 4);
  assert.deepEqual(
    sends.filter((s) => s.name === "append_doc").map((s) => s.body.note_id),
    ["new-3"],
  );
});

test("批量取消后不启动下一篇，保留结果未知的本次提交", async () => {
  const controller = new AbortController();
  const { many, sends } = setup({
    controller,
    respond(name, _, count) {
      if (name === "import_doc" && count === 2) {
        controller.abort();
        throw new Error("interrupted");
      }
    },
  });
  const result = await many([{ content: "第一篇" }, { content: "第二篇" }, { content: "第三篇" }]);
  assert.equal(result.status, "unknown");
  assert.equal(result.results[0].status, "verified");
  assert.equal(result.results[1].code, "WRITE_OUTCOME_UNKNOWN");
  assert.equal(result.not_started, 1);
  assert.equal(sends.length, 2);
});
