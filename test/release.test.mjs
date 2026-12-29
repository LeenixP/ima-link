import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  checkEvent, checkRuntime, decide, inspectArtifact, npmCli, releaseVersion, verifyAudit, verifyPublished,
} from "../scripts/release-policy.mjs";
import { checkSource, isolatedEnv, publishArgs, publishOnce, readRegistry } from "../scripts/release.mjs";

const repo = "LeenixP/ima-link";
const source = `https://github.com/${repo}`;
const workflow = ".github/workflows/publish.yml";
const version = "0.1.0-rc.1";
const ref = `refs/tags/v${version}`;
const sha = "0123456789abcdef".repeat(4);
const registry = "https://registry.npmjs.org/";
const name = "ima-link";
const filename = `${name}-${version}.tgz`;
const integrity = `sha512-${createHash("sha512").update("fixture").digest("base64")}`;
const release = { version, tag: "next", integrity, filename };
const predicate = "https://slsa.dev/provenance/v1";

function push() {
  return {
    env: {
      GITHUB_ACTIONS: "true", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: repo,
      GITHUB_REPOSITORY_ID: "1514916740", GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag",
      GITHUB_REF: ref, GITHUB_WORKFLOW_REF: `${repo}/${workflow}@${ref}`, GITHUB_SHA: sha,
      RELEASE_ARTIFACT_ID: "123", RELEASE_DIGEST: "b".repeat(64),
    },
    event: {
      ref, created: true, forced: false, deleted: false,
      repository: { full_name: repo, id: 1514916740, fork: false, private: false },
    },
  };
}

test("只接受目标仓库的新标签和本次 CI 的有效输出", () => {
  const { env, event } = push();
  assert.deepEqual(checkEvent(env, event), { version, tag: "next" });
  for (const bad of [
    { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_REPOSITORY: "someone/ima-link" }, { GITHUB_REPOSITORY_ID: "1" },
    { GITHUB_REF_TYPE: "branch" }, { GITHUB_REF: "refs/heads/main" },
    { GITHUB_WORKFLOW_REF: `${repo}/${workflow}@refs/heads/main` }, { GITHUB_SHA: "abcd" },
    { RELEASE_ARTIFACT_ID: "1,2" }, { RELEASE_ARTIFACT_ID: "" }, { RELEASE_DIGEST: "" },
  ]) assert.throws(() => checkEvent({ ...env, ...bad }, event));
  for (const bad of [
    { deleted: true }, { forced: true }, { created: false }, { ref: "refs/tags/v0.1.0" },
    { repository: { ...event.repository, fork: true } }, { repository: { ...event.repository, private: true } },
  ]) assert.throws(() => checkEvent(env, { ...event, ...bad }));
});

test("SHA256 仓库的 GITHUB_SHA 只接受完整的 64 位小写十六进制提交 ID", () => {
  const { env, event } = push();
  assert.equal(sha.length, 64);
  assert.deepEqual(checkEvent(env, event), { version, tag: "next" });
  for (const invalid of [
    sha.slice(0, 40), sha.slice(0, 63), `${sha}0`, `${sha.slice(0, 63)}g`, sha.toUpperCase(),
  ]) {
    assert.throws(() => checkEvent({ ...env, GITHUB_SHA: invalid }, event), /GITHUB_SHA/);
  }
});

test("HEAD、标签解引用后的提交和 origin/main 祖先检查缺一不可", () => {
  const { env } = push();
  const commands = [];
  checkSource(env, (...args) => {
    commands.push(args);
    return sha;
  });
  assert.deepEqual(commands, [
    ["rev-parse", "--verify", "HEAD"],
    ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    ["merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"],
  ]);
  for (const index of [0, 1, 2]) {
    let call = 0;
    assert.throws(() => checkSource(env, () => {
      if (call++ !== index) return sha;
      if (index === 2) throw new Error("not an ancestor");
      return "0".repeat(64);
    }));
  }
});

