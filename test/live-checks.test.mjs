import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { config } from "../dist/config.js";
import { capabilities, tools } from "../dist/server.js";
import {
  comparePhone,
  complete,
  extensions,
  marker,
  pages,
  publicUrls,
  references,
  sha256,
} from "../scripts/live-checks.mjs";
import { childEnv, runLive } from "../scripts/live.mjs";

// Always inject a synthetic environment and a closed-world SDK client. Only
// use the compiled server's tool schemas and offline capability discovery.
const name = "ima-link-test";
const base = { id: "synthetic-base", name };
const book = { folder_id: "synthetic-book", name };
const sample = {
  folder_id: book.folder_id,
  note_id: "synthetic-note",
  title: marker + " synthetic-title",
  create_time: 1770000000000,
};
const ref = {
  kind: "phone",
  transcript: "测试开头\n专属短句📱\n测试结尾",
  unique: "专属短句📱",
  minutes: "单独纪要\n两条待办",
};
const urls = ["https://example.org/synthetic-url", "https://mp.weixin.qq.com/s/synthetic-article"];
const env = {
  IMA_OPENAPI_CLIENTID: "synthetic-client",
  IMA_OPENAPI_APIKEY: "synthetic-key",
  IMA_LIVE_NOTEBOOK_ID: book.folder_id,
  IMA_LIVE_BASE_ID: base.id,
  IMA_LIVE_ROOT: "true",
  IMA_LIVE_WRITE: "true",
  IMA_LIVE_URLS: JSON.stringify(urls),
  IMA_LIVE_REFERENCE: "synthetic-local",
  IMA_READ_ONLY: "false",
  IMA_ALLOW_REMOTE: "true",
  IMA_FILE_PASSWORD: "synthetic-password",
  IMA_ALLOWED_BASE_IDS: "unrelated",
  IMA_DOWNLOAD_ROOT: "unrelated",
  IMA_TOOLS: "unrelated",
};
const end = { is_end: true };
function page(content, { offset = 0, max_chars = 32000 } = {}) {
  const chars = Array.from(content);
  const next_offset = Math.min(chars.length, offset + max_chars);
  return {
    offset,
    content: chars.slice(offset, next_offset).join(""),
    next_offset,
    total_chars: chars.length,
    revision: sha256(content),
    is_end: next_offset === chars.length,
  };
}

