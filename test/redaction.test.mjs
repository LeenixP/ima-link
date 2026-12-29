import assert from "node:assert/strict";
import test from "node:test";
import { config, redact } from "../dist/config.js";
import { auth, note, ok, setup } from "./fixture.mjs";

const han = "https://example.invalid/doc?expires=42&filename=资料.pdf&sig=TESTONLY";
const parens = "https://example.invalid/sample?expires=123&name=fw(1).bin&X-Amz-Signature=TESTONLY";
const plain = "https://example.invalid/public?name=资料(1).pdf&format=raw";
const mask = "[已隐藏]";
const cfg = config(auth);

for (const [label, url] of [
  ["中文文件名", han],
  ["成对括号", parens],
]) {
  test(`签名链接中的${label}不能截断脱敏范围`, async () => {
    assert.equal(redact(url, cfg), mask);
    const { call } = setup(() => ok({ content: url }));
    const result = await call("get_note", { note_id: note });
    assert.equal(result.structuredContent.content, mask);
    assert.doesNotMatch(JSON.stringify(result.content), /TESTONLY|example\.invalid/);
  });
}

test("签名在前、中、后的位置均隐藏整条链接，保留 Markdown 和相邻正文", () => {
  for (const url of [
    han,
    parens,
    "https://example.invalid/a?sig=TESTONLY&filename=资料.pdf",
    "https://example.invalid/a?sig=TESTONLY&filename=fw中文(2).bin",
    "https://example.invalid/a?sig=TESTONLY&filename=RK3576调试资料.pdf",
    "https://example.invalid/a?name=固件(1).bin&X-Amz-Signature=TESTONLY&expires=42",
    "https://example.invalid/a?expires=1&name=固件(版本(2)).bin&sig=TESTONLY",
    "https://example.invalid/a?expires=1&name=固件（版本）.bin&sig=TESTONLY",
  ]) {
    assert.equal(redact("|[下载](" + url + ")|保留|", cfg), "|[下载](" + mask + ")|保留|");
    assert.equal(redact("`" + url + "`，后文", cfg), "`" + mask + "`，后文");
    assert.equal(redact(url + "紧邻正文。", cfg), mask + "紧邻正文。");
  }
  assert.equal(
    redact("[公开](" + plain + ")[私有](" + han + ")", cfg),
    "[公开](" + plain + ")[私有](" + mask + ")",
  );
  assert.equal(redact(plain, cfg), plain);
  assert.equal(redact(han + "（附件）", cfg), mask + "（附件）");
  assert.equal(redact(han + "另见" + plain, cfg), mask + "另见" + plain);
  assert.equal(redact(han + "😀后文", cfg), mask + "😀后文");
});

test("分片前统一脱敏，结构化结果与文本回退均能无损续读", async () => {
  const source = [
    "开头😀",
    "[附件](" + han + ")",
    "|" + parens + "|正文|",
    han + "继续。",
    plain,
    ...Object.values(auth),
  ].join("\n");
  const expected = [
    "开头😀",
    "[附件](" + mask + ")",
    "|" + mask + "|正文|",
    mask + "继续。",
    plain,
    mask,
    mask,
  ].join("\n");
  const { call } = setup(() => ok({ content: source }));
  let offset = 0,
    text = "",
    fallback = "";
  while (offset < Array.from(expected).length) {
    const result = await call("get_note", { note_id: note, max_chars: 7, offset });
    assert.equal(result.isError, false);
    const part = result.structuredContent;
    const preview = JSON.parse(result.content[0].text);
    assert.deepEqual(preview, part);
    assert.equal(part.offset, offset);
    assert.equal(part.total_chars, Array.from(expected).length);
    assert.equal(part.next_offset, Math.min(offset + 7, part.total_chars));
    text += part.content;
    fallback += preview.content;
    offset = part.next_offset;
    assert.equal(part.is_end, offset === part.total_chars);
  }
  for (const value of [text, fallback]) {
    assert.doesNotMatch(value, /TESTONLY|synthetic-|expires=/);
    assert.equal(value, expected);
  }
});

