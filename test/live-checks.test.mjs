import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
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
    scope,
    cliRoot,
  } = {},
) {
  const calls = [],
    events = [],
    waits = [],
    errors = [];
  let scopeCalls = 0;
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
    {
      scope: async (input) => {
        scopeCalls++;
        if (!scope || input.IMA_LIVE_AUTO !== "true") {
          errors.push("unexpected scope lookup");
          throw new Error("isolated");
        }
        return scope(input);
      },
      wait: async (ms) => waits.push(ms),
      cliRoot,
    },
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
  return {
    events,
    calls,
    child,
    exit,
    summary,
    scopeCalls,
    waits,
    rows: (event) => events.filter((r) => r.event === event),
  };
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
  const { exit, child, calls, scopeCalls } = await simulate("read", {
    overrides: { IMA_LIVE_NOTEBOOK_ID: undefined, IMA_LIVE_BASE_ID: undefined },
  });
  assert.equal(exit, 0);
  assert.equal(child.IMA_READ_ONLY, "true");
  assert.equal(child.IMA_PRIVATE_BASE_ONLY, undefined);
  assert.equal(child.IMA_ALLOW_REMOTE, "false");
  assert.equal(child.IMA_FILE_PASSWORD, undefined);
  for (const key of ["IMA_ALLOWED_BASE_IDS", "IMA_DOWNLOAD_ROOT", "IMA_UPLOAD_ROOT"])
    assert.equal(child[key], "");
  assert.ok(!calls.some((x) => x.tool === "search_notes"));
  assert.equal(scopeCalls, 0);
});

const auto = {
  name: "ima-link-test-abc123",
  book: "synthetic-verified-book",
  base: "synthetic-verified-base",
  folders: { notes: "synthetic-notes", websites: "synthetic-websites" },
};
const autoOptions = { overrides: { IMA_LIVE_AUTO: "true" }, scope: () => auto };
function autoHandlers(entries = () => []) {
  const item = { id: auto.base, name: auto.name };
  const root = { kind: "folder", folder_id: item.id, name: item.name };
  const folders = Object.entries(auto.folders).map(([name, folder_id]) => ({
    kind: "folder",
    folder_id,
    parent_folder_id: item.id,
    name,
  }));
  return {
    list_notebooks: () => ({ ...end, note_folder_infos: [{ folder_id: auto.book, name: auto.name }] }),
    search_knowledge_bases: ({ query }) => ({ ...end, info_list: query === item.name ? [item] : [] }),
    list_addable_bases: () => ({ ...end, addable_knowledge_base_list: [item] }),
    get_knowledge_bases: ({ ids }) => ({ infos: ids[0] === item.id ? [item] : [] }),
    list_knowledge: ({ knowledge_base_id, folder_id }) => {
      const current = folders.find((row) => row.folder_id === folder_id);
      if (knowledge_base_id !== item.id || (folder_id && !current)) throw new Error("wrong scope");
      return {
        ...end,
        current_path: current ? [root, current] : [root],
        knowledge_list: current ? entries(folder_id) : folders,
      };
    },
  };
}

test("自动读取只用已核验的名称和 ID，隔离旧配置并在 notes 内只读定位", async () => {
  const run = await simulate("read", {
    ...autoOptions,
    handlers: autoHandlers(),
    overrides: { ...autoOptions.overrides, IMA_LIVE_NAME: "stale", IMA_LIVE_FOLDER_ID: "stale" },
  });
  assert.equal(run.exit, 0);
  assert.equal(run.scopeCalls, 1);
  assert.equal(run.child.IMA_PRIVATE_BASE_ONLY, "true");
  assert.equal(run.child.IMA_ALLOWED_BASE_IDS, "");
  assert.equal(run.child.IMA_READ_ONLY, "true");
  assert.deepEqual(
    run.calls.filter((x) => x.tool === "list_knowledge").map((x) => x.args.folder_id),
    [undefined, auto.folders.notes],
  );
  assert.deepEqual(
    run.calls.filter((x) => x.tool === "search_notes").map((x) => x.args.folder_id),
    [auto.book, auto.book],
  );
});

test("自动模式缺少授权、凭证或处于 CI 时不调用范围核验，不启动会话", async () => {
  for (const flag of [{ IMA_LIVE_WRITE: "false" }, { CI: "1" }, { IMA_OPENAPI_APIKEY: "" }]) {
    const run = await simulate("write", { overrides: { ...autoOptions.overrides, ...flag } });
    assert.notEqual(run.exit, 0);
    assert.equal(run.scopeCalls, 0);
    assert.equal(run.child, undefined);
  }
});