async function simulate(
  mode,
  {
    overrides = {},
    handlers = {},
    refs = { [sample.note_id]: ref },
    text = ref.transcript,
    json = { value: ref.minutes },
    directory = [],
    output = "",
    closeFails = false,
  } = {},
) {
  const calls = [],
    events = [],
    errors = [];
  let child,
    closed = false;
  const jsonText = JSON.stringify(json);
  const start = async (input, p) => {
    child = childEnv(input, p, output);
    const caps = capabilities(config(child));
    const api = {
      get_capabilities: () => caps,
      check_connection: () => ({
        authenticated: true,
        notebooks_readable: true,
        locally_allowed: p.mutation,
        addable: true,
      }),
      list_notebooks: () => ({ ...end, note_folder_infos: [book] }),
      list_addable_bases: () => ({ ...end, addable_knowledge_base_list: [base] }),
      search_knowledge_bases: () => ({ ...end, info_list: [base] }),
      get_knowledge_bases: () => ({ infos: [base] }),
      list_knowledge: () => ({ ...end, current_path: [{ folder_id: base.id }], knowledge_list: directory }),
      list_notes: () => ({ ...end, note_book_list: [sample] }),
      search_notes: () => ({ ...end, search_note_infos: [sample] }),
      get_recording_evidence: ({ note_id }) => ({
        note_id,
        sources: {
          text: { target_content_format: 0, hits: [], ...page(text) },
          json: { target_content_format: 2, hits: [], ...page(jsonText) },
        },
      }),
      get_note: (args) => ({ note_id: args.note_id, format: "text", ...page(text, args) }),
      get_note_structure: (args) => ({ note_id: args.note_id, format: "json", ...page(jsonText, args) }),
      get_supported_formats: () => ({ formats: extensions() }),
      validate_file: ({ path }) => ({ ...extensions(path.split(".").at(-1))[0], size: 3 }),
      ...handlers,
    };
    return {
      output,
      close: async () => {
        closed = true;
        if (closeFails) throw new Error("synthetic-cleanup");
      },
      client: {
        getNegotiatedProtocolVersion: () => "2026-07-28",
        listTools: () => ({
          tools: caps.tools.map((name) => ({ name, annotations: { readOnlyHint: !tools[name].write } })),
        }),
        callTool: async ({ name, arguments: args }) => {
          const tool = name.slice(4);
          calls.push({ tool, args });
          if (!tools[name].schema.safeParse(args).success || !Object.hasOwn(api, tool)) {
            errors.push(tool);
            throw new Error("unexpected call");
          }
          const result = await api[tool](args);
          return { isError: !!result.error, structuredContent: result, content: [] };
        },
      },
    };
  };
  const exit = await runLive(
    mode,
    { ...env, ...overrides },
    (row) => events.push(row),
    start,
    async () => refs,
  );
  const summary = events.at(-1);
  assert.deepEqual(errors, []);
  assert.equal(summary.event, "summary");
  assert.equal(summary.exit_code, exit);
  assert.equal(closed, !!child);
  assert.doesNotMatch(
    JSON.stringify(events),
    /synthetic-|专属短句|单独纪要|example\.org|mp\.weixin|[a-f0-9]{64}/i,
  );
  return { events, calls, child, exit, summary, rows: (event) => events.filter((r) => r.event === event) };
}

test("真实入口在 CI 和缺少凭证时停止，导入模块没有副作用", () => {
  for (const [args, input, expected] of [
    [["scripts/live.mjs", "read"], { ...env, CI: "true" }, 1],
    [["scripts/live.mjs", "read"], {}, 2],
    [["scripts/live.mjs", "urls"], { ...env, NODE_TEST_CONTEXT: "child-v8" }, 1],
    [["--input-type=module", "-e", "import './scripts/live.mjs'"], {}, 0],
  ]) {
    const result = spawnSync(process.execPath, args, {
      env: input,
      encoding: "utf8",
      windowsHide: true,
      timeout: 10000,
    });
    assert.equal(result.status, expected);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /synthetic-/);
    if (expected) assert.equal(JSON.parse(result.stdout.trim().split("\n").at(-1)).exit_code, expected);
    else assert.equal(result.stdout, "");
  }
});

test("只读发现不继承写开关、密码、路径或远程权限，未指定笔记本不搜索正文", async () => {
  const { exit, child, calls } = await simulate("read", {
    overrides: { IMA_LIVE_NOTEBOOK_ID: undefined, IMA_LIVE_BASE_ID: undefined },
  });
  assert.equal(exit, 0);
  assert.equal(child.IMA_READ_ONLY, "true");
  assert.equal(child.IMA_ALLOW_REMOTE, "false");
  assert.equal(child.IMA_FILE_PASSWORD, undefined);
  for (const key of ["IMA_ALLOWED_BASE_IDS", "IMA_DOWNLOAD_ROOT", "IMA_UPLOAD_ROOT"])
    assert.equal(child[key], "");
  assert.ok(!calls.some((x) => x.tool === "search_notes"));
});

test("写入需显式授权单库及独立目录，范围冲突时不启动 MCP", async () => {
  for (const overrides of [
    { IMA_LIVE_WRITE: "1" },
    { IMA_LIVE_BASE_ID: "a,b" },
    { IMA_LIVE_ROOT: undefined },
    { IMA_LIVE_FOLDER_ID: base.id },
    { IMA_LIVE_FOLDER_ID: "conflict" },
    { IMA_LIVE_NOTEBOOK_ID: undefined },
  ]) {
    const run = await simulate("write", { overrides });
    assert.notEqual(run.exit, 0);
    assert.equal(run.calls.length, 0);
  }
});

