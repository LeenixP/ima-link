// 只读既有构建，复用真实 SDK 子进程和合成 fetch。最多两个子进程，每连接最多两个在途请求。
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { notePages } from "./smoke.mjs";

const rounds = Number(process.argv[2] ?? 2);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 10, "轮数应为 1 至 10");
const bin = process.argv[3]
  ? resolve(process.argv[3])
  : fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const versions = ["2025-11-25", "2026-07-28"];

// 即使重写内容相同，构建时临时截短的文件也会改变时间戳。只报告变化与否。
function buildStamp() {
  const dir = dirname(bin);
  return readdirSync(dir)
    .filter((file) => file.endsWith(".js"))
    .sort()
    .map((file) => {
      const info = statSync(join(dir, file), { bigint: true, throwIfNoEntry: false });
      return `${file}:${info?.size}:${info?.mtimeNs}`;
    })
    .join("|");
}

async function paired(parallel) {
  const results = await Promise.allSettled(versions.map((version) => notePages(bin, version, { parallel })));
  const failures = results.filter((r) => r.status === "rejected");
  if (failures.length)
    throw new AggregateError(
      failures.map((r) => r.reason),
      "并发会话失败",
    );
}

const modes = [
  [
    "串行对照",
    async () => {
      for (const version of versions) await notePages(bin, version);
    },
  ],
  ["双进程，各自串行", () => paired(false)],
  ["双进程，各自并发分页", () => paired(true)],
];
const stamp = buildStamp();
console.log(process.version, process.platform, "两代 SDK 合成长文测试，轮数", rounds);
for (let i = 1; i <= rounds; i++) {
  for (const [name, run] of modes) {
    const start = performance.now();
    try {
      await run();
    } catch (error) {
      console.error("失败", i, name, "构建发生变化", buildStamp() !== stamp);
      throw error;
    }
    assert.equal(buildStamp() === stamp, true, "测试期间构建发生变化，不能作为固定版本的隔离结果");
    console.log("通过", i, name, Math.round(performance.now() - start), "ms");
  }
}
