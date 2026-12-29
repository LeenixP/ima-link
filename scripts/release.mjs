import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  checkEvent, checkRuntime, decide, inspectArtifact, name, npmCli, registry,
  requireCheck, verifyAudit, verifyPublished,
} from "./release-policy.mjs";

const root = dirname(import.meta.dirname);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

export function isolatedEnv(dir, oidc) {
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: dir,
    TMPDIR: dir,
    npm_config_cache: join(dir, "cache"),
    npm_config_globalconfig: join(dir, "global.npmrc"),
    npm_config_userconfig: join(dir, "user.npmrc"),
    npm_config_registry: registry,
    npm_config_ignore_scripts: "true",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    npm_config_logs_max: "0",
  };
  // Only npm publish gets the runner's short-lived OIDC exchange capability.
  if (oidc) {
    for (const key of [
      "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "GITHUB_ACTIONS",
      "GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID", "GITHUB_REPOSITORY_OWNER_ID",
      "GITHUB_WORKFLOW_REF", "GITHUB_SERVER_URL", "GITHUB_EVENT_NAME", "GITHUB_REF",
      "GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "RUNNER_ENVIRONMENT",
    ]) {
      requireCheck(oidc[key], "缺少 GitHub 托管 runner 的 OIDC 或来源信息");
      env[key] = oidc[key];
    }
  }
  return env;
}

function run(dir, command, args, oidc) {
  const result = spawnSync(command, args, {
    cwd: dir, env: isolatedEnv(dir, oidc), encoding: "utf8", windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], timeout: 150_000, maxBuffer: 16 * 1024 * 1024,
  });
  const code = result.stderr?.match(/npm (?:ERR!|error) code ([A-Z0-9_]+)/)?.[1];
  const operation = command === "git" ? "校验 Git 标签和 origin/main 祖先关系" : args[1] ?? args[0];
  requireCheck(result.status === 0, `${operation} 执行失败 (${code ?? result.signal ?? result.status})`);
  return result.stdout.trim();
}

export function checkSource(env, git) {
  requireCheck(
    git("rev-parse", "--verify", "HEAD") === env.GITHUB_SHA &&
    git("rev-parse", "--verify", "--end-of-options", `${env.GITHUB_REF}^{commit}`) === env.GITHUB_SHA,
    "标签提交已变化",
  );
  git("merge-base", "--is-ancestor", env.GITHUB_SHA, "refs/remotes/origin/main");
}

export async function readRegistry(request = fetch) {
  const response = await request(registry + name, {
    redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { accept: "application/json", "cache-control": "no-cache" },
  });
  requireCheck(response.status !== 404, "包名未查到，需维护者确认归属、许可并手动首发");
  requireCheck(response.status === 200, `registry 查询失败 HTTP ${response.status}`);
  return response.json();
}

export function publishArgs(release) {
  return [
    "publish", `./${release.filename}`, "--ignore-scripts", "--access=public",
    `--tag=${release.tag}`, `--registry=${registry}`, "--fetch-retries=0",
  ];
}

// The write is outside the polling loop, including when npm times out or fails.
// Never infer failure (or success) of the write from the process exit code alone.
export async function publishOnce(release, { read, publish, wait = sleep }) {
  const decision = decide(await read(), release);
  let failure;
  if (decision === "publish") {
    try {
      await publish(publishArgs(release));
    } catch (error) {
      failure = error;
    }
  }
  let lastError;
  // npm can accept a new version well before the registry exposes it.
  // Keep five read-only checks, at 0, 30, 90, 180 and 300 seconds.
  for (const delay of [0, 30_000, 60_000, 90_000, 120_000]) {
    if (delay) await wait(delay);
    try {
      verifyPublished(await read(), release);
      return decision;
    } catch (error) {
      lastError = error;
    }
  }
  const status = failure ? `${failure.message}，写入结果未确认。` : "";
  throw new Error(`${status}${lastError.message}。先只读核对版本、完整性、标签和来源证明，禁止盲目重发`);
}

function smoke(dir, release, sha) {
  const npm = (...args) => run(dir, process.execPath, [npmCli, ...args]);
  writeFileSync(join(dir, "package.json"), '{"private":true}');
  npm("install", "--ignore-scripts", "--omit=dev", "--save-exact", `--registry=${registry}`,
    `${name}@${release.version}`);
  const installed = json(join(dir, "package-lock.json")).packages[`node_modules/${name}`];
  requireCheck(
    installed?.version === release.version && installed.integrity === release.integrity &&
    installed.resolved === `${registry + name}/-/${release.filename}`,
    "安装结果与已验收 tgz 不符",
  );
  const audit = npm("audit", "signatures", "--json", "--include-attestations", `--registry=${registry}`);
  verifyAudit(JSON.parse(audit), release, sha);

  const bin = join(dir, "node_modules/.bin", name);
  requireCheck(run(dir, bin, ["--version"]) === release.version, "安装后 bin 版本不符");
  const doctor = JSON.parse(run(dir, bin, ["doctor"]));
  requireCheck(
    doctor.version === release.version && doctor.configured === false && doctor.readOnly === true &&
    doctor.offline === true && doctor.allowedBaseCount === 0,
    "无凭证 doctor 复验失败",
  );
}

async function main([mode, ...args], env) {
  if (mode === "candidate" && args.length === 2) {
    const pkg = json(join(root, "package.json"));
    const checked = await inspectArtifact(resolve(args[0]), root, pkg.version, args[1]);
    console.log(checked.filename, checked.tag, checked.integrity);
    return;
  }
  requireCheck(["verify", "publish", "smoke"].includes(mode) && !args.length,
    "用法 node scripts/release.mjs candidate <制品目录> <CI摘要> 或在标签工作流中执行 verify/publish/smoke");
  requireCheck(env.RUNNER_ENVIRONMENT === "github-hosted" && env.RUNNER_TEMP, "需要 GitHub 托管 runner");
  const { version } = checkEvent(env, json(env.GITHUB_EVENT_PATH));
  const dir = mkdtempSync(join(env.RUNNER_TEMP, "ima-link-release-"));
  try {
    if (mode !== "smoke") {
      checkSource(env, (...argv) => run(dir, "git", ["--no-replace-objects", "-C", root, ...argv]));
    }
    const release = await inspectArtifact(join(env.RUNNER_TEMP, "candidate"), root, version, env.RELEASE_DIGEST);
    const npm = run(dir, process.execPath, [npmCli, "--version"]);
    console.log(`Node ${process.version}, npm ${npm}, ${release.filename}, ${release.tag}, ${release.integrity}`);
    checkRuntime(process.versions.node, npm);
    if (mode === "verify") {
      decide(await readRegistry(), release);
    } else if (mode === "publish") {
      writeFileSync(join(dir, release.filename), release.bytes, { flag: "wx" });
      const result = await publishOnce(release, {
        read: readRegistry,
        publish: (argv) => run(dir, process.execPath, [npmCli, ...argv], env),
      });
      console.log(result === "existing" ? "相同制品已发布，未重复提交" : "registry 已确认发布");
    } else {
      verifyPublished(await readRegistry(), release);
      smoke(dir, release, env.GITHUB_SHA);
      console.log("来源证明、精确版本安装及无凭证冒烟通过");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.error(error.message);
    console.error("请按 docs/releasing.md 先核对 registry 和本次 CI 制品，再排查 OIDC 或用新补丁版纠错。");
    process.exitCode = 1;
  });
}