test("认证失败、共享库、错误 ID 和子目录不匹配时不写入", async () => {
  for (const handlers of [
    { check_connection: () => ({ authenticated: false }) },
    { get_knowledge_bases: () => ({ infos: [{ ...base, is_shared: true }] }) },
    { get_knowledge_bases: () => ({ infos: [{ ...base, id: "different" }] }) },
    { list_knowledge: () => ({ ...end, knowledge_list: [], current_path: [{ folder_id: "other" }] }) },
    {},
  ]) {
    const run = await simulate("urls", {
      handlers,
      overrides: { IMA_LIVE_ROOT: undefined, IMA_LIVE_FOLDER_ID: "sub" },
    });
    assert.equal(run.exit, 1);
    assert.ok(!run.calls.some((x) => x.tool === "import_urls"));
  }
});

test("测试编号相同的普通笔记、音频、未标类别及空清单均不能充当手机样本", async () => {
  for (const refs of [
    {},
    { [sample.note_id]: { kind: "markdown" } },
    { audio: { kind: "audio" } },
    { [sample.note_id]: { transcript: ref.transcript, minutes: ref.minutes } },
    { other: ref },
  ]) {
    const run = await simulate("recording", { refs });
    assert.equal(run.exit, 2);
    assert.ok(run.summary.missing > 0);
    assert.equal(run.rows("phone_comparison").length, 0);
    assert.ok(!run.calls.some((x) => x.tool === "get_recording_evidence"));
  }
});

test("提供手机对照且两格式均不匹配，标题、简介、键名和命中次数均不能造成阳性", async () => {
  const run = await simulate("recording", {
    text: marker,
    json: {
      title: ref.transcript,
      summary: ref.minutes,
      [ref.transcript]: "错位",
      highlightInfo: { value: ref.minutes },
    },
  });
  assert.equal(run.exit, 1);
  assert.equal(run.summary.failed, 1);
  assert.equal(run.rows("phone_comparison").length, 2);
  for (const row of run.rows("phone_comparison")) {
    assert.equal(row.reference_provided, true);
    assert.equal(row.reference_matched, false);
    assert.equal(row.matched_reference, false);
  }
});

test("分来源核对，允许完整原文和完整纪要分别出现在两种格式", async () => {
  const run = await simulate("recording", { text: "📱".repeat(32001) + ref.transcript });
  assert.equal(run.exit, 0);
  const [text, json] = run.rows("phone_comparison");
  assert.equal(text.pages, 2);
  assert.equal(text.comparison.transcript, true);
  assert.equal(json.comparison.minutes, true);
  assert.equal(text.reference_matched, false);
  assert.equal(run.rows("phone_sample")[0].reference_matched, true);
  assert.equal(run.child.IMA_READ_ONLY, "true");
  assert.equal(run.child.IMA_ALLOW_MEDIA_READ, "false");
});

test("首中尾片段全中仍不能代替完整文本，手机原文和纪要对照不能相互包含", () => {
  const full = "甲".repeat(40) + "乙".repeat(120) + "丙".repeat(40);
  const result = comparePhone(full.slice(0, 30) + full.slice(40), { ...ref, transcript: full }, false);
  assert.deepEqual(result.anchors.transcript, [true, true, true]);
  assert.equal(result.comparison.transcript, false);
  for (const bad of [
    { minutes: ref.unique },
    { unique: "错误" },
    { kind: "ambiguous" },
    { second_recording: ref.unique },
    { from_ms: 1 },
    { transcript_paths: ["/bad~"] },
    { transcipt: "typo" },
  ]) {
    assert.throws(() => references({ n: { ...ref, ...bad } }));
  }
});

