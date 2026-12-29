import assert from "node:assert/strict";
import { config } from "../dist/config.js";
import { service } from "../dist/server.js";

const fake = (value) => "synthetic-" + value;
export const auth = { IMA_OPENAPI_CLIENTID: fake("client"), IMA_OPENAPI_APIKEY: fake("key") };
export const write = { ...auth, IMA_READ_ONLY: "false", IMA_ALLOWED_BASE_IDS: "other, kb" };
export const ok = (data) => Response.json({ code: 0, data });
export const end = { is_end: true };
export const note = "90071992547409939999";

// HTTP headers and the first byte arrived before the connection broke.
export function interrupted() {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        setTimeout(() => controller.error(new TypeError("terminated")), 1);
      },
    }),
  );
}

export function setup(reply, env = auth, options = {}) {
  const calls = [];
  const execute = service(config(env), {
    backoffMs: 1,
    ...options,
    fetch: async (url, init) => {
      const endpoint = url.split("/").at(-1);
      const request = {
        url,
        endpoint,
        body: JSON.parse(init.body),
        headers: init.headers,
        method: init.method,
        redirect: init.redirect,
        credentials: init.credentials,
      };
      calls.push(request);
      return reply(request, init.signal, calls.length);
    },
  });
  async function call(name, args = {}, signal = new AbortController().signal) {
    return execute("ima_" + name, args, signal);
  }
  async function run(...args) {
    const response = await call(...args);
    assert.equal(response.isError, false, JSON.stringify(response.structuredContent.error));
    return response.structuredContent;
  }
  async function error(code, ...args) {
    const response = await call(...args);
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent.error.code, code);
    return response.structuredContent.error;
  }
  return { calls, call, run, error };
}
export function contract(request, path, body) {
  const [category, endpoint] = path.split("/");
  assert.deepEqual(request, {
    url: "https://ima.qq.com/openapi/" + category + "/v1/" + endpoint,
    endpoint,
    method: "POST",
    redirect: "manual",
    credentials: "omit",
    body,
    headers: {
      "content-type": "application/json",
      "ima-openapi-clientid": auth.IMA_OPENAPI_CLIENTID,
      "ima-openapi-apikey": auth.IMA_OPENAPI_APIKEY,
      "ima-openapi-ctx": "skill_version=1.1.11",
    },
  });
}
