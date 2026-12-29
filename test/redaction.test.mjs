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