test("严格版本、预发布 next 与稳定版 latest，拒绝 npm 会改写的标识", () => {
  assert.equal(releaseVersion("1.0.0").tag, "latest");
  for (const v of ["1.0.0-0", "1.0.0-rc.0", "1.0.0-beta-2.a5"]) {
    assert.equal(releaseVersion(v).tag, "next");
  }
  for (const v of ["v1.2.3", "1.2", "01.2.3", "1.2.3-01", "1.2.3-rc..2", "1.2.3-",
    "1.2.3+a", "1.2.3\n", "1.2.3-rc_2", "1.2.3/rc", "1.2.3;echo", "1.2.3 ", null]) {
    assert.throws(() => releaseVersion(v), /SemVer/);
  }
  const { env, event } = push();
  for (const value of ["refs/tags/1.0.0", "refs/tags/vv1.0.0", "refs/tags/v1.0.0-01"]) {
    assert.throws(() => checkEvent({
      ...env, GITHUB_REF: value, GITHUB_WORKFLOW_REF: `${repo}/${workflow}@${value}`,
    }, { ...event, ref: value }));
  }
});

test("发布前实际检查 Node LTS、OIDC 和来源证明所需 npm 版本", () => {
  checkRuntime("24.15.0", "11.12.1");
  assert.throws(() => checkRuntime("22.13.1", "11.12.1"), /Node/);
  assert.throws(() => checkRuntime("24.15.0", "11.5.0"), /OIDC/);
  assert.throws(() => checkRuntime("24.15.0", "11.5.1"), /来源证明/);
});

async function fixture(t, overrides = {}, files = {}) {
  const base = join(import.meta.dirname, "../.tmp/release");
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, "synthetic-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const folder = join(root, "artifact");
  mkdirSync(folder);
  mkdirSync(join(root, "dist"));
  const pkg = {
    name, version, type: "module", engines: { node: ">=22.14.0" }, bin: { [name]: "dist/cli.js" },
    repository: { type: "git", url: `${source}.git` }, publishConfig: { registry, access: "public" },
    license: "SEE LICENSE IN LICENSE", ...overrides,
  };
  const content = {
    "package.json": JSON.stringify(pkg), "README.md": "fixture", LICENSE: "Synthetic test data only",
    "dist/cli.js": "#!/usr/bin/env node\n", ...files,
  };
  const entries = [];
  for (const [path, bytes] of Object.entries(content)) {
    if (bytes === null) continue;
    writeFileSync(join(root, path), bytes);
    entries.push(path);
  }
  const tar = createRequire(npmCli)(join(dirname(npmCli), "../node_modules/tar"));
  const file = join(folder, filename);
  await tar.c({ cwd: root, prefix: "package", gzip: true, portable: true, file }, entries);
  const bytes = readFileSync(file);
  const digest = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(folder, "SHA256SUMS"), `${digest}  ${filename}\n`);
  return { root, folder, bytes, digest, inspect: () => inspectArtifact(folder, root, version, digest) };
}

test("合成 tgz 原字节、SHA256、SRI 与清单均需匹配", async (t) => {
  const { root, folder, bytes, inspect } = await fixture(t);
  const checked = await inspect();
  assert.deepEqual(checked.bytes, bytes);
  assert.equal(checked.tag, "next");
  assert.equal(checked.integrity, `sha512-${createHash("sha512").update(bytes).digest("base64")}`);
  await assert.rejects(inspectArtifact(folder, root, version, "0".repeat(64)), /SHA256/);
  writeFileSync(join(folder, "SHA256SUMS"), `${"0".repeat(64)}  ${filename}\n`);
  await assert.rejects(inspect(), /SHA256/);
  writeFileSync(join(folder, "other.tgz"), bytes);
  await assert.rejects(inspect(), /清单/);
});

