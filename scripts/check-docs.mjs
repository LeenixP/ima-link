import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parse } from "smol-toml";
import { tools, version } from "../dist/server.js";

const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const pkg = JSON.parse(read("package.json"));
const files = [
  "README.md",
  "README.en.md",
  "CHANGELOG.md",
  "SECURITY.md",
  ...readdirSync("docs")
    .filter((path) => path.endsWith(".md"))
    .map((path) => "docs/" + path),
];
const docs = Object.fromEntries(files.map((file) => [file, read(file)]));
const credentialNames = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY"];
const entry = "/absolute/path/to/ima-link/dist/cli.js";
const claude = JSON.parse(read("examples/claude.mcp.json"));
const codex = parse(read("examples/codex.config.toml"));
assert.deepEqual(claude, {
  mcpServers: {
    "ima-link": {
      type: "stdio",
      command: "node",
      args: [entry],
      env: {
        IMA_OPENAPI_CLIENTID: "$" + "{IMA_OPENAPI_CLIENTID}",
        IMA_OPENAPI_APIKEY: "$" + "{IMA_OPENAPI_APIKEY}",
        IMA_READ_ONLY: "true",
      },
    },
  },
});
assert.deepEqual(structuredClone(codex), {
  mcp_servers: { ima_link: { command: "node", args: [entry], env_vars: credentialNames } },
});
const pin = pkg.name + "@" + version;
const names = Object.keys(tools).sort();
assert.equal(names.length, 14);
for (const [file, doc] of Object.entries(docs)) {
  for (const [, name] of doc.matchAll(/\b(ima_[a-z]\w*)\b/g)) {
    assert(
      name === "ima_link" || name === "ima_api" || Object.hasOwn(tools, name),
      file + " 工具名未知 " + name,
    );
  }
  for (const [, path] of doc.matchAll(/\]\(([^)]+)\)/g)) {
    if (!path.startsWith("https://"))
      assert(existsSync(resolve(dirname(file), path)), file + " 无效链接 " + path);
  }
  for (const [, script] of doc.matchAll(/\bnpm run ([\w:-]+)/g))
    assert(Object.hasOwn(pkg.scripts, script), script);
  for (const [, path] of doc.matchAll(/\bnode ((?:dist|scripts)\/[\w./-]+\.(?:mjs|js))\b/g))
    assert(existsSync(path), path);
  for (const [, spec] of doc.matchAll(/\bnpx -y ([^\s`]+)/g)) assert.equal(spec, pin);
}
for (const file of ["README.md", "docs/api-compatibility.md"]) {
  const matches = [...docs[file].matchAll(/^\| `(ima_\w+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(matches.sort(), names, file + " 工具表与实际注册不一致");
}
for (const file of ["README.md", "docs/clients.md"]) {
  const doc = docs[file];
  assert.deepEqual(JSON.parse(doc.match(/```json\n([\s\S]*?)\n```/)[1]), claude);
  assert.deepEqual(parse(doc.match(/```toml\n([\s\S]*?)\n```/)[1]), codex);
  for (const command of [
    "claude mcp add --transport stdio --scope user ima-link -- ",
    "codex mcp add ima_link -- ",
  ])
    assert(doc.includes(command + "npx -y " + pin), file);
  assert(doc.includes("发布后") || doc.includes("发布且来源可信后"));
}
const clients = docs["docs/clients.md"];
const writable = [...clients.matchAll(/```toml\n([\s\S]*?)\n```/g)][1][1];
assert.deepEqual(parse(writable).env_vars, [...credentialNames, "IMA_READ_ONLY", "IMA_ALLOWED_BASE_IDS"]);
for (const tool of ["claude mcp add --transport stdio --scope user ima-link", "codex mcp add ima_link"]) {
  for (const arg of ['"$PWD/dist/cli.js"', '"$entry"']) assert(clients.includes(tool + " -- node " + arg));
}
for (const opt of ["doctor", "--version", "--help"]) {
  const cli = spawnSync(process.execPath, [pkg.bin[pkg.name], opt], {
    encoding: "utf8",
    windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot },
  });
  assert.equal(cli.status, 0);
  assert.equal(cli.stderr, "");
  if (opt === "--version") assert.equal(cli.stdout.trim(), version);
  if (opt === "doctor") assert.equal(JSON.parse(cli.stdout).configured, false);
  if (opt === "--help") assert(cli.stdout.includes("doctor"));
}
assert(docs["CHANGELOG.md"].includes(version));
assert(docs["docs/releasing.md"].includes("npm run verify"));
console.log("文档检查通过", files.length, "份文档，", names.length, "个工具，两套客户端配置与 CLI");
