# 常见问题

[文档首页](README.md) / 常见问题

先定位故障发生在哪一步。服务能启动、客户端能列出工具、ima 允许读取资料，是三项不同的检查。

## 客户端里找不到服务

1. 执行 `node --version`，确认版本至少为 22.14.0。
2. 源码方式在仓库根目录运行 `npm run build` 和 `node dist/cli.js doctor`。不带参数启动后，服务会等待 stdio 消息，终端没有欢迎语属于正常情况。
3. 用 `node -p "process.execPath"` 找到 Node 绝对路径。把它填入 `command`，编译后的 `dist/cli.js` 绝对路径作为 `args` 中的单个元素。Windows 路径可使用正斜杠。
4. 重启客户端并检查 `/mcp`。Claude Code 项目配置需要批准。Codex 要在正确的 `config.toml` 中配置 `env_vars`。

若 `npx` 报找不到版本，请检查 `latest` 标签是否存在。只有 `next` 时，需明确选择预发布渠道。参阅[获取更新](clients.md#获取更新)。未发布或网络不可用时使用[本地入口](clients.md#从本地构建启动)。

## 看到了工具，但读取失败

| 错误 | 建议操作 |
| --- | --- |
| `NOT_CONFIGURED` | 检查启动进程是否同时拿到两项凭证。空值和未展开的占位符均无效 |
| `AUTH_FAILED` | 检查 Client ID 和 API Key 是否匹配、已撤销或过期 |
| `PERMISSION_DENIED` | 用有权限的账号核对资料可见性。能看到知识库不代表能读取其中所有笔记 |
| `UNSUPPORTED_MEDIA` | 仅笔记可以读取正文。其他媒体请在 ima 客户端打开 |
| `IDENTITY_CONFLICT` | 回显的 ID 不匹配。停止处理，重新查询原始目标 |
| `INVALID_CURSOR` / `PAGE_LIMIT` | 从首屏重新定位，缩小查询范围。不要自行拼接游标 |
| `OFFSET_RANGE` | 笔记可能已编辑，从偏移量 0 重读 |
| `RATE_LIMITED` / `BUSY` | 减少并发，稍后再查 |
| `TIMEOUT` / `NETWORK` / `UPSTREAM_UNAVAILABLE` | 检查网络及上游状态。读取在预算内最多重试一次 |
| `RESPONSE_TOO_LARGE` | 缩小列表范围。正文分段发生在本地，调小 `max_chars` 无法绕过上游单次响应大小限制 |

`doctor` 不联网。即使 `configured=true`，也不能证明凭证通过了上游验证。请勿在工单中粘贴环境变量值。

## 搜索结果不完整

- 笔记默认搜标题。检索正文时使用 `field: "content"`。
- 库内检索只返回命中条目时，`pagination: "not_provided"` 表示上游没有提供翻页信息。不要编造游标，可改为逐级列出目录。
- 长文按 `next_offset` 续读，直到 `is_end=true`。仅消费文本的客户端需解析整页 JSON。详见[续读示例](tools.md#续读正文)。

## 没有写工具或关联被拒绝

默认只开放 11 个只读工具。确认客户端实际转发了 `IMA_READ_ONLY=false`。Claude Code 项目只读模板显式设置了 `true`，仅修改父进程变量不会生效。

`BASE_NOT_ALLOWED` 时依次核对本地白名单、`ima_list_addable_bases`、库详情及目录路径。白名单只管理关联权限。恢复只读请按[撤销权限](clients.md#撤销权限)操作。

## 写入后没有收到明确结果

**不要重复点击或让模型自动重试。** 回执中断时操作可能已经生效。按[写入结果](tools.md#处理写入结果)中的状态及恢复提示，只读核对原笔记 ID、正文增量或目标媒体。没有笔记 ID 时先按标题搜索。

仍可复现时，请在 [GitHub Issues](https://github.com/LeenixP/ima-link/issues) 提供系统、Node.js 与客户端版本、错误码及最小合成示例。涉及凭证或隐私的问题请按[安全说明](../SECURITY.md)处理。
