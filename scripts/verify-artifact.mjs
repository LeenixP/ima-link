import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const project = dirname(import.meta.dirname);
const windows = process.platform === "win32";
const registry = "https://registry.npmjs.org/";
const binDir = dirname(process.execPath);
const npmCli = windows
  ? join(binDir, "node_modules/npm/bin/npm-cli.js")
  : realpathSync(join(binDir, "npm"));
// 使用当前 Node 配套的 npm 和它自带的 tar，不依赖全局命令或项目开发依赖。
export const tar = createRequire(npmCli)("tar");
const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
const { name, version } = manifest;
assert.equal(name, "ima-link");
assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
export const filename = `${name}-${version}.tgz`;

export function checksum(bytes) {
  return `${createHash("sha256").update(bytes).digest("hex")}  ${filename}\n`;
}

function environment(dir) {
  const home = join(dir, "home");
  const temp = join(dir, "tmp");
  mkdirSync(home);
  mkdirSync(temp);
  const system = windows ? join(process.env.SystemRoot, "System32") : "/usr/bin";
  const drive = parse(home).root.slice(0, -1);
  return {
    ...(windows && {
      SystemRoot: process.env.SystemRoot,
      ComSpec: join(system, "cmd.exe"),
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      USERPROFILE: home,
      HOMEDRIVE: drive,
      HOMEPATH: home.slice(drive.length),
      APPDATA: join(home, "Roaming"),
      LOCALAPPDATA: join(home, "Local"),
    }),
    PATH: [binDir, system, windows ? process.env.SystemRoot : "/bin"].join(delimiter),
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
    npm_config_userconfig: join(home, "user.npmrc"),
    npm_config_globalconfig: join(home, "global.npmrc"),
    npm_config_cache: join(dir, "cache"),
    npm_config_prefix: join(home, "prefix"),
    npm_config_registry: registry,
    npm_config_ignore_scripts: "true",
    npm_config_update_notifier: "false",
    npm_config_audit: "false",
    npm_config_fund: "false",
  };
}