test("包名、版本、许可、仓库、公开范围或附加文件不合格时拒发", async (t) => {
  for (const [manifest, files, reason] of [
    [{ name: "@someone/ima-link" }, {}, /包名/],
    [{ version: "0.1.0" }, {}, /版本/],
    [{ repository: { type: "git", url: `${source}.git.other` } }, {}, /repository/],
    [{ private: true }, {}, /public/],
    [{ publishConfig: { registry, access: "restricted" } }, {}, /public/],
    [{ publishConfig: { registry, access: "public", provenance: false } }, {}, /publishConfig/],
    [{ publishConfig: { registry: "https://example.invalid/", access: "public" } }, {}, /registry/],
    [{ license: "UNLICENSED" }, {}, /许可/],
    [{ license: "pending" }, {}, /SPDX/],
    [{}, { LICENSE: null }, /LICENSE/],
    [{}, { LICENSE: "   " }, /许可/],
    [{}, { LICENSE: "TODO" }, /许可/],
    [{}, { LICENSE: "待确认" }, /许可/],
    [{}, { LICENSE: null, "LICENSE.md": "Synthetic data" }, /许可/],
    [{}, { ".npmrc": "fixture" }, /非预期/],
  ]) {
    const { inspect } = await fixture(t, manifest, files);
    await assert.rejects(inspect(), reason);
  }
  const { root, inspect } = await fixture(t);
  writeFileSync(join(root, "LICENSE"), "other");
  await assert.rejects(inspect(), /许可/);
  writeFileSync(join(root, "package.json"), "{}");
  await assert.rejects(inspect(), /package.json/);
});

function metadata(published = false) {
  const previous = "0.0.9";
  const data = { name, "dist-tags": { latest: previous }, versions: { [previous]: { name, version: previous } } };
  if (published) {
    data["dist-tags"].next = version;
    data.versions[version] = {
      name, version,
      dist: {
        integrity, tarball: `${registry}${name}/-/${filename}`,
        attestations: {
          url: `${registry}-/npm/v1/attestations/${name}@${version}`,
          provenance: { predicateType: predicate },
        },
      },
    };
  }
  return data;
}

test("只读查询限定官方 registry，404、服务异常和不完整元数据一律禁止写入", async () => {
  for (const status of [404, 403, 500]) {
    await assert.rejects(readRegistry(async (url, options) => {
      assert.equal(url, "https://registry.npmjs.org/ima-link");
      assert.equal(options.redirect, "error");
      return new Response("{}", { status });
    }));
  }
  for (const value of [undefined, {}, { ...metadata(), name: "other" }, { ...metadata(), versions: {} },
    { ...metadata(), "dist-tags": {} }]) {
    assert.throws(() => decide(value, release), /归属/);
  }
});

test("稳定版按 SemVer 比较，拒绝误降级 latest，首个稳定版允许只有 next", () => {
  assert.equal(decide(metadata(), { ...release, ...releaseVersion("0.0.10") }), "publish");
  assert.throws(() => decide(metadata(), { ...release, ...releaseVersion("0.0.8") }), /latest/);
  const first = metadata(true);
  delete first["dist-tags"].latest;
  delete first.versions["0.0.9"];
  const stable = { ...releaseVersion("0.1.0"), filename: "ima-link-0.1.0.tgz", integrity };
  assert.equal(decide(first, stable), "publish");
  assert.deepEqual(publishArgs(stable), [
    "publish", "./ima-link-0.1.0.tgz", "--ignore-scripts", "--access=public", "--tag=latest",
    "--registry=https://registry.npmjs.org/", "--fetch-retries=0",
  ]);
});

function harness(replies, fail = false) {
  const writes = [];
  let reads = 0;
  const run = () => publishOnce(release, {
    read() {
      const result = replies[Math.min(reads++, replies.length - 1)];
      if (result instanceof Error) throw result;
      return result;
    },
    publish(args) {
      writes.push(args);
      if (fail) throw new Error("synthetic timeout");
    },
    wait: async () => {},
  });
  return { run, writes, reads: () => reads };
}

