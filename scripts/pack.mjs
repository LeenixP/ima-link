import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  checkReport,
  checksum,
  filename,
  project,
  tar,
  verifyArtifact,
  withSandbox,
} from "./verify-artifact.mjs";

// Windows chmod 无法设置 Unix 执行位，部分 npm 版本也会漏掉子目录中的 bin。
// 只在生成制品时更新入口文件头及其校验和，复验下载包时不做修复。
function executableTarball(bytes) {
  const data = gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 });
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = new tar.Header(data, offset);
    assert(header.cksumValid && Number.isSafeInteger(header.size) && header.size >= 0);
    if (header.path === "package/dist/cli.js") {
      assert.equal(header.type, "File");
      header.mode = 0o755;
      header.encode(data, offset);
      return gzipSync(data, { level: 9 });
    }
    offset += 512 + Math.ceil(header.size / 512) * 512;
  }
  throw new Error("未找到 package/dist/cli.js 的 tar 文件头");
}

withSandbox((sandbox) => {
  // 从隔离目录打包，避免 npm 读取项目 .npmrc 或运行 prepare。
  const reports = JSON.parse(sandbox.npm("pack", "--json", project));
  assert.equal(reports.length, 1);
  const [report] = reports;
  const path = join(sandbox.dir, filename);
  let bytes = readFileSync(path);
  const mode = checkReport(report, bytes);
  if (process.platform === "win32" && mode === 0o644) {
    bytes = executableTarball(bytes);
    writeFileSync(path, bytes);
  }
  const sums = checksum(bytes);
  writeFileSync(join(sandbox.dir, "SHA256SUMS"), sums);
  verifyArtifact(sandbox, sandbox.dir);

  // 全部通过后才把同一份制品放入 artifacts。
  const output = join(project, "artifacts");
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, filename), bytes);
  writeFileSync(join(output, "SHA256SUMS"), sums);
  console.log(sums.trimEnd());
});
