# 开发指南

[文档首页](README.md) / 开发指南

使用 Node.js 22.14.0 或更高版本、npm 和 Git。以下命令从仓库根目录运行。开发测试使用合成数据，无需配置个人 ima 凭证。

## 构建与验证

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js --version
node dist/cli.js doctor
```

修改 TypeScript 后先重新构建。测试从 `dist` 加载代码。提交前执行完整验收。

```sh
npm run verify
git diff --check
```

| 命令 | 检查内容 |
| --- | --- |
| `npm run lint` | Biome 规则 |
| `npm run typecheck` | TypeScript 严格类型检查 |
| `npm test` | 合成接口、写入证据、发行判断和两代 stdio 协议 |
| `npm run check:docs` | 工具表、示例配置、命令、版本和文档链接 |
| `npm run check:pack` | 打包、摘要、包内文件、离线发布演练及仓库外安装 |

打包需要从 npm 下载生产依赖。`artifacts/` 中的 tgz 和 `SHA256SUMS` 只有在验收成功后才会写入。离线发布演练仅操作本地文件。正式发行请按[发行手册](releasing.md)执行。

## 源码导航

| 入口 | 职责 |
| --- | --- |
| [cli.ts](../src/cli.ts) · [stdio.ts](../src/stdio.ts) | CLI、传输与协议版本检查 |
| [server.ts](../src/server.ts) · [fields.ts](../src/fields.ts) | 注册工具、校验参数、处理分页与结果 |
| [config.ts](../src/config.ts) · [http.ts](../src/http.ts) | 读取环境、脱敏、限制目标地址和请求预算 |
| [notes.ts](../src/notes.ts) · [knowledge.ts](../src/knowledge.ts) | 投影上游字段，查询笔记、目录和媒体 |
| [writes.ts](../src/writes.ts) | 写入授权、提交和回读核验 |
| [structure.ts](../src/structure.ts) · [sanitize.ts](../src/sanitize.ts) | JSON 节点、原文分段、速记证据与敏感字段清理 |
| [formats.ts](../src/formats.ts) · [preflight.ts](../src/preflight.ts) | 注册表、文件签名、容器和音频预检 |
| [target.ts](../src/target.ts) · [upload.ts](../src/upload.ts) · [cos.ts](../src/cos.ts) | 目标核验、COS 传输及关联 |
| [files.ts](../src/files.ts) · [network.ts](../src/network.ts) · [download.ts](../src/download.ts) | 本机与网络边界、媒体读取、保存 |
| [imports.ts](../src/imports.ts) · [rich.ts](../src/rich.ts) · [retrieval.ts](../src/retrieval.ts) | URL 导入、图文写入与组合查询 |

[生成独立样本](../scripts/live-fixtures/README.md)后可运行 `npm run test:fixtures`，用真实文件和合成网络检查传输。真实账号测试入口与公共 CI 隔离，见[单独流程](live.md)。

## 修改接口时

1. 在[测试夹具](../test/fixture.mjs)中使用合成 fetch，先为失败场景和正常行为编写对照。禁止在默认测试或 CI 中访问真实账号。
2. 对照[接口兼容说明](api-compatibility.md)核实字段。保持稳定 ID 为字符串。断言实际请求次数，特别是写操作被拒绝及结果未知的情况。
3. 检查工具发现、参数说明、读写标注和错误响应。更新[工具参考](tools.md)、配置模板及[变更记录](../CHANGELOG.md)。
4. 检查 [CI](../.github/workflows/ci.yml) 中的 Ubuntu 24.04（Node 22.14.0）和 Windows Server 2025（Node 26）作业。候选制品由 Ubuntu 24.04（Node 24）构建。涉及包内容时，下载对应提交的候选制品独立复验。