test("多段 JSON 按指定路径逐段比对，不遍历原型、简介或跨块拼接猜测", () => {
  const root = { "a/b": ref.transcript.split("\n"), value: ref.minutes, summary: ref.transcript };
  const paths = ["/a~1b/0", "/a~1b/1", "/a~1b/2"];
  assert.equal(comparePhone(root, ref, true).reference_matched, false);
  const match = (transcript_paths) =>
    comparePhone(root, { ...ref, transcript_paths }, true).reference_matched;
  assert.equal(match(paths), true);
  for (const bad of [paths.slice().reverse(), ["/summary"], ["/__proto__"], ["/absent"]])
    assert.equal(match(bad), false);
});

test("对照缺项、续录缺第二段和可选字段不匹配分别报告", async () => {
  for (const [fields, code] of [
    [{ minutes: undefined }, 2],
    [{ unique: undefined }, 2],
    [{ kind: "multi" }, 2],
    [{ speaker: "未出现的发言人" }, 1],
    [{ timestamp: "未出现的时间" }, 1],
    [{ remark: "未出现的备注" }, 1],
  ]) {
    const run = await simulate("recording", { refs: { [sample.note_id]: { ...ref, ...fields } } });
    assert.equal(run.exit, code);
  }
});

test("缺失格式、一天内索引未命中和证据版本变化都不能通过", async () => {
  for (const [handlers, code] of [
    [
      {
        get_recording_evidence: () => ({
          note_id: sample.note_id,
          sources: {
            text: { ...page(ref.transcript + ref.minutes), target_content_format: 0, hits: [] },
            json: { error: { code: "INVALID_NOTE_JSON" } },
          },
        }),
      },
      2,
    ],
    [{ search_notes: () => ({ ...end, search_note_infos: [] }) }, 1],
    [{ get_note: (args) => ({ note_id: args.note_id, format: "text", ...page("更改", args) }) }, 1],
  ]) {
    const run = await simulate("recording", { handlers, text: ref.transcript + ref.minutes });
    assert.equal(run.exit, code);
  }
});

test("挂库样本须核对目录、媒体、原笔记 ID 和完整正文", async () => {
  const media_id = "synthetic-media";
  const item = { kind: "media", media_type: 11, media_id, parent_folder_id: base.id, title: sample.title };
  for (const note_id of [sample.note_id, "wrong"]) {
    const run = await simulate("recording", {
      directory: [item],
      refs: { [sample.note_id]: { ...ref, kind: "linked", media_id } },
      handlers: {
        get_media_info: () => ({ ...item, note_id }),
        read_knowledge_note: (args) => ({ media_id, note_id, format: "text", ...page(ref.transcript, args) }),
      },
    });
    assert.equal(run.exit, note_id === sample.note_id ? 0 : 1);
  }
});

test("日期窗口和笔记本越界时不读取手机样本正文", async () => {
  for (const options of [
    { refs: { [sample.note_id]: { ...ref, from_ms: 1, before_ms: 2 } } },
    { handlers: { list_notes: () => ({ ...end, note_book_list: [{ ...sample, folder_id: "other" }] }) } },
  ]) {
    const run = await simulate("recording", options);
    assert.equal(run.exit, 1);
    assert.ok(!run.calls.some((c) => c.tool === "get_recording_evidence"));
  }
});

test("独立的普通笔记、音频和多段速记按类别核验，不自动读取其他同名笔记", async () => {
  const item = {
    kind: "media",
    media_type: 15,
    media_id: "synthetic-audio",
    parent_folder_id: base.id,
    title: sample.title,
  };
  const run = await simulate("recording", {
    directory: [item],
    refs: {
      [sample.note_id]: { ...ref, kind: "multi", second_recording: "测试结尾" },
      control: { kind: "markdown" },
      [item.media_id]: { kind: "audio" },
    },
    handlers: {
      list_notes: () => ({
        ...end,
        note_book_list: [sample, { ...sample, note_id: "control" }, { ...sample, note_id: "other" }],
      }),
      get_note: (args) => ({
        note_id: args.note_id,
        format: "text",
        ...page(args.note_id === "control" ? marker : ref.transcript, args),
      }),
      get_media_info: () => item,
    },
  });
  assert.equal(run.exit, 0);
  assert.equal(run.rows("phone_sample").length, 1);
  assert.equal(run.rows("audio_control").length, 1);
  assert.equal(run.rows("markdown_control").length, 1);
  assert.ok(!run.calls.some((c) => c.args.note_id === "other"));
});

