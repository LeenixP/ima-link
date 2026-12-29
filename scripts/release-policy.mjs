import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";

export const registry = "https://registry.npmjs.org/";
export const name = "ima-link";
const repo = "LeenixP/ima-link";
const source = `https://github.com/${repo}`;
const workflow = ".github/workflows/publish.yml";
const predicate = "https://slsa.dev/provenance/v1";

// Resolve only modules bundled in the selected Node distribution's npm, never
// project dependencies or a package looked up by npx.
const bin = dirname(process.execPath);
export const npmCli = process.platform === "win32"
  ? join(bin, "node_modules/npm/bin/npm-cli.js")
  : realpathSync(join(bin, "npm"));
const bundled = (id) => createRequire(npmCli)(join(dirname(npmCli), "../node_modules", id));
const semver = bundled("semver");

export function requireCheck(condition, reason) {
  if (!condition) throw new Error(reason);
}

export function releaseVersion(value) {
  // npm normalizes away SemVer build metadata. Never publish a different version.
  requireCheck(typeof value === "string" && semver.valid(value) === value, "需要规范的 npm SemVer 版本");
  return { version: value, tag: semver.prerelease(value) ? "next" : "latest" };
}

export function checkEvent(env, event) {
  requireCheck(
    env.GITHUB_ACTIONS === "true" && env.GITHUB_SERVER_URL === "https://github.com" &&
    env.GITHUB_REPOSITORY === repo && env.GITHUB_REPOSITORY_ID === "1514916740" &&
    event.repository?.full_name === repo && event.repository.id === 1514916740 &&
    event.repository.fork === false && event.repository.private === false,
    "只允许目标公共仓库发布",
  );
  requireCheck(
    env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF_TYPE === "tag" &&
    env.GITHUB_REF?.startsWith("refs/tags/v") && event.ref === env.GITHUB_REF &&
    event.created === true && event.deleted === false && event.forced === false &&
    env.GITHUB_WORKFLOW_REF === `${repo}/${workflow}@${env.GITHUB_REF}`,
    "只接受 publish.yml 的新建版本标签推送",
  );
  requireCheck(
    typeof env.GITHUB_SHA === "string" && /^[0-9a-f]{64}$/.test(env.GITHUB_SHA),
    "GITHUB_SHA 必须是本仓库完整的 64 位 SHA256 提交 ID",
  );
  requireCheck(
    /^[1-9]\d*$/.test(env.RELEASE_ARTIFACT_ID) && Number.isSafeInteger(Number(env.RELEASE_ARTIFACT_ID)) &&
    /^[a-f0-9]{64}$/.test(env.RELEASE_DIGEST),
    "缺少可信 CI 制品 ID 或 SHA256",
  );
  return releaseVersion(env.GITHUB_REF.slice("refs/tags/v".length));
}

export function checkRuntime(node, npm) {
  requireCheck(semver.satisfies(node, "24.x") && semver.gte(node, "22.14.0"), "发布需要 Node 24 LTS");
  requireCheck(semver.satisfies(npm, ">=11.5.1"), "OIDC 需要 npm >=11.5.1");
  requireCheck(semver.satisfies(npm, ">=11.12.1"), "来源证明复验使用 npm >=11.12.1");
}

function checkManifest(pkg, version) {
  requireCheck(pkg.name === name && pkg.version === version, "包名或版本与标签不符");
  requireCheck(
    pkg.repository?.type === "git" && pkg.repository.url === `${source}.git`,
    "repository 必须指向目标 Git 仓库",
  );
  requireCheck(
    !pkg.private && isDeepStrictEqual(pkg.publishConfig, { access: "public", registry }),
    "只允许官方 registry、public 且无其他 publishConfig 覆盖",
  );
  requireCheck(
    pkg.type === "module" && pkg.engines?.node === ">=22.14.0" &&
    isDeepStrictEqual(pkg.bin, { [name]: "dist/cli.js" }),
    "ESM、Node 版本或 bin 不符合项目约定",
  );
  requireCheck(typeof pkg.license === "string" && pkg.license !== "UNLICENSED", "许可尚未确认");
  if (!/^SEE LICENSE IN LICENSE(?:\.md|\.txt)?$/.test(pkg.license)) {
    try {
      bundled("spdx-expression-parse")(pkg.license);
    } catch {
      throw new Error("需要有效 SPDX 许可声明或 SEE LICENSE IN LICENSE");
    }
  }
}

function readRegular(path, maxBytes) {
  const file = lstatSync(path);
  requireCheck(file.isFile() && file.size > 0 && file.size <= maxBytes, "制品大小或文件类型异常");
  return readFileSync(path);
}

async function readPackage(bytes) {
  // Inspect the exact bytes to be published. Never extract paths from the archive.
  const files = new Map();
  const parser = bundled("tar").t({
    strict: true,
    onentry(entry) {
      const path = entry.path;
      requireCheck(
        entry.type === "File" && !files.has(path) &&
        /^package\/(?:package\.json|README(?:\.en)?\.md|LICENSE(?:\.md|\.txt)?|dist\/(?:[\w-]+\/)*[\w.-]+\.js)$/.test(path),
        "制品包含重复、非普通或非预期文件",
      );
      const chunks = [];
      files.set(path, chunks);
      entry.on("data", (chunk) => chunks.push(chunk));
    },
  });
  const done = once(parser, "end");
  parser.end(gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }));
  await done;
  const read = (file) => {
    const chunks = files.get(`package/${file}`);
    requireCheck(chunks, `制品缺少 ${file}`);
    return Buffer.concat(chunks);
  };
  requireCheck(read("dist/cli.js").toString().startsWith("#!/usr/bin/env node\n"), "bin 缺少 Node shebang");
  requireCheck(read("README.md").length > 0, "README 为空");
  return { read, licenses: [...files.keys()].filter((path) => path.startsWith("package/LICENSE")) };
}

