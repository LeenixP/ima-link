import assert from "node:assert/strict";

const signed = "https://example.invalid/doc?filename=资料（终稿，已审）.pdf&sig=PAGESECRET";
const markdown = '# "客户" \\ 接口😀\n|[附件](' + signed + ")|交期12.5天|\n";
export const pages = {
  ascii: { source: "A".repeat(5000) },
  chinese: { source: "中".repeat(5000) },
  markdown: {
    source: markdown.repeat(140),
    expected: markdown.replace(signed, "[已隐藏]").repeat(140),
    limit: 733,
  },
  maximum: { source: "🧭".repeat(32000) + "尾页", limit: 32000 },
  empty: { source: "" },
};

export async function checkPages(call, tool, id) {
  const { source, expected = source, limit } = pages[id];
  const chars = Array.from(expected);
  const target = tool === "get_note" ? { note_id: id } : { media_id: "media-" + id };
  const size = limit ?? 4000;
  let joined = "";
  for (let offset = 0; offset < Math.max(1, chars.length); offset += size) {
    const args = { ...target, offset };
    if (limit !== undefined) args.max_chars = limit;
    const result = await call(tool, args);
    assert(!result.isError);
    const page = result.structuredContent;
    const end = Math.min(offset + size, chars.length);
    assert.equal(page.note_id, id);
    if (target.media_id) assert.equal(page.media_id, target.media_id);
    assert.equal(page.offset, offset);
    assert.equal(page.next_offset, end);
    assert.equal(page.is_end, end === chars.length);
    assert.equal(page.total_chars, chars.length);
    assert.equal(page.content, chars.slice(offset, end).join(""));
    assert.equal(result.content[0].type, "text");
    const text = result.content[0].text;
    assert.doesNotMatch(text, /PAGESECRET/);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      assert.fail(
        `${tool}/${id} 的文本不是完整 JSON，长度 ${Array.from(text).length}，结构化 next_offset=${page.next_offset}`,
      );
    }
    assert.deepEqual(parsed, page);
    joined += parsed.content;
  }
  assert.equal(joined, expected);
}