test("预查失败、重复版本或完整性冲突均零写入", async () => {
  const conflict = metadata(true);
  conflict.versions[version].dist.integrity = "sha512-other";
  for (const response of [new Error("timeout"), conflict, {}]) {
    const job = harness([response]);
    await assert.rejects(job.run());
    assert.equal(job.writes.length, 0);
  }
  const repeat = harness([metadata(true)]);
  assert.equal(await repeat.run(), "existing");
  assert.equal(repeat.writes.length, 0);
});

test("只提交验收的本地包，写超时后仅轮询 registry，确认同一完整性再成功", async () => {
  for (const timeout of [true, false]) {
    const job = harness([metadata(), new Error("temporary"), metadata(), metadata(true)], timeout);
    assert.equal(await job.run(), "publish");
    assert.equal(job.reads(), 4);
    assert.deepEqual(job.writes, [[
      "publish", `./${filename}`, "--ignore-scripts", "--access=public", "--tag=next",
      "--registry=https://registry.npmjs.org/", "--fetch-retries=0",
    ]]);
  }
  const unknown = harness([metadata()], true);
  await assert.rejects(unknown.run(), /禁止盲目重发/);
  assert.equal(unknown.writes.length, 1);
  assert.equal(unknown.reads(), 6);
});

test("npm 受理后延迟 76 秒才可见时保持只读轮询，不重复上传", async () => {
  let elapsed = 0;
  let uploads = 0;
  const result = await publishOnce(release, {
    read: () => metadata(elapsed >= 76_000),
    publish: () => { uploads++; },
    wait: async (ms) => { elapsed += ms; },
  });
  assert.equal(result, "publish");
  assert.equal(uploads, 1);
  assert(elapsed >= 76_000 && elapsed <= 300_000);
});

test("发布后必须核对 dist-tag、版本、下载地址和可用的 provenance", () => {
  verifyPublished(metadata(true), release);
  for (const change of [
    (m) => { m["dist-tags"].next = "0.0.1"; },
    (m) => { m.versions[version].version = "0.0.1"; },
    (m) => { m.versions[version].dist.tarball = "https://example.invalid/"; },
    (m) => { delete m.versions[version].dist.attestations; },
  ]) {
    const data = metadata(true);
    change(data);
    assert.throws(() => verifyPublished(data, release));
  }
});

test("只接受 npm 验签结果中绑定当前工作流、提交及制品的证明", () => {
  const statement = {
    predicateType: predicate,
    subject: [{ name: `pkg:npm/${name}@${version}`, digest: { sha512: Buffer.from(integrity.slice(7), "base64").toString("hex") } }],
    predicate: { buildDefinition: {
      externalParameters: { workflow: { repository: source, path: workflow, ref } },
      resolvedDependencies: [{ uri: `git+${source}@${ref}`, digest: { gitCommit: sha } }],
    } },
  };
  const report = () => {
    const payload = Buffer.from(JSON.stringify(statement)).toString("base64");
    const bundle = { dsseEnvelope: { payload } };
    return { invalid: [], missing: [], verified: [{ name, version, attestationBundles: [{ predicateType: predicate, bundle }] }] };
  };
  verifyAudit(report(), release, sha);
  assert.throws(() => verifyAudit({ verified: [] }, release, sha));
  assert.throws(() => verifyAudit(report(), release, "b".repeat(64)));
  assert.throws(() => verifyAudit(report(), { ...release, integrity: "sha512-AAAA" }, sha));
  statement.predicate.buildDefinition.externalParameters.workflow.path = "other.yml";
  assert.throws(() => verifyAudit(report(), release, sha));
});

