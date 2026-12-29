# 发布到 npm

[文档首页](README.md) / 维护者指南

本文面向维护者。安装与使用请参阅[客户端接入](clients.md)。

| 目的 | 操作 |
| --- | --- |
| 只检查包和安装结果 | [本地验收](#本地验收)，不需要 npm 账号 |
| 包尚未创建 | [首次引导](#首次引导)，维护者手动发布已审核的候选包 |
| 已拥有包，需要配置自动发布 | [绑定 Trusted Publishing](#4-保护标签并绑定-trusted-publishing) |
| 已完成绑定，发布新版本 | [日常发版](#日常发版)，由版本标签触发 |
| 发布失败或结果未知 | [先只读核对](#失败后先只读核对) |

## GitHub Actions 需要哪些密钥

当前工作流通过 npm Trusted Publishing 交换短期 OIDC 身份。无需创建 `NPM_TOKEN` 或 `NODE_AUTH_TOKEN`。GitHub Environment 名称为 `npm`，只给发布作业授予 `id-token: write`。首次手动发布使用维护者本机的 npm 登录和双重验证。

本项目的 [发布检查](../scripts/release-policy.mjs) 会拒绝许可仍为 `UNLICENSED` 的正式发布。该字段本身不能阻止直接运行 npm 发布命令。选定许可时同步更新声明、许可文件与锁文件。

以下示例使用 Bash、Node 24 LTS 自带的 npm、Git 和 GitHub CLI。在干净的仓库根目录执行。构建时不要注入 ima 或发布凭证。

## 本地验收

在干净检出中安装锁定依赖，再用同一条命令执行完整验收。

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
```

预期 lint、类型、构建、测试、文档、打包、离线 dry-run、生产安装与协议冒烟全部通过，得到 `artifacts/ima-link-<version>.tgz` 和 `artifacts/SHA256SUMS`。只测发布判断可运行 `node --test "test/release*.test.mjs"`，它使用合成包和模拟 registry。禁止用 `npm stage publish` 演练，该操作可能公开占位。

## 首次引导

### 1. 确认包名、许可与仓库

从公共 registry 只读查询整个包，避免只查看 `latest` 而遗漏仅有预发布版的包。

```bash
node --input-type=module -e 'const r=await fetch("https://registry.npmjs.org/ima-link",{redirect:"error"}); console.log(r.status); if(r.ok){const p=await r.json(); console.log(p.name,p.maintainers?.map(m=>m.name),p["dist-tags"],Object.keys(p.versions))}'
```

- 若已有包，先在 npm 核对本人维护权。已有维护权时跳过手动首发，准备未用过的新版本后直接做第 4 步。不要从 GitHub 用户名推断 npm 账号。
- 若被占用且没有权限，停止。只有核实 scope 权限后才能改名，需同步更改包、锁文件、制品规则、工作流、测试和文档，命令名保持 `ima-link`。网络异常、403 或其他错误都不能当作可注册。
- 若为 404，由维护者确认名称和再分发许可。在 `package.json` 中填写获批的 SPDX 声明或 `SEE LICENSE IN LICENSE`，提交对应的完整许可文件。支持单个 `LICENSE`、`LICENSE.md` 或 `LICENSE.txt`，使用文件引用时文件名须完全匹配。用 `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` 同步锁文件。维护者需审阅条款与声明的一致性，脚本只核对格式、文件及字节。
- 保持 `repository.url` 为 `https://github.com/LeenixP/ima-link.git`，`publishConfig` 只含 `access: public` 和 `registry: https://registry.npmjs.org/`。把已审查的候选版本、许可、工作流和 CHANGELOG 合入受保护的 `main`，等该提交的 push CI 全绿。

### 2. 取回 main 已验收的候选包

在干净、已检出该提交的工作区中，先按完整 SHA、分支和事件查找成功记录。以下各段沿用同一 Bash 会话，任一检查失败即停止。

```bash
set -euo pipefail
REPO=LeenixP/ima-link
REGISTRY=https://registry.npmjs.org/
git fetch origin main
SHA=$(git rev-parse refs/remotes/origin/main)
test "$(git rev-parse HEAD)" = "$SHA"
test -z "$(git status --porcelain)"
gh run list --repo "$REPO" --workflow ci.yml --branch main --event push --commit "$SHA" --status success --json databaseId,headSha,url
RUN=$(gh run list --repo "$REPO" --workflow ci.yml --branch main --event push --commit "$SHA" --status success --limit 1 --json databaseId --jq '.[0].databaseId')
test -n "$RUN"
gh run view "$RUN" --repo "$REPO" --web
```

核对网页上的提交、所有平台和候选包作业。确认两个 README 中的版本号、仓库链接、客户端配置及包内说明与待发布版本一致。在作业摘要中复制 **tgz 的 64 位 SHA256**。GitHub 上传归档的 ZIP 摘要与它不同。

```bash
mkdir -p .tmp/release
CANDIDATE=$(mktemp -d "$PWD/.tmp/release/accepted.XXXXXXXX")
gh run download "$RUN" --repo "$REPO" --name "ima-link-$SHA" --dir "$CANDIDATE"
read -r -p "CI 摘要中的 tgz SHA256 > " DIGEST
node scripts/release.mjs candidate "$CANDIDATE" "$DIGEST"
npm ci --ignore-scripts --no-audit --no-fund
node scripts/verify-artifact.mjs "$CANDIDATE"
```

第一条检查应输出 `ima-link-0.1.0-rc.1.tgz next sha512-…`。记录完整的 `sha512-…`，复验应通过离线 dry-run 和安装冒烟。制品过期或不一致时，重新验收同一受审提交、下载新制品并核对摘要。切勿以本地重打包替换。

### 3. 仅在尚无包时手动首发到 next

**下段中的 publish 会真实公开候选包。** 仅当第 1 步仍返回 404、决定首发且第 2 步通过时执行。维护者先在 npm 账号启用双重验证，在专用临时环境使用浏览器登录，核对 `whoami`。不要将验证码、口令或令牌写入命令、仓库或日志。

```bash
npm login --registry="$REGISTRY"
npm whoami --registry="$REGISTRY"
node scripts/release.mjs candidate "$CANDIDATE" "$DIGEST"
npm publish "$CANDIDATE/ima-link-0.1.0-rc.1.tgz" --ignore-scripts --access=public --tag=next --registry="$REGISTRY" --fetch-retries=0
npm view ima-link@0.1.0-rc.1 version dist.integrity dist-tags --registry="$REGISTRY" --json
```

按交互提示完成双重验证。预期 `next` 指向 `0.1.0-rc.1`，且 `dist.integrity` 等于上一步记录的 SHA512。若此时尚无 `latest`，仅供预发布测试的客户端应使用 `ima-link@next`。手动首发没有 GitHub OIDC 来源证明。若命令超时，先做下文的只读核对。首次手动上传后不要再给该版本推发布标签。

### 4. 保护标签并绑定 Trusted Publishing

先准备好下一个版本，再建立绑定。**新绑定须在两天内首次成功发布**，超时需删除失效绑定并重新创建。

1. 在 GitHub Settings → Rules → Rulesets 创建活动的标签规则，目标为 `v*`，限制创建、更新和删除。仅将获准发版的维护者或发布团队加入创建规则的绕过名单，单独禁止移动和删除。保护 `main`，要求 PR 审查和 CI，尤其审查工作流及 `scripts/release*.mjs`。
2. 在 Settings → Environments 创建 `npm`。部署仅允许选定的标签模式 `v*`，不要放行分支。按团队需要设置审批人。确认 `.github/workflows/publish.yml` 已在默认分支。
3. 在 npm 包 Settings → Trusted publishing 选择 GitHub Actions，按下表填写。**明确勾选允许直接 `npm publish`**，仅允许 staged publishing 无法运行此工作流。无需授予单独的 dist-tag 管理权限。

| npm 字段 | 值 |
| --- | --- |
| Organization or user / Owner | `LeenixP` |
| Repository | `ima-link` |
| Workflow filename | `publish.yml`，仅文件名 |
| Environment name | `npm`，大小写完全一致 |

也可以用 npm CLI v12 配置绑定，等效命令为 `npm trust github ima-link --repo LeenixP/ima-link --file publish.yml --env npm --allow-publish`。验证绑定后建议在 npm Publishing access 要求双重验证并禁用传统发布令牌。

## 日常发版

以下以新稳定版 `0.1.0` 为例。在准备发版的工作分支更新版本和锁文件，编辑 `CHANGELOG.md` 并检查差异。客户端示例统一跟随 `ima-link@latest`，无需逐版替换。制品验收和发布后复验仍使用本次的确切版本。

```bash
npm version 0.1.0 --no-git-tag-version --ignore-scripts
npm run verify
git diff -- package.json package-lock.json CHANGELOG.md
```

经审查合入 `main` 并确认目标 SHA 的 CI 全绿后，在干净检出中核对版本。只发一个新标签，等这次发布结束再发下一个版本。最后一行会触发真实发布。

```bash
set -euo pipefail
git fetch origin main --tags
SHA=$(git rev-parse refs/remotes/origin/main)
test "$(git rev-parse HEAD)" = "$SHA"
test -z "$(git status --porcelain)"
test "$(node -p 'require("./package.json").version')" = "0.1.0"
gh run list --repo LeenixP/ima-link --workflow ci.yml --branch main --event push --commit "$SHA"
git tag v0.1.0 "$SHA"
git push origin refs/tags/v0.1.0
```

在 [发布工作流](https://github.com/LeenixP/ima-link/actions/workflows/publish.yml) 按标签和 SHA 观察四个作业。工作流串行发布，不取消正在运行的版本。标签必须是 `v` 加包内规范 SemVer。稳定版使用 `latest`，预发布版如 `v0.2.0-rc.1` 使用 `next`。npm 会规范化掉 `+build`，本项目拒绝这种版本。

同一渠道的新版本必须按 SemVer 严格递增。例如 `next` 指向 rc.2 时，不能发布同一基础版本的 rc.1，rc.9 则可升到 rc.10。已有包可首次建立缺少的渠道。遇到无效标签指向或登记信息不一致时停止，先只读检查 registry。同版本同摘要不会重复上传，摘要冲突直接拒绝。

1. `ci` 复用 `ci.yml`，完成矩阵、构建、安装和 dry-run，上传 `ima-link-<完整 SHA>`。
2. `verify` 无发布权，检查新标签、目标仓库 ID、`origin/main` 祖先关系、同次运行的制品名、SHA256、包内清单、许可和 registry 状态。
3. 仅 `publish` 使用 GitHub 托管 runner 的 `contents: read` 和 `id-token: write`。按 CI 输出的制品 ID 重新下载并校验同一 tgz，复查标签和远端版本，只提交一次。无仓库依赖安装、重建、生命周期脚本或长期令牌。保留公共仓库和公共包的自动 provenance。
4. `smoke` 无发布权。复核 registry 的版本、完整性、下载地址、标签和证明，再在空目录安装精确版本和生产依赖。用 `npm audit signatures` 验签，核对证明中的工作流、提交及 tgz，运行安装后的 `--version` 和无凭证 `doctor`。

npm 官方 OIDC 下限为 Node 22.14.0 和 npm 11.5.1。本流程选用 Node 24 LTS，额外要求 npm ≥11.12.1 用于读取验签结果。作业打印并检查实际版本，使用 Node 发行版自带的 npm，关闭自动缓存。

## 失败后先只读核对

在仓库根目录执行，按实际版本替换 `VERSION`。将完整性与验收日志的 `sha512-…` 比较，查看对应标签及 npm 来源证明。

```bash
VERSION=0.1.0
npm view "ima-link@$VERSION" version dist.integrity dist.tarball dist.attestations dist-tags --registry=https://registry.npmjs.org/ --json
gh run list --repo LeenixP/ima-link --workflow publish.yml --event push --commit "$SHA"
```

- **OIDC 失败或配置过期**。检查仓库可见性、所有绑定字段、直接发布权限、Environment 规则及 npm 版本。失效或填错时删除旧绑定并重建。确认远端仍无该版本后，才可从原运行重试失败作业。
- **网络错误或超时**。发布脚本仅重查 registry，禁止盲目重发。若结果仍不明，等服务恢复再查询。已有版本且完整性相同时跳过上传，仍需通过标签和证明检查。完整性不同立即停止，调查来源，禁止覆盖、删包重用或移动标签。
- **降级、标签错位、证明缺失或安装失败**。不要回退 `latest` 或 `next`。先判断是否已有更新发布，检查 npm 包页面、验签输出和运行 SHA。传播延迟或只读检查暂时失败可仅重跑失败作业。已发布内容有问题时保留证据，修复后以新补丁版（如 `0.1.1`）重新审查并发新标签。

## 核验依据

2026-12-28 核对了 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)、[npm trust v12](https://docs.npmjs.com/cli/v12/commands/npm-trust/)、[npm publish v11](https://docs.npmjs.com/cli/v11/commands/npm-publish/)、[npm audit signatures](https://docs.npmjs.com/cli/v11/commands/npm-audit/) 和 [Node LTS](https://nodejs.org/en/about/previous-releases)。工作流固定到官方已验证提交 [checkout v7.0.1](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1)、[setup-node v7.2.0](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce) 和 [download-artifact v8.0.2](https://github.com/actions/download-artifact/commit/9000827ccba6bdab643e8b6fd33ac0654aef8333)。更新前应重新核对发布标签、完整 SHA 和输入参数。