test("分页校验拒绝游标循环、伪末页、错 ID、错摘要和重复偏移", async () => {
  await assert.rejects(
    pages(async () => ({ is_end: false, next_cursor: "a", rows: [] }), "list_notes", {}, "rows"),
    /CURSOR_CYCLE/,
  );
  for (const bad of [
    { next_offset: 0 },
    { is_end: false },
    { revision: "bad" },
    { note_id: "other" },
    { total_chars: 9 },
  ]) {
    await assert.rejects(
      complete(async () => ({ note_id: "n", format: "text", ...page("📱"), ...bad }), "get_note", {
        note_id: "n",
      }),
    );
  }
});

test("验收范围为空、未知扩展名和重复选择直接拒绝", () => {
  assert.equal(extensions().length, 22);
  assert.deepEqual(extensions(" .PDF,TxT "), [
    { extension: "pdf", media_type: 1 },
    { extension: "txt", media_type: 13 },
  ]);
  for (const input of ["", "txt,", "pdf,.pdf", "../doc", "zip", "__proto__"])
    assert.throws(() => extensions(input));
});

async function fixtures(t, selected) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima-live-checks-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const output = join(root, "合成 输出");
  await mkdir(output);
  // Byte sentinels test the runner's decision logic. The preflight tool is
  // synthetic here, so this test makes no claim about real file formats.
  for (const { extension } of extensions(selected))
    await writeFile(join(root, marker + "." + extension), "abc");
  return { output, overrides: { IMA_LIVE_SAMPLES: root, IMA_LIVE_EXTENSIONS: selected } };
}

test("22 项上传全部失败时保留逐项结果并退出 1，不打印异常或回执中的任意字段", async (t) => {
  const run = await simulate("media", {
    ...(await fixtures(t)),
    handlers: {
      upload_files: () => ({
        cancelled: false,
        results: [{ index: 0, status: "failed", stage: "synthetic-stage", reason_code: "SYNTHETIC_SECRET" }],
      }),
    },
  });
  assert.equal(run.exit, 1);
  assert.equal(run.summary.failed, 22);
  assert.equal(run.rows("format").length, 22);
  assert.equal(run.calls.filter((x) => x.tool === "upload_files").length, 22);
  assert.doesNotMatch(JSON.stringify(run.events), /SYNTHETIC_SECRET/);
});

test("结果未知、清理警告、错误回执和缺失格式均阻止继续上传", async (t) => {
  const options = await fixtures(t, "txt,csv");
  for (const results of [
    [{ index: 0, status: "unknown" }],
    [{ index: 0, status: "partial_success" }],
    [],
    [{ index: 0, status: "verified", cleanup_failed: true }],
  ]) {
    const run = await simulate("media", {
      ...options,
      handlers: { upload_files: () => ({ cancelled: false, results }) },
    });
    assert.equal(run.exit, 1);
    assert.equal(run.calls.filter((x) => x.tool === "upload_files").length, 1);
  }
  const run = await simulate("media", {
    ...options,
    handlers: { get_supported_formats: () => ({ formats: [] }) },
  });
  assert.equal(run.exit, 1);
  assert.equal(run.rows("format").length, 0);
});

