import assert from "node:assert/strict";
import test from "node:test";
import { discover, examine } from "../scripts/phone.mjs";
import { sha256 } from "../scripts/live-checks.mjs";
const scope = { book: "qa", base: "kb", folders: { recordings: "recordings" } };
const now = Date.now();
const row = {
  note_id: "phone",
  title: "无编号自动标题",
  create_time: now,
  summary: "IMALINK-3576 RK3568 工业网关 客户技术需求",
};
function metadata(rows, options = {}) {
  const calls = [];
  const call = async (tool, input) => {
    calls.push(tool);
    if (tool === "list_notes")
      return { note_book_list: input.folder_id ? (options.inBook ?? []) : rows, is_end: true };
    assert.equal(tool, "search_notes");
    return { search_note_infos: options.search ?? rows, is_end: true };
  };
  return { call, calls };
}
test("未提供标题时多项信号定位手机样本，排除同日合成资料", async () => {
  const { call } = metadata([row, { ...row, note_id: "ordinary", folder_id: "qa" }]);
  assert.equal(await discover(call, scope, now), "phone");
});
test("普通笔记、单词、过期记录和模糊命中不触发读取", async () => {
  const { call, calls } = metadata(
    [
      { ...row, summary: "只有工业网关" },
      { ...row, note_id: "old", create_time: now - 86400000 },
      { ...row, note_id: "auto", title: "IMALINK-3576 QA 图文" },
      { ...row, note_id: "synth" },
    ],
    { inBook: [{ note_id: "synth" }] },
  );
  assert.equal(await discover(call, scope, now), undefined);
  assert.ok(calls.every((name) => ["list_notes", "search_notes"].includes(name)));
});
test("只用本人同一条记录的字面高亮，多个 ID 或列表缺席时拒绝打开", async () => {
  const plain = { ...row, summary: "无关键内容" };
  const match = { ...plain, highlightInfo: { format_content: "<em>IMA</em>LINK-3576，<em>工业</em>网关" } };
  assert.equal(await discover(metadata([plain], { search: [match] }).call, scope, now), "phone");
  await assert.rejects(discover(metadata([], { search: [match] }).call, scope, now), /UNCONFIRMED_PHONE_ID/);
  await assert.rejects(
    discover(metadata([row, { ...row, note_id: "other" }]).call, scope, now),
    /AMBIGUOUS_PHONE_SAMPLE/,
  );
});
function client(options = {}) {
  let linked = !!options.linked;
  const events = [];
  const text = options.text ?? "IMALINK-3576 RK3568 工业网关 录音原文 会议纪要";
  const json = JSON.stringify([{ type: "p", children: [{ text }] }]);
  function doc(s, format, more = {}) {
    return {
      note_id: "phone",
      format,
      content: s,
      revision: sha256(s),
      offset: 0,
      total_chars: s.length,
      next_offset: s.length,
      is_end: true,
      ...more,
    };
  }
  const call = async (tool, args) => {
    events.push({ tool, args });
    switch (tool) {
      case "get_note":
        return doc(text, "text");
      case "get_note_structure":
        return doc(json, "json");
      case "get_recording_evidence":
        return {
          note_id: "phone",
          sources: { text: { revision: sha256(text) }, json: { revision: sha256(json) } },
        };
      case "list_knowledge":
        return {
          is_end: true,
          current_path: [
            { folder_id: "kb" },
            { folder_id: "recordings", parent_folder_id: "kb", name: "recordings" },
          ],
          knowledge_list: linked
            ? [{ media_id: "m", title: "IMALINK-3576 phone", media_type: 11, parent_folder_id: "recordings" }]
            : [],
        };
      case "add_note_to_knowledge":
        linked = true;
        return { status: "verified", media_id: "m", note_id: "phone" };
      case "get_media_info":
        return { media_id: "m", media_type: 11, note_id: "phone", ...options.info };
      case "read_media":
        return doc(text, "text", { media_id: "m", source: "original" });
      case "read_knowledge_note":
        return doc(text, "text", { media_id: "m" });
      case "search_knowledge":
        return { info_list: [{ media_id: "m", parent_folder_id: "recordings" }] };
      default:
        assert.fail(tool);
    }
  };
  return { call, events };
}
test("先按独立 ID 读两种正文，挂库后逐项比对，凭已有意图恢复不重复提交", async () => {
  for (const linked of [false, true]) {
    const { call, events } = client({ linked });
    const log = [];
    await examine(
      call,
      scope,
      "phone",
      (entry) => log.push(entry),
      true,
      async (_id, _occupied, versions) => ({
        existing: linked,
        ...versions,
        media_id: "m",
        persist: async () => {},
      }),
    );
    assert.deepEqual(
      events.slice(0, 2).map((e) => e.tool),
      ["get_note", "get_note_structure"],
    );
    assert.ok(
      events.slice(0, 3).every((r) => !r.args.query && !r.args.markers && r.args.note_id === "phone"),
    );
    assert.equal(events.filter((e) => e.tool === "add_note_to_knowledge").length, linked ? 0 : 1);
    assert.ok(log[1].same_text && log[1].same_json);
    assert.equal(log[0].phone_completeness, "unverified");
    assert.doesNotMatch(JSON.stringify(log), /3576|工业网关/);
  }
});
test("已登记但目录缺失时不重放，正文身份不符不挂库", async () => {
  for (const [options, code] of [
    [{}, /RECONCILE_BEFORE_CONTINUING/],
    [{ text: "非测试内容" }, /UNCONFIRMED_BODY_IDENTITY/],
  ]) {
    const { call, events } = client(options);
    await assert.rejects(
      examine(
        call,
        scope,
        "phone",
        () => {},
        true,
        async () => ({ existing: true }),
      ),
      code,
    );
    assert.ok(!events.some((e) => e.tool === "add_note_to_knowledge"));
  }
});
test("行业词、旧笔记更新和未扫描完的列表不构成测试授权", async () => {
  const rows = [
    { ...row, summary: "RK3568 工业网关 客户技术需求" },
    { ...row, note_id: "old", create_time: now - 86400000, modify_time: now },
  ];
  assert.equal(await discover(metadata(rows).call, scope, now), undefined);
  const { call } = metadata([row]);
  await assert.rejects(
    discover(
      async (tool, args) => ({ ...(await call(tool, args)), is_end: tool !== "search_notes" }),
      scope,
      now,
    ),
    /INCOMPLETE_DISCOVERY/,
  );
});
test("无录音线索或错误媒体归属均不得确认关联", async () => {
  const ordinary = client({ text: "IMALINK-3576 RK3568 工业网关" });
  await assert.rejects(
    examine(
      ordinary.call,
      scope,
      "phone",
      () => {},
      true,
      async () => assert.fail(),
    ),
    /UNCONFIRMED_RECORDING/,
  );
  for (const info of [{ knowledge_base_id: "other" }, { parent_folder_id: "other" }]) {
    const { call } = client({ linked: true, info });
    await assert.rejects(
      examine(
        call,
        scope,
        "phone",
        () => {},
        true,
        async () => ({ existing: true, media_id: "m" }),
      ),
      /IDENTITY_CONFLICT/,
    );
  }
});