export function withSandbox(action) {
  // 即使调用方将临时目录设在仓库内，也不能让缺失的依赖从仓库 node_modules 解析。
  const temp = realpathSync(tmpdir());
  const rel = relative(project, temp);
  const outside = isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
  const parent = outside ? temp : dirname(project);
  const base = join(parent, ".tmp", "pack");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "ima-link-"));
  try {
    const env = environment(dir);
    const install = join(dir, "install");
    mkdirSync(install);
    function run(command, args, cwd = dir) {
      const result = spawnSync(command, args, {
        cwd, env, encoding: "utf8", windowsHide: true, timeout: 180_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        const code = result.stderr.match(/npm (?:ERR!|error) code ([A-Z0-9_]+)/)?.[1];
        throw new Error(`${command} ${args.join(" ")} 执行失败 (${code ?? result.signal ?? result.status})`);
      }
      return result.stdout;
    }
    function npm(command, ...args) {
      const cwd = ["install", "exec"].includes(command) ? install : dir;
      const flags = ["--ignore-scripts", `--prefix=${cwd}`, `--registry=${registry}`];
      if (command !== "install") flags.push("--offline");
      return run(process.execPath, [npmCli, command, ...flags, ...args], cwd);
    }
    return action({ dir, install, run, npm, shell: env.ComSpec });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function expectedFiles() {
  const files = ["package.json", "README.md"];
  for (const doc of ["README.en.md", "LICENSE", "LICENSE.md", "LICENSE.txt"]) {
    if (existsSync(join(project, doc))) files.push(doc);
  }
  // 按 tsconfig 的 rootDir 和 outDir 推导清单，复验时不依赖本地 dist。
  for (const source of readdirSync(join(project, "src"), { recursive: true })) {
    if (source.endsWith(".ts") && !source.endsWith(".d.ts")) {
      files.push(`dist/${source.split(sep).join("/").slice(0, -3)}.js`);
    }
  }
  assert(files.includes("dist/cli.js"));
  return files.sort();
}

function checkManifest(pkg) {
  assert(isDeepStrictEqual(pkg, manifest), "包内 package.json 与当前仓库不一致");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, ">=22.14.0");
  assert.deepEqual(pkg.bin, { "ima-link": "dist/cli.js" });
  assert.equal(pkg.repository.url, "https://github.com/LeenixP/ima-link.git");
  assert.deepEqual(pkg.publishConfig, { access: "public", registry });
  const lock = JSON.parse(readFileSync(join(project, "package-lock.json"), "utf8")).packages[""];
  assert.equal(pkg.name, lock.name);
  assert.equal(pkg.license, lock.license);
  assert.equal(pkg.version, lock.version);
  assert.deepEqual(pkg.dependencies, lock.dependencies);
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@modelcontextprotocol/server", "zod"]);
  for (const spec of Object.values(pkg.dependencies)) assert.match(spec, /^[~^]?\d+\.\d+\.\d+$/);
}

function checkArchive(file) {
  // 只读归档，不解压路径。先检查重复条目、链接和清单，再让 npm 处理包。
  const remaining = new Set(expectedFiles().map((path) => `package/${path}`));
  const contents = new Map();
  let total = 0;
  tar.list({
    file, sync: true, strict: true,
    onentry(entry) {
      assert(entry.type === "File" && remaining.delete(entry.path), "包内有重复、非普通或非预期文件");
      total += entry.size;
      assert(total <= 32 * 1024 * 1024, "解包体积超限");
      if (entry.path === "package/dist/cli.js") assert.equal(entry.mode, 0o755, "bin 缺少可执行权限");
      const chunks = [];
      entry.on("data", (chunk) => chunks.push(chunk));
      entry.on("end", () => contents.set(entry.path.slice(8), Buffer.concat(chunks)));
    },
  });
  assert.equal(remaining.size, 0, `缺少文件 ${[...remaining].join(", ")}`);
  checkManifest(JSON.parse(contents.get("package.json")));
  assert(contents.get("dist/cli.js").toString().startsWith("#!/usr/bin/env node\n"), "Node shebang 无效");
  for (const [path, data] of contents) {
    if (path.startsWith("README") || path.startsWith("LICENSE")) {
      assert(data.length && data.equals(readFileSync(join(project, path))), `${path} 为空或与仓库不一致`);
    }
  }
}

export function checkReport(report, bytes) {
  assert.equal(report.name, name);
  assert.equal(report.version, version);
  assert.equal(report.filename, filename);
  assert.equal(report.integrity, `sha512-${createHash("sha512").update(bytes).digest("base64")}`);
  assert.deepEqual(report.files.map((file) => file.path).sort(), expectedFiles());
  return report.files.find((file) => file.path === "dist/cli.js").mode;
}

function checkInstalled({ install, npm, run, shell }) {
  npm("install", "--omit=dev", "--no-save", "--no-package-lock", join("..", filename));
  const modules = join(install, "node_modules");
  const cli = join(modules, name, "dist/cli.js");
  assert(lstatSync(join(modules, name)).isDirectory());
  assert(lstatSync(cli).isFile());
  assert(isDeepStrictEqual(JSON.parse(readFileSync(join(modules, name, "package.json"))), manifest),
    "安装后的 package.json 与制品不一致");
  for (const dep of Object.keys(manifest.dependencies)) {
    assert(existsSync(join(modules, dep, "package.json")), `缺少运行时依赖 ${dep}`);
  }
  for (const dep of Object.keys(manifest.devDependencies)) {
    assert(!existsSync(join(modules, dep)), `意外安装了开发依赖 ${dep}`);
  }
  const bin = join(modules, ".bin", name);
  if (!windows) {
    assert.equal(realpathSync(bin), realpathSync(cli));
    accessSync(bin, constants.X_OK);
  }
  const local = windows
    ? run(shell, ["/d", "/c", "node_modules\\.bin\\ima-link.cmd", "--version"], install)
    : run(bin, ["--version"], install);
  assert.equal(local.trim(), version, "已安装 bin 的版本不符");
  const doctor = JSON.parse(npm("exec", "--no", "--", name, "doctor"));
  assert.equal(doctor.version, version);
  assert.equal(doctor.configured, false);
  assert.equal(doctor.readOnly, true);
  assert.equal(doctor.allowedBaseCount, 0);
  assert.equal(doctor.offline, true);
  const smoke = join(project, "scripts/smoke.mjs");
  assert(lstatSync(smoke).isFile());
  const result = run(process.execPath, [smoke, cli], install);
  assert(result.trim(), "双协议冒烟脚本没有输出");
  console.log(result.trim());
}

function readRegular(path, limit) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0 && stat.size <= limit, "制品文件类型或大小异常");
  return readFileSync(path);
}

export function verifyArtifact(sandbox, source) {
  const { dir, npm } = sandbox;
  const bytes = readRegular(join(source, filename), 8 * 1024 * 1024);
  const sums = readRegular(join(source, "SHA256SUMS"), 512);
  assert(sums.toString() === checksum(bytes), "SHA256SUMS 校验失败");
  // 固定已校验的字节。后续步骤不再读取下载目录，也不修改它。
  const file = join(dir, filename);
  if (source !== dir) writeFileSync(file, bytes);
  checkArchive(file);

  const tag = version.includes("-") ? "next" : "latest";
  const dryRun = npm("publish", "--dry-run", "--json", "--access=public", `--tag=${tag}`, `./${filename}`);
  // npm 10 直接返回报告，部分 npm 11 版本按包名包装报告。
  const report = JSON.parse(dryRun);
  if (Object.hasOwn(report, name)) assert.deepEqual(Object.keys(report), [name]);
  assert.equal(checkReport(report[name] ?? report, bytes), 0o755, "bin 缺少可执行权限");
  console.log(`${filename} 摘要、包内容及离线 npm publish --dry-run 通过`);
  checkInstalled(sandbox);
  console.log(`${filename} 生产安装、本地 bin、离线 npm exec 和双协议冒烟通过`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  assert.equal(process.argv.length, 3, "用法 node scripts/verify-artifact.mjs <制品目录>");
  withSandbox((sandbox) => verifyArtifact(sandbox, resolve(process.argv[2])));
}