test("自动核验失败或目标缺失时禁止回退手动 ID 和根目录，异常信息脱敏", async () => {
  for (const patch of [
    null,
    { name: "" },
    { base: "" },
    { book: undefined },
    { folders: {} },
    { folders: { notes: auto.base } },
  ]) {
    const run = await simulate("write", {
      ...autoOptions,
      scope: () => {
        if (!patch) throw new Error("synthetic-sensitive-scope");
        return { ...auto, ...patch };
      },
    });
    assert.equal(run.exit, 1);
    assert.equal(run.scopeCalls, 1);
    assert.equal(run.child, undefined);
  }
});

test("自动核验后发现权限变化或者目录 ID 同名冲突时停止写入", async () => {
  for (const handlers of [
    { get_knowledge_bases: () => ({ infos: [{ id: auto.base, name: auto.name, member_count: 2 }] }) },
    { get_knowledge_bases: () => ({ infos: [{ id: auto.base, name: auto.name, is_public: true }] }) },
    {
      list_knowledge: () => ({
        ...end,
        knowledge_list: [{ kind: "folder", folder_id: "wrong", name: "notes" }],
      }),
    },
  ]) {
    const run = await simulate("write", { ...autoOptions, handlers: { ...autoHandlers(), ...handlers } });
    assert.equal(run.exit, 1);
    assert.ok(!run.calls.some((x) => x.tool === "create_note"));
  }
});

