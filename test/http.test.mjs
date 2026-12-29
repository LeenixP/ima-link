import assert from "node:assert/strict";
import test from "node:test";
import { auth, end, interrupted, note, ok, setup } from "./fixture.mjs";

test("缺失、空白、占位符及旧变量均不发请求，不读本地配置", async () => {
  for (const val of [
    undefined,
    "",
    "   ",
    "$" + "{IMA_OPENAPI_APIKEY}",
    "$env:IMA_OPENAPI_APIKEY",
    "%IMA_OPENAPI_APIKEY%",
    "<APIKEY>",
    "your_api_key",
  ]) {
    const { error, calls } = setup(() => ok({}), {
      ...auth,
      IMA_OPENAPI_APIKEY: val,
      IMA_API_KEY: "ignored",
    });
    await error("NOT_CONFIGURED", "list_notes");
    assert.equal(calls.length, 0);
  }
});
for (const [status, code, expected, count] of [
  [401, 110021, "AUTH_FAILED", 1],
  [401, 0, "AUTH_FAILED", 1],
  [403, 0, "PERMISSION_DENIED", 1],
  [403, 200001, "RATE_LIMITED", 2],
  [403, 110021, "RATE_LIMITED", 2],
  [429, 0, "RATE_LIMITED", 2],
  [200, 110021, "RATE_LIMITED", 2],
  [200, 200001, "RATE_LIMITED", 2],
  [200, 20002, "RATE_LIMITED", 2],
  [200, 110030, "PERMISSION_DENIED", 1],
  [200, 110001, "BUSINESS_ERROR", 1],
  [200, 20004, "AUTH_FAILED", 1],
  [200, 210003, "UPSTREAM_UNAVAILABLE", 2],
  [500, 0, "UPSTREAM_UNAVAILABLE", 2],
  [503, 0, "UPSTREAM_UNAVAILABLE", 2],
  [400, 0, "HTTP_ERROR", 1],
  [307, 0, "REDIRECT", 1],
]) {
  test("HTTP " + status + " / " + code + " → " + expected + "，请求 " + count + " 次", async () => {
    const { error, calls } = setup(() =>
      Response.json(
        { code, msg: "private", data: { ...auth } },
        {
          status,
          headers: { location: "https://invalid.example/private" },
        },
      ),
    );
    const result = await error(expected, "list_notes");
    assert.equal(calls.length, count);
    assert(!JSON.stringify(result).includes("private"));
  });
}
for (const field of ["code", "retcode"]) {
  for (const [status, code, expected] of [
    [200, 200002, "AUTH_FAILED"],
    [403, 200002, "AUTH_FAILED"],
    [200, 220030, "PERMISSION_DENIED"],
    [200, 110030, "PERMISSION_DENIED"],
    [200, 20004, "AUTH_FAILED"],
    [401, 110021, "AUTH_FAILED"],
    [403, 110021, "RATE_LIMITED"],
    [429, 0, "RATE_LIMITED"],
  ]) {
    test(`资料访问 HTTP ${status} / ${field}=${code} 分类为 ${expected}`, async () => {
      const { calls, call } = setup(() =>
        Response.json(
          {
            [field]: code,
            msg: "private-body",
            errmsg: "private-body",
            data: { title: "private-body" },
          },
          { status },
        ),
      );
      const result = await call("get_media_info", { media_id: "m" });
      assert.equal(result.isError, true);
      assert.doesNotMatch(JSON.stringify(result), /private-body/);
      assert.equal(result.structuredContent.error.code, expected);
      assert.equal(calls.length, expected === "RATE_LIMITED" ? 2 : 1);
    });
  }
}