test("跳过同名不冒充上传，检索或查重未命中不能通过，哈希不符不能通过", async (t) => {
  const name = marker + ".txt";
  const item = {
    kind: "media",
    media_id: "synthetic-media",
    title: name,
    media_type: 13,
    parent_folder_id: base.id,
  };
  for (const [scenario, expected] of [
    ["skip", 2],
    ["index", 2],
    ["duplicate", 2],
    ["hash", 1],
    ["ok", 0],
  ]) {
    const options = await fixtures(t, "txt");
    const run = await simulate("media", {
      ...options,
      directory: [item],
      handlers: {
        upload_files: () => ({
          cancelled: false,
          results: [
            {
              ...item,
              index: 0,
              status: scenario === "skip" ? "skipped_duplicate" : "verified",
              file_name: name,
              file_size: 3,
              cos_uploaded: true,
              knowledge_base_id: base.id,
            },
          ],
        }),
        get_media_info: () => item,
        download_files: async ({ files }) => {
          const path = join(options.output, name);
          await writeFile(path, scenario === "hash" ? "bad" : "abc");
          return {
            results: [{ ...item, index: 0, status: "saved", path, sha256: files[0].sha256, size: 3 }],
          };
        },
        read_media: ({ source }) =>
          source === "original"
            ? { ...item, format: "text", source, ...page("abc") }
            : { error: { code: "FIELD_UNAVAILABLE" } },
        search_knowledge: () => ({ ...end, info_list: scenario === "index" ? [] : [item] }),
        check_duplicates: () => ({
          results: [{ name, media_type: 13, is_repeated: scenario !== "duplicate" }],
        }),
      },
    });
    assert.equal(run.exit, expected, scenario);
    if (scenario === "ok") {
      const [row] = run.rows("format");
      assert.equal(row.hash_equal, true);
      assert.equal(row.summary, "unavailable");
      assert.equal(row.original, "text");
    }
  }
});

test("URL 不允许重复、凭证、签名、非 HTTPS 及不足两条", () => {
  for (const bad of [
    urls.slice(0, 1),
    [urls[0], urls[0]],
    ["https://a:b@example.org", urls[1]],
    ["http://example.org", urls[1]],
    [urls[0] + "?%73ignature=x", urls[1]],
  ]) {
    assert.throws(() => publicUrls(JSON.stringify(bad)));
  }
});

test("两条 URL 全失败须退出 1，逐项保留全局索引", async () => {
  const run = await simulate("urls", {
    handlers: {
      import_urls: () => ({
        cancelled: false,
        results: [{ index: 0, status: "failed", code: "synthetic-secret" }],
      }),
    },
  });
  assert.equal(run.exit, 1);
  assert.equal(run.summary.failed, 2);
  assert.deepEqual(
    run.rows("url").map((r) => r.index),
    [0, 1],
  );
});

test("空 URL 回执、索引冲突、传输中断、未知结果均禁止第二次提交", async () => {
  for (const reply of [
    () => ({ cancelled: false, results: [] }),
    () => ({ cancelled: false, results: [{ index: 1, status: "failed" }] }),
    () => {
      throw new Error("synthetic-transport");
    },
    () => ({ cancelled: false, results: [{ index: 0, status: "unknown" }] }),
  ]) {
    const run = await simulate("urls", { handlers: { import_urls: reply } });
    assert.equal(run.exit, 1);
    assert.equal(run.calls.filter((c) => c.tool === "import_urls").length, 1);
  }
});

test("普通网页、微信文章和批量部分失败分别核对，不能仅凭 verified 通过", async () => {
  const items = urls.map((_, i) => ({
    index: 0,
    kind: "media",
    status: "verified",
    ret_code: 0,
    media_type: i ? 6 : 2,
    parent_folder_id: base.id,
    media_id: "synthetic-" + i,
  }));
  for (const [scenario, expected] of [
    ["ok", 0],
    ["partial", 1],
    ["noDirectory", 1],
  ]) {
    const input = scenario === "partial" ? [...urls, "https://example.org/synthetic-missing"] : urls;
    const run = await simulate("urls", {
      overrides: { IMA_LIVE_URLS: JSON.stringify(input) },
      directory: scenario === "noDirectory" ? [] : items,
      handlers: {
        import_urls: ({ urls: group }) => ({
          cancelled: false,
          results: group.map((url, index) => items[urls.indexOf(url)] ?? { index, status: "failed" }),
        }),
        get_media_info: ({ media_id }) => items.find((item) => item.media_id === media_id),
        read_media: ({ source, media_id }) =>
          source === "original"
            ? {
                ...items.find((item) => item.media_id === media_id),
                source,
                format: "html",
                ...page("<p>synthetic-content</p>"),
              }
            : { error: { code: "FIELD_UNAVAILABLE" } },
      },
    });
    assert.equal(run.exit, expected);
    assert.equal(run.rows("url").length, input.length);
  }
});