export async function inspectArtifact(folder, root, version, digest) {
  const release = releaseVersion(version);
  const filename = `${name}-${version}.tgz`;
  requireCheck(isDeepStrictEqual(readdirSync(folder).sort(), ["SHA256SUMS", filename]), "制品文件清单不符");
  const bytes = readRegular(join(folder, filename), 8 * 1024 * 1024);
  const calculated = createHash("sha256").update(bytes).digest("hex");
  const sums = readRegular(join(folder, "SHA256SUMS"), 512).toString();
  requireCheck(calculated === digest && sums === `${calculated}  ${filename}\n`, "CI 摘要或 SHA256SUMS 不符");
  const archive = await readPackage(bytes);
  const pkg = JSON.parse(archive.read("package.json"));
  checkManifest(pkg, version);
  const original = JSON.parse(readRegular(join(root, "package.json"), 256 * 1024));
  requireCheck(isDeepStrictEqual(original, pkg), "制品 package.json 与标签提交不同");
  requireCheck(archive.licenses.length === 1, "需要一份经维护者确认的 LICENSE 文件");
  const license = archive.licenses[0].slice("package/".length);
  const text = archive.read(license);
  requireCheck(
    (!pkg.license.startsWith("SEE LICENSE IN ") || pkg.license === `SEE LICENSE IN ${license}`) &&
    text.equals(readRegular(join(root, license), 512 * 1024)) && text.toString().trim() &&
    !/^(?:(?:TODO|TBD|UNLICENSED)\b|待定|待确认)/i.test(text.toString().trim()),
    "许可文件未就绪或与标签提交不同",
  );
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  return { ...release, filename, bytes, integrity };
}

export function decide(metadata, release) {
  const { version, tag, integrity } = release;
  const versions = metadata?.versions;
  const tags = metadata?.["dist-tags"];
  requireCheck(
    metadata?.name === name && versions && typeof versions === "object" && !Array.isArray(versions) &&
    Object.keys(versions).length > 0 && tags && typeof tags === "object" && !Array.isArray(tags) &&
    Object.keys(tags).length > 0 &&
    Object.values(tags).every((value) => typeof value === "string" && Object.hasOwn(versions, value) &&
      versions[value]?.name === name && versions[value].version === value),
    "无法确认已有公共包，先由维护者核对包名、归属和首发状态",
  );
  if (Object.hasOwn(versions, version)) {
    const existing = versions[version];
    requireCheck(
      existing?.name === name && existing.version === version && existing.dist?.integrity === integrity,
      "同版本 dist.integrity 冲突，禁止覆盖，请核对来源并使用新版本",
    );
    return "existing";
  }
  if (Object.hasOwn(tags, tag)) {
    const current = releaseVersion(tags[tag]).version;
    requireCheck(semver.gt(version, current), `拒绝降低 ${tag} 或覆盖异常标签`);
  }
  return "publish";
}

export function verifyPublished(metadata, release) {
  const { version, tag } = release;
  requireCheck(decide(metadata, release) === "existing", "registry 暂未返回目标版本");
  requireCheck(metadata["dist-tags"][tag] === version, "dist-tag 未指向目标版本");
  const dist = metadata.versions[version].dist;
  requireCheck(dist.tarball === `${registry + name}/-/${release.filename}`, "远端 tarball 地址异常");
  requireCheck(
    dist.attestations?.url === `${registry}-/npm/v1/attestations/${name}@${version}` &&
    dist.attestations.provenance?.predicateType === predicate,
    "尚未确认 npm provenance",
  );
}

export function verifyAudit(report, release, sha) {
  const result = report.verified?.find((item) => item.name === name && item.version === release.version);
  const signed = result?.attestationBundles?.find((item) => item.predicateType === predicate);
  requireCheck(signed && !report.invalid?.length && !report.missing?.length, "npm 未验证目标包的来源证明");
  const statement = JSON.parse(Buffer.from(signed.bundle.dsseEnvelope.payload, "base64"));
  const build = statement.predicate?.buildDefinition;
  const origin = build?.externalParameters?.workflow;
  const ref = `refs/tags/v${release.version}`;
  requireCheck(
    statement.predicateType === predicate && statement.subject?.length === 1 &&
    statement.subject[0].name === `pkg:npm/${name}@${release.version}` &&
    statement.subject[0].digest?.sha512 === Buffer.from(release.integrity.slice(7), "base64").toString("hex") &&
    origin?.repository === source && origin.path === workflow && origin.ref === ref &&
    build.resolvedDependencies?.some((dep) => dep.uri === `git+${source}@${ref}` && dep.digest?.gitCommit === sha),
    "已签署来源与工作流、版本、提交或 tgz 不符",
  );
}