test("自动网址导入只向 websites 提交，回读原目录和媒体详情", async () => {
  const items = [];
  const run = await simulate("urls", {
    ...autoOptions,
    handlers: {
      ...autoHandlers((id) => (id === auto.folders.websites ? [...items] : [])),
      import_urls: () => {
        const item = {
          kind: "media",
          media_id: "synthetic-link-" + items.length,
          title: "synthetic-title-" + items.length,
          media_type: items.length ? 6 : 2,
          parent_folder_id: auto.folders.websites,
          knowledge_base_id: auto.base,
        };
        items.push(item);
        return { cancelled: false, results: [{ ...item, index: 0, status: "verified", ret_code: 0 }] };
      },
      get_media_info: ({ media_id }) => items.find((item) => item.media_id === media_id),
      read_media: ({ source }) => ({
        error: { code: source === "original" ? "NO_ORIGINAL" : "FIELD_UNAVAILABLE" },
      }),
    },
  });
  assert.equal(run.exit, 0);
  assert.equal(run.scopeCalls, 1);
  assert.equal(run.child.IMA_ALLOWED_BASE_IDS, auto.base);
  assert.deepEqual(
    run.calls.filter((x) => x.tool === "import_urls").map((x) => x.args),
    urls.map((url) => ({ knowledge_base_id: auto.base, folder_id: auto.folders.websites, urls: [url] })),
  );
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
    title: "synthetic-page-" + i,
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
    const visible = [];
    const run = await simulate("urls", {
      overrides: { IMA_LIVE_URLS: JSON.stringify(input) },
      directory: scenario === "noDirectory" ? [] : visible,
      handlers: {
        import_urls: ({ urls: group }) => {
          const results = group.map((url, index) => items[urls.indexOf(url)] ?? { index, status: "failed" });
          visible.push(...results.filter((row) => row.status === "verified"));
          return { cancelled: false, results };
        },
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

const remoteFiles = [
  "https://example.org/doc%2EPDF?test=1",
  "https://example.org/fig.png",
  "https://example.org/note.md",
];
function urlSession(cliRoot, change = () => {}) {
  const entries = [];
  const all = [...urls, ...remoteFiles];
  const handlers = {
    ...autoHandlers(() => entries),
    import_urls: ({ urls: group }) => ({
      cancelled: false,
      results: group.map((raw, index) => {
        const i = all.indexOf(raw);
        const title = ["网页", "文章", "doc.PDF", "fig.png", "note.md"][i];
        const row = {
          index,
          title,
          kind: "media",
          media_id: "synthetic-media-" + i,
          media_type: [2, 6, 1, 9, 7][i],
          status: "verified",
          parent_folder_id: auto.folders.websites,
          knowledge_base_id: auto.base,
          ...(i < 2 ? { ret_code: 0 } : { cos_uploaded: true, file_name: title, file_size: 12 }),
        };
        change(row, i);
        entries.push(row);
        return row;
      }),
    }),
    get_media_info: ({ media_id }) => entries.find((item) => item.media_id === media_id),
    read_media: ({ source }) => ({
      error: { code: source === "original" ? "NO_ORIGINAL" : "FIELD_UNAVAILABLE" },
    }),
  };
  const run = (input = all, extra = {}) =>
    simulate("urls", {
      ...autoOptions,
      cliRoot,
      overrides: { ...autoOptions.overrides, IMA_LIVE_URLS: JSON.stringify(input) },
      handlers: { ...handlers, ...extra },
    });
  return { run, entries };
}

test("公开网页、微信、远程 PDF、图片和 Markdown 按输入独立判断类型，不能照抄回执", async () => {
  const good = await urlSession().run();
  assert.equal(good.exit, 0);
  assert.deepEqual(
    good.rows("url").map((row) => row.media_type),
    [2, 6, 1, 9, 7],
  );
  for (const [index, wrong] of [
    [0, { media_type: 1, cos_uploaded: true }],
    [1, { media_type: 2 }],
    [2, { media_type: 2, ret_code: 0 }],
    [2, { media_type: 9 }],
    [3, { media_type: 7 }],
    [4, { media_type: 13 }],
    [2, { file_name: "other.pdf" }],
    [1, { knowledge_base_id: "other" }],
    [0, { url: urls[1] }],
  ]) {
    const result = await urlSession(undefined, (row, i) => {
      if (i === index) Object.assign(row, wrong);
    }).run();
    assert.equal(result.exit, 1);
    assert.equal(result.rows("url").find((row) => row.index === index).status, "failed");
    assert.ok(
      !result.calls.some((c) => c.tool === "read_media" && c.args.media_id === "synthetic-media-" + index),
    );
  }
});

test("目录原有 ID 或第一批后出现的旧条目不能冒充本批新增，拒绝读取正文", async () => {
  for (const initial of [true, false]) {
    const old = {
      kind: "media",
      media_id: "synthetic-media-1",
      media_type: 6,
      title: "文章",
      parent_folder_id: auto.folders.websites,
    };
    const { run, entries } = urlSession(undefined, (_, i) => {
      if (!initial && i === 0) entries.push(old);
      if (i === 1) entries.splice(entries.indexOf(old), 1);
    });
    if (initial) entries.push(old);
    const result = await run(urls);
    assert.equal(result.exit, 1);
    assert.equal(result.rows("url")[1].reason, "INVALID_RECEIPT");
    assert.ok(!result.calls.some((c) => c.args.media_id === old.media_id));
  }
});

async function isolate(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "ima-live-intent-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}

function readOnly(run) {
  assert.equal(run.child.IMA_READ_ONLY, "true");
  assert.equal(run.child.IMA_PRIVATE_BASE_ONLY, "true");
  assert.equal(run.child.IMA_ALLOWED_BASE_IDS, "");
  assert.equal(run.child.IMA_UPLOAD_ROOT, "");
  assert.equal(run.child.IMA_ALLOW_REMOTE, "false");
  assert.ok(run.calls.every(({ tool }) => !tools["ima_" + tool].write));
}

test("仅自动 CLI 的 write 和 urls 创建防重记录，手动和只读调用不落盘", async (t) => {
  const cliRoot = await isolate(t);
  const manual = await writeSession("ok", false, cliRoot)();
  assert.equal(manual.exit, 2);
  const read = await simulate("read", { ...autoOptions, cliRoot, handlers: autoHandlers() });
  assert.equal(read.exit, 0);
  assert.deepEqual(await readdir(cliRoot), []);
});

test("自动 CLI 重启后按稳定 ID 只读复核原笔记、三图、挂库和调序 URL，状态无原始数据", async (t) => {
  const root = await isolate(t);
  const write = writeSession("ok", true, root);
  const first = await write();
  assert.equal(first.exit, 2);
  assert.equal(first.rows("link")[0].recovered, false);
  const again = await write();
  readOnly(again);
  assert.equal(again.exit, 2);
  assert.equal(again.rows("link")[0].recovered, true);
  assert.ok(again.rows("append").every((row) => row.recovered));
  assert.equal(again.rows("image_structure")[0].cloud_images, 3);
  const { run } = urlSession(root);
  assert.equal((await run()).exit, 0);
  const repeated = await run([...remoteFiles, ...urls]);
  readOnly(repeated);
  assert.equal(repeated.exit, 0);
  assert.equal(repeated.rows("url").filter((row) => row.recovered).length, 5);
  const dir = join(root, ".tmp", "live-intents");
  for (const name of await readdir(dir)) {
    assert.match(name, /^[a-f0-9]{64}\.(?:intent|verified)$/);
    assert.doesNotMatch(
      await readFile(join(dir, name), "utf8"),
      /synthetic-|example\.org|mp\.weixin|IMA(LINK|_OPENAPI)|RK3568|图示|技术验证|uname|MIPI/i,
    );
  }
});

test("已确认步骤中断后只执行尚未提交的步骤，旧 URL 不随新链接再次导入", async (t) => {
  const root = await isolate(t);
  const write = writeSession("ok", true, root);
  const first = await write({
    get_note: () => {
      throw new Error("synthetic-read-failed");
    },
  });
  assert.equal(first.exit, 1);
  assert.equal(first.rows("append").length, 2);
  const resumed = await write();
  assert.equal(resumed.exit, 2);
  assert.deepEqual(
    resumed.calls.filter((c) => tools["ima_" + c.tool].write).map((c) => c.tool),
    ["create_rich_note", "add_note_to_knowledge"],
  );
  const { run } = urlSession(root);
  assert.equal((await run(urls)).exit, 0);
  const more = await run();
  assert.equal(more.exit, 0);
  assert.deepEqual(
    more.calls.filter((c) => c.tool === "import_urls").flatMap((c) => c.args.urls),
    remoteFiles,
  );
});

test("追加、挂库或创建失去可靠回执时重启先只读核对，不能凭可见内容补写成功", async (t) => {
  for (const scenario of ["uncertainAppend", "uncertainLink", "partial", "lost"]) {
    const write = writeSession(scenario, true, await isolate(t));
    const first = await write(
      scenario === "lost"
        ? {
            create_note: () => {
              throw new Error("synthetic-loss");
            },
          }
        : {},
    );
    assert.notEqual(first.exit, 0);
    const retry = await write();
    readOnly(retry);
    assert.equal(retry.exit, 2);
    assert.equal(retry.rows("reconcile_write")[0].status, "unverified");
    if (scenario === "uncertainAppend")
      assert.equal(retry.rows("reconcile_write")[0].expected_content_visible, true);
    if (scenario === "uncertainLink") assert.equal(retry.rows("reconcile_write")[0].link_visible, true);
    if (scenario === "partial") assert.ok(!retry.calls.some((c) => c.tool === "get_note"));
  }
});

test("URL 结果未知时只读核对新候选，不重试、不认领、不访问其正文", async (t) => {
  const { run, entries } = urlSession(await isolate(t));
  const lost = await run(urls, {
    import_urls: () => {
      entries.push({
        kind: "media",
        media_id: "synthetic-probable",
        media_type: 2,
        parent_folder_id: auto.folders.websites,
      });
      throw new Error("synthetic-lost");
    },
  });
  assert.equal(lost.exit, 1);
  const retry = await run([...urls].reverse());
  readOnly(retry);
  assert.equal(retry.exit, 2);
  assert.deepEqual(retry.rows("reconcile_url"), [
    { event: "reconcile_url", status: "unverified", index: 1, candidates: 1 },
  ]);
  assert.ok(!retry.calls.some((c) => c.tool === "read_media" || c.tool === "get_media_info"));
});

test("并发自动命令独占意图，重启时损坏记录不允许重放", async (t) => {
  const root = await isolate(t);
  const { run } = urlSession(root);
  const outcomes = await Promise.all([run(urls), run(urls)]);
  const submitted = outcomes.flatMap((r) =>
    r.calls.filter((c) => c.tool === "import_urls").flatMap((c) => c.args.urls),
  );
  assert.deepEqual(submitted, urls);
  assert.ok(outcomes.some((r) => r.exit === 0));
  const dir = join(root, ".tmp", "live-intents");
  const name = (await readdir(dir)).find((name) => name.endsWith(".verified"));
  await writeFile(join(dir, name), "{}");
  const retry = await run(urls);
  assert.equal(retry.exit, 1);
  assert.equal(retry.calls.length, 0);
});

test("独立进程发出 URL 调用后立即退出，下一进程只能读取并报告未核验", async (t) => {
  const root = await isolate(t);
  // No real CLI, transport, setup directory or process credentials. Crash
  // exactly where the client would hand over the first non-idempotent RPC.
  const source = `
    import { runLive, childEnv } from "./scripts/live.mjs";
    import { config } from "./dist/config.js";
    import { capabilities, tools } from "./dist/server.js";
    const auto = ${JSON.stringify(auto)};
    const end = { is_end: true };
    const api = (${autoHandlers.toString()})();
    const start = async (env, p) => {
      const caps = capabilities(config(childEnv(env, p, "")));
      return { close() {}, client: {
        getNegotiatedProtocolVersion: () => "2026-07-28",
        listTools: () => ({ tools: caps.tools.map((name) => ({
          name, annotations: { readOnlyHint: !tools[name].write }
        })) }),
        callTool: ({ name, arguments: args }) => {
          if (name === "ima_import_urls") process.exit(17);
          const data = name === "ima_get_capabilities" ? caps :
            name === "ima_check_connection" ? {
              authenticated: true, notebooks_readable: true, locally_allowed: true, addable: true
            } : api[name.slice(4)](args);
          return { structuredContent: data };
        },
      }};
    };
    const input = ${JSON.stringify({ ...env, ...autoOptions.overrides })};
    await runLive("urls", input, () => {}, start, undefined, {
      scope: async () => auto, cliRoot: process.argv[1]
    });
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", source, root], {
    env: {},
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  assert.equal(child.status, 17);
  assert.equal(child.stdout + child.stderr, "");
  const retry = await urlSession(root).run(urls);
  readOnly(retry);
  assert.equal(retry.exit, 2);
  assert.equal(retry.rows("reconcile_url")[0].candidates, 0);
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

const block = (type, ...children) => ({ type, children });
const paragraph = (text) => block("p", { text });
const heading = (text) => ({ ...block("h1", { text }), meta: true });
const tableRow = (...cells) => block("tr", ...cells.map((text) => block("td", paragraph(text))));
const picture = (id) =>
  block(
    "cursor-side",
    { text: "" },
    { ...block("cloud_image"), id, url: "https://example.org/synthetic-image/" + id },
    { text: "" },
  );

// Simulate the public MCP result after cloud Markdown conversion. Build
// format 0 and format 2 independently so a defect in one cannot mask the other.
function writeSession(scenario, automatic = false, cliRoot) {
  let note, rich, body, richBody, richPlain, linked;
  let firstRichRead = true;
  let listCount = 0,
    linkedCount = 0;
  const searchCount = { title: 0, content: 0 };
  const entries = () => (linked && !(scenario === "lag" && !linkedCount++) ? [linked] : []);
  const handlers = {
    ...(automatic
      ? autoHandlers(entries)
      : {
          list_knowledge: () => ({ ...end, knowledge_list: entries() }),
        }),
    list_notes: ({ cursor }) => {
      if (scenario === "lag") {
        if (!cursor) return { is_end: false, next_cursor: "second", note_book_list: [] };
        if (note && !listCount++) return { ...end, note_book_list: [] };
      }
      const rows = [note, rich].filter(Boolean);
      if (rich && scenario === "partial") rows.pop();
      if (rich && !firstRichRead) {
        if (scenario === "sameTitle") rows.push({ ...rich, note_id: "synthetic-other" });
        if (scenario === "wrongBook") rows[1] = { ...rich, folder_id: "synthetic-other" };
        if (scenario === "suffix") rows[1] = { ...rich, title: rich.title + "-copy" };
      }
      return { ...end, note_book_list: rows };
    },
    create_note: ({ content, folder_id }) => {
      const [header, ...lines] = content.split("\n").filter(Boolean);
      note = { ...sample, folder_id, note_id: "synthetic-new", title: header.slice(2) };
      body = lines;
      return { ...note, readback: "json", status: "verified" };
    },
    append_note: ({ note_id, content }) => {
      body.push(content);
      if (scenario === "duplicate") body.push(content);
      return { note_id, status: scenario === "uncertainAppend" ? "accepted_unverified" : "verified" };
    },
    get_note: (args) => {
      const text = args.note_id === note.note_id ? note.title + body.join("") : richPlain;
      return { note_id: args.note_id, format: "text", ...page(text, args) };
    },
    get_note_structure: (args) => {
      let value = richBody;
      if (args.note_id === note.note_id) {
        value = [heading(note.title), ...body.map(paragraph), block("p")];
        if (scenario === "metadata") value = { value: [note.title, ...body].join("\n") };
        if (scenario === "wrongHeading") value[0].meta = false;
        if (scenario === "merged") value.splice(1, 2, paragraph(body[0] + body[1]));
      } else if (firstRichRead && ["recover", "sameTitle", "wrongBook", "suffix"].includes(scenario)) {
        // The previous checker stopped after the write and before recording the ID.
        firstRichRead = false;
        value = [];
      }
      return { note_id: args.note_id, format: "json", ...page(JSON.stringify(value), args) };
    },
    search_notes: ({ start, field }) => {
      if (scenario === "brokenCursor") return { is_end: false, next_start: start, search_note_infos: [] };
      if (scenario === "lag" && start === 0) return { is_end: false, next_start: 20, search_note_infos: [] };
      const missing = scenario === "noIndex" || (scenario === "lag" && ++searchCount[field] < 3);
      return { ...end, match_field: field, search_note_infos: missing ? [] : [note] };
    },
    create_rich_note: ({ blocks, folder_id }) => {
      rich = {
        ...sample,
        folder_id,
        note_id: "synthetic-rich",
        title: blocks[0].text.split("\n")[0].slice(2),
      };
      const labels = blocks
        .slice(1)
        .filter((b) => b.type === "text")
        .map((b) => b.text.trim());
      richPlain = rich.title + "接口路数RS4854uname -a" + labels.join("");
      if (scenario === "wrongPlain") richPlain += "extra";
      richBody = [
        heading(rich.title),
        block("table", tableRow("接口", "路数"), tableRow("RS485", "4")),
        { ...block("code_block", block("code_line", { text: "uname -a" })), lang: "sh" },
        picture(1),
        paragraph(labels[0]),
        picture("2"),
        paragraph(labels[1]),
        picture("3"),
        paragraph(labels[2]),
        paragraph(""),
      ];
      if (scenario === "lag") richBody.splice(3, 0, block("p"));
      if (scenario === "reordered") richBody.reverse();
      if (scenario === "wrongCell") richBody[1].children[1] = tableRow("RS48", "54");
      if (scenario === "wrongCode") richBody[2].children = [paragraph("uname -a")];
      if (scenario === "noImages") richBody = richBody.filter((b) => b.type !== "cursor-side");
      if (scenario === "extraImage") richBody.push(picture(4));
      if (scenario === "duplicateImage") richBody[7] = picture("1");
      if (scenario === "badImage") richBody[5].children[1].url = "";
      if (scenario === "wrongOrder") [richBody[5], richBody[6]] = [richBody[6], richBody[5]];
      if (scenario === "wrongLabel") richBody[4] = paragraph(labels[1]);
      if (automatic) {
        for (const i of [7, 5, 3]) {
          const wrapper = richBody.find(
            (b) => b.type === "cursor-side" && String(b.children[1].id) === String((i - 1) / 2),
          );
          if (!wrapper) continue;
          wrapper.id = "synthetic-cursor-" + i;
          const image = wrapper.children[1];
          Object.assign(image, {
            url: "[已隐藏]",
            caption: [{ text: "" }],
            children: [{ text: "" }],
            mediaType: 9,
            isAttachment: true,
          });
          const at = richBody.indexOf(wrapper);
          richBody.splice(at + 1, 0, paragraph(""));
          if (i === 5) {
            if (scenario === "twoGaps") richBody.splice(at + 1, 0, block("p"));
            if (scenario === "captionText") image.caption[0].text = "unexpected";
            if (scenario === "childText") image.children[0].text = "unexpected";
            if (scenario === "twoLeaves") image.children.push({ text: "" });
            if (scenario === "wrongType") image.mediaType = 15;
            if (scenario === "notBoolean") image.isAttachment = 1;
          }
        }
      }
      return {
        ...rich,
        status: "accepted_unverified",
        completed_batches: scenario === "partial" ? 3 : 7,
        accepted_batches: 7,
        verified_batches: 4,
        total_batches: 7,
        batches: blocks.map(({ type }, i) =>
          type === "image"
            ? {
                type,
                index: i + 1,
                status: "accepted_unverified",
                reason_code: "IMAGE_RENDER_UNVERIFIED",
                readback: scenario === "noEvidence" ? "plaintext" : "cloud_image",
              }
            : {
                type,
                index: i + 1,
                status: scenario === "unverifiedText" ? "accepted_unverified" : "verified",
              },
        ),
      };
    },
    add_note_to_knowledge: ({ title, note_id, knowledge_base_id, folder_id }) => {
      linked = {
        title,
        note_id,
        knowledge_base_id,
        folder_id,
        media_id: "synthetic-link",
        media_type: 11,
        kind: "media",
        parent_folder_id: folder_id ?? knowledge_base_id,
      };
      return { ...linked, status: scenario === "uncertainLink" ? "accepted_unverified" : "verified" };
    },
    get_media_info: () => linked,
  };
  return (extra = {}) =>
    simulate("write", {
      ...(automatic ? autoOptions : {}),
      cliRoot,
      handlers: { ...handlers, ...extra },
    });
}

const writeRun = (scenario, automatic) => writeSession(scenario, automatic)();

test("四次意图三次确认可按精确标题恢复云图，首次只读，后续仅挂库且绝不重建", async (t) => {
  const root = await isolate(t);
  const invoke = writeSession("recover", true, root);
  const first = await invoke();
  assert.equal(first.rows("stopped")[0].reason, "NOTE_STRUCTURE_MISMATCH");
  const records = async () => {
    const files = await readdir(join(root, ".tmp", "live-intents"));
    return [".intent", ".verified"].map((ext) => files.filter((f) => f.endsWith(ext)).length);
  };
  assert.deepEqual(await records(), [4, 3]);
  const recovered = await invoke();
  readOnly(recovered);
  assert.equal(recovered.exit, 2);
  assert.equal(recovered.rows("reconcile_write")[0].recovered, true);
  assert.equal(recovered.rows("image_structure")[0].cloud_images, 3);
  assert.equal(recovered.rows("image_rendering")[0].status, "unverified");
  assert.equal(recovered.rows("link")[0].reason, "NOT_SUBMITTED");
  assert.deepEqual(await records(), [4, 4]);
  const resumed = await invoke();
  assert.equal(resumed.exit, 2);
  assert.deepEqual(
    resumed.calls.filter((c) => tools["ima_" + c.tool].write).map((c) => c.tool),
    ["add_note_to_knowledge"],
  );
  assert.deepEqual(await records(), [5, 5]);
  readOnly(await invoke());
});

test("标题后缀、重名或错误笔记本都不允许认领 rich 意图或读取候选正文", async (t) => {
  for (const scenario of ["sameTitle", "wrongBook", "suffix"]) {
    const root = await isolate(t);
    const invoke = writeSession(scenario, true, root);
    assert.equal((await invoke()).exit, 1);
    const retry = await invoke();
    readOnly(retry);
    assert.equal(retry.exit, 2);
    assert.equal(retry.rows("reconcile_write")[0].status, "unverified");
    assert.ok(!retry.calls.some((c) => c.tool === "get_note" || c.tool === "get_note_structure"));
    assert.equal((await readdir(join(root, ".tmp", "live-intents"))).length, 7);
  }
});

test("图与图注间仅允许一个空段，空图片字段不得藏入非空内容或额外节点", async (t) => {
  for (const scenario of [
    "twoGaps",
    "captionText",
    "childText",
    "twoLeaves",
    "wrongType",
    "notBoolean",
    "wrongLabel",
    "wrongCell",
  ]) {
    const root = await isolate(t);
    const invoke = writeSession(scenario, true, root);
    assert.equal((await invoke()).exit, 1, scenario);
    const retry = await invoke();
    readOnly(retry);
    assert.equal(retry.exit, 1, scenario);
    assert.equal(retry.rows("image_structure").length, 0);
    assert.equal((await readdir(join(root, ".tmp", "live-intents"))).length, 7);
  }
});

test("写入后验证长内容、重复追加、图文顺序及挂库，图片渲染保留人工核对", async () => {
  for (const scenario of ["ok", "duplicate", "reordered", "partial"]) {
    const run = await writeRun(scenario);
    const linked = run.calls.some((c) => c.tool === "add_note_to_knowledge");
    assert.equal(run.exit, scenario === "ok" ? 2 : 1, scenario);
    assert.equal(!!linked, scenario === "ok");
    if (linked) assert.equal(run.summary.unverified, 1);
  }
});

test("自动写入只使用 notes，短标题、异步索引、跨页结果和三张云图均独立核验", async () => {
  const run = await writeRun("lag", true);
  assert.equal(run.exit, 2);
  assert.equal(run.scopeCalls, 1);
  assert.equal(run.child.IMA_ALLOWED_BASE_IDS, auto.base);
  assert.equal(run.child.IMA_PRIVATE_BASE_ONLY, "true");
  assert.equal(run.summary.failed, 0);
  assert.equal(run.summary.unverified, 1);
  const args = (tool) => run.calls.filter((c) => c.tool === tool).map((c) => c.args);
  const [create] = args("create_note");
  const [rich] = args("create_rich_note");
  assert.equal(args("create_note").length, 1);
  assert.equal(args("create_rich_note").length, 1);
  assert.equal(args("append_note").length, 2);
  assert.equal(args("add_note_to_knowledge").length, 1);
  assert.equal(create.folder_id, auto.book);
  assert.equal(rich.folder_id, auto.book);
  assert.equal(rich.verify_images, true);
  assert.deepEqual(
    rich.blocks.filter((b) => b.type === "image").map((b) => b.source),
    ["png", "jpg", "webp"].map((ext) => marker + "." + ext),
  );
  const titles = [create.content, rich.blocks[0].text].map((s) => s.split("\n")[0].slice(2));
  assert.notEqual(...titles);
  assert.ok(titles.every((t) => t.startsWith(marker) && t.length <= 20));
  const [link] = args("add_note_to_knowledge");
  assert.equal(link.title, titles[1]);
  assert.equal(link.folder_id, auto.folders.notes);
  assert.equal(link.knowledge_base_id, auto.base);
  assert.equal(run.rows("link")[0].attempts, 2);
  assert.deepEqual(
    run.rows("notebook_lookup").map((row) => row.attempts),
    [2, 1],
  );
  for (const tool of ["get_note", "get_note_structure"]) {
    const pages = args(tool).filter((a) => a.note_id === "synthetic-new");
    assert.ok(pages.length > 1);
    assert.equal(pages[0].offset, 0);
    assert.ok(pages.slice(1).every((a) => a.offset > 0 && a.revision === pages[1].revision && a.revision));
  }
  assert.deepEqual(
    run.rows("search_after_write").map((r) => [r.field, r.status, r.dated, r.attempts]),
    [
      ["title", "passed", true, 3],
      ["content", "passed", true, 3],
    ],
  );
  const searches = args("search_notes");
  assert.ok(
    searches.every(
      (a) =>
        a.folder_id === auto.book &&
        a.from_ms <= sample.create_time &&
        a.before_ms > sample.create_time &&
        a.end === a.start + 20,
    ),
  );
  assert.deepEqual(
    searches.map((a) => a.start),
    Array(6).fill([0, 20]).flat(),
  );
  assert.deepEqual(run.rows("image_structure"), [
    { event: "image_structure", status: "passed", cloud_images: 3, distinct_ids: true, ordered_labels: true },
  ]);
  assert.equal(run.rows("image_rendering")[0].status, "unverified");
  assert.ok(run.waits.every((ms) => ms > 0));
});

test("索引未就绪时有界轮询只读查询，异常游标立即停止，均不重放写入", async () => {
  const run = await writeRun("noIndex");
  assert.equal(run.exit, 2);
  assert.equal(run.summary.unverified, 3);
  assert.deepEqual(
    run.rows("search_after_write").map((r) => [r.status, r.found, r.attempts]),
    [
      ["unverified", false, 6],
      ["unverified", false, 6],
    ],
  );
  assert.equal(run.waits.length, 10);
  assert.equal(run.calls.filter((c) => c.tool === "create_note").length, 1);
  const bad = await writeRun("brokenCursor");
  assert.equal(bad.exit, 1);
  assert.equal(bad.rows("stopped")[0].reason, "INVALID_CURSOR");
  assert.equal(bad.waits.length, 0);
  assert.equal(bad.calls.filter((c) => c.tool === "search_notes").length, 1);
});

test("拼接文本相同仍拒绝元数据伪装、标题类型、段落、单元格和代码行错误", async () => {
  for (const scenario of ["metadata", "wrongHeading", "merged", "wrongCell", "wrongCode", "wrongPlain"]) {
    const run = await writeRun(scenario);
    assert.equal(run.exit, 1, scenario);
    assert.ok(!run.calls.some((c) => c.tool === "add_note_to_knowledge"));
    assert.equal(run.rows("rich_readback").length, 0);
  }
});

test("仅受理、只有图注、缺图、多图、重复图片、伪造结构及图文错位均禁止挂库", async () => {
  for (const scenario of [
    "noEvidence",
    "unverifiedText",
    "noImages",
    "extraImage",
    "duplicateImage",
    "badImage",
    "wrongOrder",
    "wrongLabel",
  ]) {
    const run = await writeRun(scenario);
    assert.equal(run.exit, 1, scenario);
    assert.equal(run.rows("image_structure").length, 0);
    assert.ok(!run.calls.some((c) => c.tool === "add_note_to_knowledge"));
  }
});

test("追加和挂库仅受理时不记通过，不重试或继续依赖操作", async () => {
  const append = await writeRun("uncertainAppend");
  assert.equal(append.exit, 2);
  assert.equal(append.rows("append").length, 0);
  assert.equal(append.calls.filter((c) => c.tool === "append_note").length, 1);
  assert.ok(!append.calls.some((c) => c.tool === "create_rich_note"));
  const link = await writeRun("uncertainLink");
  assert.equal(link.exit, 2);
  assert.equal(link.rows("link").length, 0);
  assert.equal(link.calls.filter((c) => c.tool === "add_note_to_knowledge").length, 1);
});

test("会话清理失败单独记录，不覆盖已完成的验证项", async () => {
  const run = await simulate("read", { closeFails: true });
  assert.equal(run.exit, 1);
  assert.equal(run.rows("read")[0].status, "passed");
  assert.equal(run.rows("cleanup")[0].status, "failed");
});
