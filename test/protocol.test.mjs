import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { notePages, protocolChecks } from "../scripts/smoke.mjs";

const bin = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
for (const [name, check] of protocolChecks(bin)) {
  test(name, check);
}

test("SDK 在握手前关闭时保留模块加载错误类别，隐藏入口路径", async () => {
  const marker = randomUUID();
  const missing = fileURLToPath(new URL(`./${marker}.mjs`, import.meta.url));
  await assert.rejects(notePages(missing, "2025-11-25"), (error) => {
    assert.equal(error.code, "CONNECTION_CLOSED");
    assert.equal(error.details.phase, "connect");
    assert.equal(error.details.completed, 0);
    assert.equal(error.details.exitCode, 1);
    assert.equal(error.details.stderr, "module-missing");
    assert(!error.message.includes(marker));
    assert(!error.message.includes("synthetic-"));
    return true;
  });
});

test("SDK 客户端接收上限主动断开可与服务端崩溃区分", async () => {
  // 仅此反例收紧客户端缓冲区，握手和普通分页通过后才触发超限。
  await assert.rejects(notePages(bin, "2025-11-25", { maxBufferSize: 65536 }), (error) => {
    assert.equal(error.code, "CONNECTION_CLOSED");
    assert.equal(error.details.phase, "tools/call");
    assert.ok(error.details.completed > 0);
    assert.deepEqual(error.details.pending, [{ name: "ima_get_note", offset: 0 }]);
    assert.equal(error.details.exitCode, 0);
    assert.equal(error.details.signal, null);
    assert.ok(error.details.sdk.includes("buffer-limit"));
    return true;
  });
});