test("HTTP 200 正文中断只重试一次，丢弃残片后完整恢复", async () => {
  const { calls, run } = setup((_, __, attempt) =>
    attempt === 1 ? interrupted() : ok({ content: "恢复😀" }),
  );
  assert.equal((await run("get_note", { note_id: note })).content, "恢复😀");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].endpoint, "get_doc_content");
  assert.deepEqual(calls[0], calls[1]);
});
test("连续两次断流耗尽读取重试预算，不返回底层异常", async () => {
  const { calls, call } = setup(interrupted);
  const result = await call("get_note", { note_id: note });
  assert.equal(calls.length, 2);
  assert.equal(result.structuredContent.error.code, "NETWORK");
  assert.doesNotMatch(JSON.stringify(result), /terminated/);
});
test("已读完的坏 JSON、非法 UTF-8、截断字符和超限响应均不重试", async () => {
  for (const [body, code] of [
    ["{", "INVALID_RESPONSE"],
    [new Uint8Array([0xff]), "INVALID_RESPONSE"],
    [new Uint8Array([0xe4, 0xb8]), "INVALID_RESPONSE"],
    ["x".repeat(129), "RESPONSE_TOO_LARGE"],
  ]) {
    const { calls, error } = setup(() => new Response(body), auth, { maxBytes: 128 });
    await error(code, "get_note", { note_id: note });
    assert.equal(calls.length, 1);
  }
});
test("读到首块后主动取消，中止优先于断流且不重试", async () => {
  const controller = new AbortController();
  const { calls, error } = setup(
    (_, signal) =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(new TextEncoder().encode("{"));
            signal.addEventListener("abort", () => stream.error(new TypeError("terminated")), { once: true });
            setTimeout(() => controller.abort(), 1);
          },
        }),
      ),
  );
  await error("CANCELLED", "get_note", { note_id: note }, controller.signal);
  assert.equal(calls.length, 1);
});
test("retcode、异常 JSON、缺字段、超长 body 和失败后恢复", async () => {
  for (const data of ["{", "null", "[]", '{"data":{}}', '{"code":0}', '{"code":0,"data":{"is_end":true}}'])
    await setup(() => new Response(data)).error("INVALID_RESPONSE", "list_notes");
  await setup(() => Response.json({ code: 0, retcode: 110030 })).error("PERMISSION_DENIED", "list_notes");
  await setup(() => new Response("x".repeat(1025)), auth, { maxBytes: 1024 }).error(
    "RESPONSE_TOO_LARGE",
    "list_notes",
  );
  const { run, calls } = setup((_, __, i) =>
    i === 1
      ? new Response("oops", { status: 502 })
      : Response.json({ retcode: 0, data: { ...end, note_book_list: [] } }),
  );
  assert.deepEqual(await run("list_notes"), { ...end, note_book_list: [] });
  assert.equal(calls.length, 2);
});
test("凭证、临时授权、签名 URL、原始异常和请求头被排除，未授权主机覆盖无效", async () => {
  const leak = "do-not-echo";
  const sensitive = [
    ...Object.values(auth),
    ...[
      "Authorization: Bearer ",
      "tmpSecretId=",
      "TmpSecretKey: ",
      "token=",
      "https://example.invalid/x?x-cos-security-token=",
      "https://example.invalid/?q-signature=",
    ].map((k) => k + leak),
  ].join("，");
  const { call, calls } = setup(
    ({ endpoint }) => {
      if (endpoint === "list_notes")
        return ok({
          ...end,
          note_book_list: [
            { title: sensitive, note_id: note, summary: sensitive, headers: auth, username: leak },
          ],
        });
      if (endpoint === "get_doc_content") return ok({ content: sensitive });
      throw Error(sensitive);
    },
    { ...auth, IMA_BASE_URL: "https://invalid.example" },
  );
  for (const [name, args] of [
    ["list_notes", {}],
    ["get_note", { note_id: note }],
    ["list_notebooks", {}],
  ]) {
    const r = await call(name, args);
    for (const text of [leak, ...Object.values(auth), "example.invalid", "headers"])
      assert(!JSON.stringify(r).includes(text));
  }
  assert(calls.every((r) => r.url.startsWith("https://ima.qq.com/openapi/note/v1/")));
});
test("授权值、中文路径签名链接与相邻 Markdown 分隔符", async () => {
  const env = { ...auth, IMA_OPENAPI_APIKEY: "synthetic!compound" };
  const raw = [
    "Authorization: Basic ZmFrZQ==",
    "api_key=" + env.IMA_OPENAPI_APIKEY,
    "|[资料](https://example.invalid/中文(v2).pdf?q-signature=hidden&extra=x)|保留|",
    "**https://example.invalid/a?sign=hidden**，后文",
    "`https://example.invalid/?X-Amz-Signature=hidden`相邻正文",
    "https://example.invalid/?q-ak=hidden中文！",
    "https://example.invalid/public?format=text",
  ].join("\n");
  const { run } = setup(() => ok({ content: raw }), env);
  assert.equal(
    (await run("get_note", { note_id: note })).content,
    [
      "Authorization: Basic [已隐藏]",
      "api_key=[已隐藏]",
      "|[资料]([已隐藏])|保留|",
      "**[已隐藏]**，后文",
      "`[已隐藏]`相邻正文",
      "[已隐藏]中文！",
      "https://example.invalid/public?format=text",
    ].join("\n"),
  );
});
test("取消、超时、并发上限和槽位释放", async () => {
  const hang = (_, signal) =>
    new Promise((_, reject) => {
      const keeper = setTimeout(() => reject(Error("timeout")), 1000);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(keeper);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  const timeout = setup(hang, auth, { timeoutMs: 30 });
  await timeout.error("TIMEOUT", "list_notes");
  assert.equal(timeout.calls.length, 2);
  const { run, error, calls } = setup((r, s, i) => (i > 4 ? ok({ ...end, note_book_list: [] }) : hang(r, s)));
  const controller = new AbortController();
  const pending = Array.from({ length: 4 }, () => error("CANCELLED", "list_notes", {}, controller.signal));
  await error("BUSY", "list_notes");
  controller.abort();
  await Promise.all(pending);
  assert.equal(calls.length, 4);
  await run("list_notes");
  assert.equal(calls.length, 5);
});