test("普通笔记写入回执不确定时，不追加、不挂库且不输出敏感信息", async () => {
  for (const status of ["accepted_unverified", "unknown", "partial_success", "failed", "verified"]) {
    const run = await simulate("write", {
      handlers: { create_note: () => ({ status, note_id: sample.note_id }) },
    });
    assert.notEqual(run.exit, 0);
    assert.ok(!run.calls.some((c) => c.tool === "append_note"));
  }
});

test("写入后验证长内容、重复追加、图文顺序及挂库，图片渲染保留人工核对", async () => {
  for (const scenario of ["ok", "duplicate", "reordered", "partial"]) {
    let note, rich, body, richBody, linked;
    const run = await simulate("write", {
      handlers: {
        list_notes: () => ({ ...end, note_book_list: [note, rich].filter(Boolean) }),
        create_note: ({ content }) => {
          body = content;
          note = { ...sample, note_id: "synthetic-new", title: content.split("\n")[0].slice(2) };
          return { ...note, status: "verified" };
        },
        append_note: ({ note_id, content }) => {
          body += "\n" + content.repeat(scenario === "duplicate" ? 2 : 1);
          return { note_id, status: "verified" };
        },
        get_note: (args) => ({ note_id: args.note_id, format: "text", ...page(body, args) }),
        get_note_structure: (args) => ({
          note_id: args.note_id,
          format: "json",
          ...page(
            JSON.stringify({
              value: args.note_id === note.note_id ? body : richBody,
            }),
            args,
          ),
        }),
        search_notes: () => ({ ...end, search_note_infos: [note] }),
        create_rich_note: ({ blocks }) => {
          rich = { ...sample, note_id: "synthetic-rich", title: blocks[0].text.split("\n")[0].slice(2) };
          richBody = blocks.map((b) => b.text ?? "");
          if (scenario === "reordered") richBody.reverse();
          return {
            ...rich,
            status: "accepted_unverified",
            completed_batches: scenario === "partial" ? 3 : 7,
            total_batches: 7,
            batches: blocks.map(({ type }, i) => ({
              type,
              index: i + 1,
              status: type === "image" ? "accepted_unverified" : "verified",
              reason_code: type === "image" ? "IMAGE_RENDER_UNVERIFIED" : undefined,
            })),
          };
        },
        add_note_to_knowledge: ({ title, note_id }) => {
          linked = {
            title,
            note_id,
            media_id: "synthetic-link",
            media_type: 11,
            kind: "media",
            parent_folder_id: base.id,
          };
          return { ...linked, status: "verified" };
        },
        list_knowledge: () => ({ ...end, knowledge_list: linked ? [linked] : [] }),
        get_media_info: () => linked,
      },
    });
    assert.equal(run.exit, scenario === "ok" ? 2 : 1, scenario);
    assert.equal(!!linked, scenario === "ok");
    if (linked) assert.equal(run.summary.unverified, 1);
  }
});

test("会话清理失败单独记录，不覆盖已完成的验证项", async () => {
  const run = await simulate("read", { closeFails: true });
  assert.equal(run.exit, 1);
  assert.equal(run.rows("read")[0].status, "passed");
  assert.equal(run.rows("cleanup")[0].status, "failed");
});