const signedFiles = [
  [
    "全角逗号和前置过期时间",
    "[下载](https://example.invalid/doc?expires=42&filename=资料（终稿，已审）.pdf&sig=TESTONLY)需双网口。",
    "[下载]([已隐藏])需双网口。",
  ],
  [
    "仅末尾签名",
    "[下载](https://example.invalid/doc?filename=资料（终稿，已审）.pdf&sig=TESTONLY)需双网口。",
    "[下载]([已隐藏])需双网口。",
  ],
  [
    "裸链接紧邻小数",
    "参考 https://example.invalid/d?sig=TESTONLY&file=固件.bin交期12.5天。",
    "参考 [已隐藏]交期12.5天。",
  ],
  [
    "嵌套括号、表格和同行多链接",
    "|[甲](https://example.invalid/d?name=资料(v2（审，核、对；齐）).pdf&X-Amz-Signature=FAKEVAL&v=2)[乙](" +
      plain +
      ")|",
    "|[甲]([已隐藏])[乙](" + plain + ")|",
  ],
  [
    "裸链接中的标点和行内代码",
    "`https://example.invalid/d?name=资料(审，核、对；齐)&signature=FAKEVAL`交期2.75周。",
    "`[已隐藏]`交期2.75周。",
  ],
  [
    "明确目标内的标点",
    "[图](https://example.invalid/附录、图，旧；新?token=FAKEVAL&name=1版)正文",
    "[图]([已隐藏])正文",
  ],
  [
    "日期与单位",
    "https://example.invalid/a?sig=FAKEVAL&file=固件.bin交付2027.01.02，温度12.5℃。",
    "[已隐藏]交付2027.01.02，温度12.5℃。",
  ],
  [
    "表情和普通链接",
    "https://example.invalid/a?sig=FAKEVAL&file=固件.bin😀余量1.5V。" + plain,
    mask + "😀余量1.5V。" + plain,
  ],
  [
    "普通中文链接",
    "[参考](https://example.invalid/资料（新，旧）.pdf?view=1)继续。",
    "[参考](https://example.invalid/资料（新，旧）.pdf?view=1)继续。",
  ],
  ["凭证和 Bearer", Object.values(auth).join(" ") + " Bearer FAKEVAL", mask + " " + mask + " Bearer " + mask],
];
for (const [label, source, expected] of signedFiles) {
  test("链接边界 · " + label, () => assert.equal(redact(source, cfg), expected));
}

for (const tool of ["get_note", "read_knowledge_note"]) {
  test(tool + " 多行脱敏后按 7 个码点续读，两种输出逐页一致", async () => {
    const source = signedFiles
      .map((row) => row[1])
      .join("\n")
      .repeat(4);
    const expected = signedFiles
      .map((row) => row[2])
      .join("\n")
      .repeat(4);
    const chars = Array.from(expected);
    const { call } = setup(({ endpoint }) =>
      endpoint === "get_media_info"
        ? ok({ media_type: 11, notebook_ext_info: { notebook_id: note } })
        : ok({ content: source }),
    );
    const id = tool === "get_note" ? { note_id: note } : { media_id: "001" };
    let body = "",
      text = "";
    for (let offset = 0; offset < chars.length; offset += 7) {
      const response = await call(tool, { ...id, max_chars: 7, offset });
      assert.equal(response.isError, false);
      const page = response.structuredContent;
      const fallback = JSON.parse(response.content[0].text);
      assert.deepEqual(fallback, page);
      assert.equal(page.offset, offset);
      assert.equal(page.total_chars, chars.length);
      assert.equal(page.next_offset, Math.min(offset + 7, chars.length));
      assert.equal(page.is_end, offset + 7 >= chars.length);
      assert.equal(page.content, chars.slice(offset, offset + 7).join(""));
      body += page.content;
      text += fallback.content;
    }
    for (const value of [body, text]) {
      assert.doesNotMatch(value, /FAKEVAL|TESTONLY|[?&](?:sig|expires|X-Amz-Signature)=|synthetic-/);
      assert.equal(value, expected);
      assert.equal(value, redact(source, cfg));
    }
  });
}

test("长正文扫描处理大量分隔符和深层成对括号", () => {
  const block = "正文📝\n".repeat(50000);
  const url =
    "https://example.invalid/x?file=" +
    "(".repeat(8000) +
    "资料，审；核、对" +
    ")".repeat(8000) +
    "&sig=FAKEVAL";
  assert.equal(redact(block + "[下载](" + url + ")结束", cfg), block + "[下载]([已隐藏])结束");
});
