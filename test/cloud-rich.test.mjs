import assert from "node:assert/strict";
import test from "node:test";
import { end, note, ok, setup, write } from "./fixture.mjs";

const markdown = "# 试验\n\n|接口|路数|\n|---|---|\n|RS485|4|\n\n```sh\nuname -a\n```\n";
const joined = "试验接口路数RS4854uname -a";
const text = (text) => ({ type: "text", text });
const image = {
  type: "image",
  source:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const block = (type, ...children) => ({ type, children });
const p = (text) => block("p", { text });
const row = (...cells) => block("tr", ...cells.map((cell) => block("td", p(cell))));
const code = (...lines) => ({
  ...block("code_block", ...lines.map((value) => block("code_line", { text: value }))),
  lang: "sh",
});
const title = { ...block("h1", { text: "试验" }), meta: true };
const table = block("table", row("接口", "路数"), row("RS485", "4"));
const command = code("uname -a");
const first = [title, table, command];
const picture = (n, extra) => ({
  id: "cursor-" + n,
  ...block(
    "cursor-side",
    { text: "" },
    {
      ...block("cloud_image"),
      caption: [],
      url: "https://example.org/private-image/" + n,
      id: "item-" + n,
      mediaType: 9,
      isAttachment: false,
      ...extra,
    },
    { text: "" },
  ),
});

// Model format 0 without separators and format 2 with a trailing editor paragraph.
function cloud({
  prior = [],
  observed = first,
  plain = joined,
  insert = (rows, n) => [...rows, picture(n)],
} = {}) {
  let rows = prior;
  let bodyText = prior.length ? "原文" : "";
  let images = 0;
  const sent = [];
  const client = setup(({ endpoint, body }) => {
    if (endpoint === "list_note")
      return ok({
        ...end,
        note_book_list: [{ note_id: note, title: "试验", note_ext_info: { folder_id: "book" } }],
      });
    if (endpoint === "get_doc_content")
      return ok({
        note_id: note,
        content: body.target_content_format === 2 ? JSON.stringify([...rows, p("")]) : bodyText,
      });
    if (endpoint !== "import_doc" && endpoint !== "append_doc") throw Error("unexpected");
    sent.push(endpoint);
    if (body.content.startsWith("![")) rows = insert(rows, ++images);
    else if (endpoint === "import_doc") {
      rows = observed;
      bodyText = plain;
    } else {
      rows = [...rows, p(body.content)];
      bodyText += body.content;
    }
    return ok({ note_id: note });
  }, write);
  return { ...client, sent };
}

test("首批拼接文本与标题、表格、代码逐块一致，自动检查后续多张图片结构和图后文字", async () => {
  const { run, sent, calls } = cloud();
  const result = await run("create_rich_note", {
    blocks: [text(markdown), image, text("图一"), image, text("图二")],
    folder_id: "book",
  });
  assert.equal(result.status, "accepted_unverified");
  assert.equal(result.note_id, note);
  assert.equal(result.completed_batches, 5);
  assert.equal(result.verified_batches, 3);
  assert.deepEqual(
    result.batches.map((b) => b.readback),
    ["json", "cloud_image", undefined, "cloud_image", undefined],
  );
  assert.deepEqual(
    result.batches.filter((b) => b.type === "image").map((b) => b.reason_code),
    ["IMAGE_RENDER_UNVERIFIED", "IMAGE_RENDER_UNVERIFIED"],
  );
  assert.deepEqual(sent, ["import_doc", "append_doc", "append_doc", "append_doc", "append_doc"]);
  assert.ok(calls.filter((c) => c.endpoint === "append_doc").every((c) => c.body.note_id === note));
  assert.doesNotMatch(JSON.stringify(result), /example\.org|private-image|item-|cursor-|uname|base64/);
});

test("普通新建也能核验表格和多行代码，保留注释、缩进、空行和 Unicode", async () => {
  const lines = ["# 保留", "  echo 🐧", "", "uname -a"];
  const { run, sent } = cloud({
    observed: [title, table, code(...lines)],
    plain: joined.replace("uname -a", lines.join("")),
  });
  const result = await run("create_note", {
    content: markdown.replace("uname -a", lines.join("\n")).replaceAll("\n", "\r\n"),
  });
  assert.equal(result.readback, "json");
  assert.equal(result.status, "verified");
  assert.deepEqual(sent, ["import_doc"]);
});

test("即使拼接正文完全相同，任何块、层次、顺序、表格边界、语言或代码行冲突均停止", async () => {
  for (const observed of [
    [p(joined)],
    [p("试验"), table, command],
    [{ ...title, meta: false }, table, command],
    [title, command, table],
    [title, table],
    [title, table, command, picture(1)],
    [title, table, command, p("")],
    [title, table, command, p("多余")],
    [title, block("table", row("接口", "路数"), row("RS48", "54")), command],
    [title, block("table", row("接口", "路数", "RS485", "4")), command],
    [title, block("table", block("tr", p("接口"), p("路数")), row("RS485", "4")), command],
    [title, table, { ...command, lang: "bash" }],
    [title, table, code("uname ", "-a")],
    [title, table, code("uname -a", "")],
    [title, table, code("uname -b")],
    [title, table, { ...command, children: [p("uname -a")] }],
    [title, table, code("uname -a "), p("")],
    [title, table, block("code_block", block("code_line", { text: "uname -a", children: [] }))],
  ]) {
    const { run, sent } = cloud({ observed });
    const result = await run("create_rich_note", { blocks: [text(markdown), image] });
    assert.equal(result.stopped_at, 1);
    assert.equal(result.completed_batches, 0);
    assert.equal(result.accepted_batches, 1);
    assert.equal(result.batches[0].readback, undefined);
    assert.deepEqual(sent, ["import_doc"]);
  }
});

test("不完整或不相关的格式 0 不请求格式 2，结构即使相符也不能继续", async () => {
  for (const plain of [joined.slice(1), joined + "多余", joined.replace("RS4854", "RS4855"), ""]) {
    const { run, calls, sent } = cloud({ plain });
    const result = await run("create_rich_note", { blocks: [text(markdown), image] });
    assert.equal(result.stopped_at, 1);
    assert.deepEqual(sent, ["import_doc"]);
    assert.equal(
      calls.some((c) => c.body.target_content_format === 2),
      false,
    );
  }
});

test("可单独要求核验首图与追加图片，旧图临时地址轮换不影响新增结构判断", async () => {
  for (const append of [false, true]) {
    const { run, sent } = cloud({
      prior: append ? [p("原文"), picture(0)] : [],
      insert: (_, n) => [...(append ? [p("原文"), picture(0, { url: "rotated" })] : []), picture(n)],
    });
    const result = await run(append ? "append_rich_note" : "create_rich_note", {
      ...(append ? { note_id: note } : {}),
      verify_images: true,
      blocks: [image, text("后文")],
    });
    assert.equal(result.status, "accepted_unverified");
    assert.equal(result.completed_batches, 2);
    assert.equal(result.verified_batches, 1);
    assert.equal(result.batches[0].readback, "cloud_image");
    assert.equal(result.batches[0].reason_code, "IMAGE_RENDER_UNVERIFIED");
    assert.deepEqual(sent, [append ? "append_doc" : "import_doc", "append_doc"]);
    assert.doesNotMatch(JSON.stringify(result), /example\.org|private-image|rotated|base64/);
  }
});

test("原图未变、旧图替换、重用 ID、额外插入或图片结构残缺时停止，不返回 URL", async () => {
  for (const insert of [
    (rows) => rows,
    () => [p("原文"), picture(1)],
    () => [p("变动"), picture(0), picture(1)],
    (rows) => [...rows, picture(0)],
    (rows) => [...rows, picture(1, { id: "item-0" })],
    (rows) => [...rows, { ...picture(1), id: "cursor-0" }],
    (rows) => [...rows, picture(1), picture(2)],
    (rows) => [...rows, picture(1), p("意外追加")],
    (rows) => [...rows, p("")],
    (rows) => [...rows, { ...picture(1), children: picture(1).children.slice(0, -1) }],
    ...[
      { url: " " },
      { caption: ["说明"] },
      { children: [p("")] },
      { id: "" },
      { mediaType: "9" },
      { isAttachment: 0 },
      { type: "image" },
    ].map((extra) => (rows) => [...rows, picture(1, extra)]),
  ]) {
    const { run, sent } = cloud({ prior: [p("原文"), picture(0)], insert });
    const result = await run("append_rich_note", {
      note_id: note,
      verify_images: true,
      blocks: [image, text("不应写入")],
    });
    assert.equal(result.stopped_at, 1);
    assert.equal(result.completed_batches, 0);
    assert.equal(result.accepted_batches, 1);
    assert.equal(result.batches[0].readback, undefined);
    assert.deepEqual(sent, ["append_doc"]);
    assert.doesNotMatch(JSON.stringify(result), /example\.org|private-image|item-|cursor-|base64/);
  }
});

test("结构核验开启后自动停止缺图的批次，按名称创建不提升为位置已确认", async () => {
  const { run, sent } = cloud({ insert: (rows) => rows });
  const result = await run("create_rich_note", {
    blocks: [text(markdown), image, text("不应写入")],
    folder_name: "合成",
  });
  assert.equal(result.status, "partial_success");
  assert.equal(result.stopped_at, 2);
  assert.equal(result.completed_batches, 1);
  assert.equal(result.verified_batches, 0);
  assert.equal(result.batches[0].reason_code, "FOLDER_NAME_UNCONFIRMED");
  assert.equal(result.batches[0].readback, "json");
  assert.equal(result.batches[1].reason_code, "NO_IMAGE_DELTA");
  assert.deepEqual(sent, ["import_doc", "append_doc"]);
});

test("图片可接在原有编辑器空段后，但不能把两个额外空段视为原有段落", async () => {
  for (const keep of [1, 2]) {
    const { run, sent } = cloud({
      insert: (rows, n) => [...rows, ...Array(keep).fill(block("p")), picture(n)],
    });
    const result = await run("create_rich_note", { blocks: [text(markdown), image, text("后文")] });
    assert.equal(result.completed_batches, keep === 1 ? 3 : 1);
    assert.equal(result.batches[1].readback, keep === 1 ? "cloud_image" : undefined);
    assert.equal(sent.length, keep === 1 ? 3 : 2);
  }
});

test("图片预读发现两种格式相互矛盾时不发起任何追加", async () => {
  const { error, sent } = cloud({ prior: [p("另一篇")] });
  const failure = await error("CONTENT_CONFLICT", "append_rich_note", {
    note_id: note,
    verify_images: true,
    blocks: [image],
  });
  assert.equal(failure.accepted_batches, 0);
  assert.deepEqual(sent, []);
});

test("拼接文本一致时不允许把二级标题认作一级标题", async () => {
  const { run, sent } = cloud();
  const result = await run("create_rich_note", { blocks: [text("#" + markdown), image] });
  assert.equal(result.stopped_at, 1);
  assert.equal(result.batches[0].reason_code, "CONTENT_MISMATCH");
  assert.deepEqual(sent, ["import_doc"]);
});
