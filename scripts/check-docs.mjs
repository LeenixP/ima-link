import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parse } from "smol-toml";
import { tools, version } from "../dist/server.js";
import { formats } from "../dist/formats.js";
import { endpoints } from "../dist/http.js";
import * as z from "zod";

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
const latest = pkg.name + "@latest";
const repo = pkg.repository.url.replace(/\.git$/, "");
assert.equal(pkg.homepage, repo + "#readme");
assert.equal(pkg.bugs.url, repo + "/issues");
const githubFiles = repo + "/blob/main/";
const readmes = ["README.md", "README.en.md"];
const names = Object.keys(tools).sort();
assert.equal(names.length, 43);
assert.equal(names.filter((name) => tools[name].write).length, 19);
const inventory = read("docs/research/ima-openapi-inventory.md");
const matrix = read("docs/research/capability-matrix.md");
for (const name of names) {
  const line = docs["docs/tools.md"].split("\n").find((s) => s.startsWith("| `" + name + "` |"));
  assert.ok(line && matrix.includes(name), name + " 缺少工具或矩阵条目");
  const cols = line.split("|").map((s) => s.trim());
  const schema = z.toJSONSchema(tools[name].schema, { io: "input" });
  const required = schema.required ?? [];
  assert.equal(cols[3], required.join("、") || "无", name + " 必填参数");
  assert.equal(
    cols[4],
    Object.keys(schema.properties)
      .filter((k) => !required.includes(k))
      .join("、") || "无",
    name + " 可选参数",
  );
}
for (const name of Object.keys(endpoints)) assert(inventory.includes(name), name + " 接口清单缺失");
for (const row of formats)
  assert(matrix.includes("`." + row.extension + "`"), row.extension + " 格式矩阵缺失");
for (const [file, doc] of Object.entries(docs)) {
  assert.equal([...doc.matchAll(/^# /gm)].length, 1, file);
  assert.equal([...doc.matchAll(/^```/gm)].length % 2, 0, file);
  for (const [, name] of doc.matchAll(/\b(ima_[a-z]\w*)\b/g)) {
    assert(
      name === "ima_link" || name === "ima_api" || Object.hasOwn(tools, name),
      file + " 工具名未知 " + name,
    );
  }
  for (const [, href] of doc.matchAll(/\]\(([^)]+)\)/g)) {
    // npm renders README files outside the repository. Check the absolute
    // links against the current checkout before the branch reaches main.
    if (readmes.includes(file)) assert(href.startsWith("https://"), file + " 需要绝对链接 " + href);
    if (href.startsWith("https://") && !href.startsWith(githubFiles)) continue;
    const [path, anchor] = href.split("#");
    const target = path.startsWith(githubFiles)
      ? resolve(path.slice(githubFiles.length))
      : path
        ? resolve(dirname(file), path)
        : resolve(file);
    assert(existsSync(target), file + " 无效链接 " + href);
    if (anchor) {
      const headings = [...read(target).matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
        title
          .toLowerCase()
          .replace(/[^\p{L}\p{N} _-]/gu, "")
          .replaceAll(" ", "-"),
      );
      assert(headings.includes(anchor), file + " 无效章节 " + href);
    }
  }
  for (const [, script] of doc.matchAll(/\bnpm run (?:--silent )?([\w:-]+)/g))
    assert(Object.hasOwn(pkg.scripts, script), script);
  for (const [, path] of doc.matchAll(/\bnode ((?:dist|scripts)\/[\w./-]+\.(?:mjs|js))\b/g))
    assert(existsSync(path), path);
  for (const [, spec] of doc.matchAll(/\bnpx (?:--prefer-online )?-y ([^\s`]+)/g)) assert.equal(spec, latest);
}
for (const file of ["README.md", "docs/tools.md", "docs/api-compatibility.md"]) {
  const matches = [...docs[file].matchAll(/^\| `(ima_\w+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(matches.sort(), names, file + " 工具表与实际注册不一致");
}
const clients = docs["docs/clients.md"];
function snippets(doc, language) {
  return [...doc.matchAll(/^```(json|toml)\n([\s\S]*?)\n```$/gm)]
    .filter(([, lang]) => lang === language)
    .map(([, , body]) => (language === "json" ? JSON.parse(body) : parse(body)));
}
const launcher = { command: "npx", args: ["-y", latest] };
const npmClaude = structuredClone(claude);
const npmCodex = structuredClone(codex);
Object.assign(npmClaude.mcpServers["ima-link"], launcher);
Object.assign(npmCodex.mcp_servers.ima_link, launcher);
assert.deepEqual(snippets(clients, "json")[1], claude);
assert.deepEqual(snippets(clients, "toml")[1], codex);
for (const file of [...readmes, "docs/clients.md"]) {
  const doc = docs[file];
  assert.deepEqual(snippets(doc, "json")[0], npmClaude);
  assert.deepEqual(structuredClone(snippets(doc, "toml")[0]), npmCodex);
  if (readmes.includes(file)) {
    assert(doc.includes("npm install " + latest));
    assert(doc.includes("npx -y " + latest + " doctor"));
  }
  for (const command of [
    "claude mcp add --transport stdio --scope user ima-link -- ",
    "codex mcp add ima_link -- ",
  ])
    assert(doc.includes(command + "npx -y " + latest), file);
  if(readmes.includes(file)) {
    assert(doc.includes(version),file+" 缺少当前版本");
    assert(doc.includes("npx -y "+latest+" doctor --online"),file+" 缺少在线诊断命令");
    assert(!/0\.2\.0-dev\.0|unpublished|未发布的/.test(doc),file+" 含旧开发版提示");
  } else assert(doc.includes("稳定版"),file);
}
const policy = snippets(clients, "json")[2];
assert.equal(policy.IMA_READ_ONLY, "$" + "{IMA_READ_ONLY:-true}");
assert.equal(policy.IMA_ALLOWED_BASE_IDS, "$" + "{IMA_ALLOWED_BASE_IDS:-}");
assert.deepEqual(snippets(clients, "toml")[2].env_vars, [
  ...credentialNames,
  "IMA_READ_ONLY",
  "IMA_ALLOWED_BASE_IDS",
]);
for (const example of ["docs/tools.md", "docs/media.md"].flatMap((path) => snippets(docs[path], "json"))) {
  if (example.name) tools[example.name].schema.parse(example.arguments);
}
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