test("仅发布子进程可得到 OIDC，请求环境不继承用户配置或其他凭证", () => {
  const { env } = push();
  const oidc = {
    ...env, GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1", GITHUB_REPOSITORY_OWNER_ID: "7",
    RUNNER_ENVIRONMENT: "github-hosted", ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.invalid/",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "synthetic", NODE_OPTIONS: "--inspect", OTHER_SECRET: "synthetic",
    npm_config_userconfig: "external",
  };
  const clean = isolatedEnv("/fixture");
  assert.equal(clean.ACTIONS_ID_TOKEN_REQUEST_TOKEN, undefined);
  const publish = isolatedEnv("/fixture", oidc);
  assert.equal(publish.ACTIONS_ID_TOKEN_REQUEST_TOKEN, "synthetic");
  for (const item of [clean, publish]) {
    assert.equal(item.npm_config_ignore_scripts, "true");
    assert.notEqual(item.npm_config_userconfig, "external");
    assert.equal(item.NODE_OPTIONS, undefined);
    assert.equal(item.OTHER_SECRET, undefined);
  }
  assert.throws(() => isolatedEnv("/fixture", env), /OIDC/);
});

function tagged(tag, current) {
  const data = metadata();
  data["dist-tags"][tag] = current;
  data.versions[current] = { name, version: current };
  return data;
}

for (const [tag, current, candidate, allowed] of [
  ["next", "0.1.0-rc.2", "0.1.0-rc.1", false],
  ["next", "0.1.0-rc.2", "0.1.0-rc.3", true],
  ["next", "0.1.0-rc.9", "0.1.0-rc.10", true],
  ["next", undefined, "0.1.0-rc.1", true],
  ["latest", "0.1.0", "0.1.1", true],
  ["latest", "0.1.0", "0.0.8", false],
]) {
  test(`模拟发布 ${tag}: ${current ?? "首次"} → ${candidate}`, async () => {
    const before = current ? tagged(tag, current) : metadata();
    const target = { ...releaseVersion(candidate), filename: name+"-"+candidate+".tgz", integrity };
    const after = tagged(tag, candidate);
    after.versions[candidate].dist = {
      integrity, tarball: registry + name + "/-/" + target.filename,
      attestations: {
        url: registry + "-/npm/v1/attestations/" + name + "@" + candidate,
        provenance: { predicateType: predicate },
      },
    };
    const writes = [];
    const run = () => publishOnce(target, {
      read: () => writes.length ? after : before,
      publish: args => writes.push(args),
      wait: async () => {},
    });
    if (allowed) {
      assert.equal(decide(before, target), "publish");
      assert.equal(await run(), "publish");
      assert.deepEqual(writes, [publishArgs(target)]);
    } else {
      const result = await run().catch(error=>error);
      assert.equal(writes.length, 0);
      assert(result instanceof Error);
      assert.match(result.message, new RegExp(tag));
      assert.throws(() => decide(before, target), new RegExp(tag));
    }
  });
}

test("无效渠道指向、元数据或授权前提不满足时发布回调为零次", async (t) => {
  const missing = metadata();
  missing["dist-tags"].next = "0.1.0-rc.2";
  const malformed = tagged("next","0.1.0-rc.0");
  malformed.versions["0.1.0-rc.0"] = null;
  const unlicensed = await fixture(t, {license:"UNLICENSED"});
  for (const [prepare, read] of [
    [()=>release, ()=>missing], [()=>release, ()=>malformed],
    [()=>release, ()=>({...metadata(),"dist-tags":[]})],
    [()=>release, ()=>({...metadata(),versions:null})],
    [()=>release, ()=>readRegistry(async()=>new Response("{}",{status:404}))],
    [unlicensed.inspect, ()=>metadata()],
  ]) {
    let uploads = 0;
    const run = async () => publishOnce(await prepare(), {
      read, publish: () => { uploads++; }, wait: async () => {},
    });
    const result = await run().catch(error=>error);
    assert.equal(uploads, 0);
    assert(result instanceof Error);
  }
});
