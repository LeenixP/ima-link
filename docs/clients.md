# 客户端接入

[文档首页](README.md) / 客户端接入

ima-link 由客户端通过 stdio 启动。每个客户端只注册一次。需要逐项目控制访问时，优先采用下方只读配置。

| 选择 | 适用场景 |
| --- | --- |
| [通过 npm 启动](#通过-npm-启动) | 推荐。每次启动时按 `latest` 解析最新稳定版 |
| [本地构建](#从本地构建启动) | 预发布测试、开发调试或客户端找不到 npx |
| [验证连接](#验证连接) | 区分客户端注册、工具发现和 ima 鉴权 |
| [启用写入](#启用写入) · [撤销权限](#撤销权限) | 允许新建、追加或将已有笔记关联到指定知识库 |

## 准备凭证

从 [ima 开放接口](https://ima.qq.com/agent-interface) 获取两项凭证。使用本地凭证管理器向**启动客户端的进程**注入环境变量，避免把值写入命令历史、聊天或项目文件。

| 变量 | 作用 |
| --- | --- |
| `IMA_OPENAPI_CLIENTID` | 标识 ima OpenAPI 客户端 |
| `IMA_OPENAPI_APIKEY` | 授权 ima OpenAPI 请求 |

无凭证也能检查服务是否启动。工具调用会返回 `NOT_CONFIGURED`。桌面应用可能没有继承终端环境，更新变量后请完全退出再启动。

## 通过 npm 启动

使用 `ima-link@latest` 追踪最新稳定版。初次使用前可查询版本和来源，仓库不匹配时不要运行。

```sh
npm view ima-link@latest version repository.url --registry=https://registry.npmjs.org/
```

预期仓库为 `https://github.com/LeenixP/ima-link.git`。选择下面的配置文件或命令注册方式之一。切换启动方式时替换已有条目，避免同时启动两个进程。

**Claude Code · .mcp.json**

```json
{
  "mcpServers": {
    "ima-link": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "ima-link@latest"],
      "env": {
        "IMA_OPENAPI_CLIENTID": "${IMA_OPENAPI_CLIENTID}",
        "IMA_OPENAPI_APIKEY": "${IMA_OPENAPI_APIKEY}",
        "IMA_READ_ONLY": "true"
      }
    }
  }
}
```

**Codex · config.toml**

```toml
[mcp_servers.ima_link]
command = "npx"
args = ["-y", "ima-link@latest"]
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY"]
```

**通过命令注册**

```sh
claude mcp add --transport stdio --scope user ima-link -- npx -y ima-link@latest
codex mcp add ima_link -- npx -y ima-link@latest
```

Codex 仍需在生成的表中补充 `env_vars`。如果 Windows 无法启动 `npx` 脚本，请使用 Node 和编译入口的绝对路径。

### 获取更新

重启客户端或重新连接 MCP 服务，让 `npx` 重新解析 `latest`。已经启动的进程不会热更新。若要立即检查缓存是否过期，可在下一次启动前执行以下命令。

```sh
npx --prefer-online -y ima-link@latest --version
```

仅发布到 `next` 的候选版本不会自动进入 `latest`。需要测试候选版时，将启动参数中的 `ima-link@latest` 改为 `ima-link@next`，验证结束后切回稳定渠道。

## 从本地构建启动

在已检出的仓库根目录使用 Node.js >=22.14.0 和 npm。

```sh
npm ci
npm run build
node dist/cli.js doctor
node -p "process.execPath"
node -p "require('node:path').resolve('dist/cli.js')"
```

最后两行分别显示 Node 和服务入口的绝对路径。下面的 `args` 应只有一个完整路径。Windows 可用 `"C:/Work Files/ima-link/dist/cli.js"`，避免反斜杠转义。如果客户端找不到 `node`，将 `command` 改为 Node 的绝对路径。

### Claude Code

将[只读模板](../examples/claude.mcp.json)合并到使用该服务的项目根目录 `.mcp.json`，再替换入口路径。首次运行时检查并批准项目配置。

```json
{
  "mcpServers": {
    "ima-link": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/ima-link/dist/cli.js"],
      "env": {
        "IMA_OPENAPI_CLIENTID": "${IMA_OPENAPI_CLIENTID}",
        "IMA_OPENAPI_APIKEY": "${IMA_OPENAPI_APIKEY}",
        "IMA_READ_ONLY": "true"
      }
    }
  }
}
```

模板显式固定只读。项目配置中的变量引用由 Claude Code 展开。需要对所有项目生效时，可改用下方 `--scope user` 命令。省略 `--scope` 时默认使用当前用户的本项目配置 `local`。同名服务按 `local`、`project`、`user` 的顺序选择。

### Codex

将[只读模板](../examples/codex.config.toml)合并到 `~/.codex/config.toml` 并替换入口路径。Windows 默认路径为 `$HOME\.codex\config.toml`，设置了 `CODEX_HOME` 时使用该目录中的配置。

```toml
[mcp_servers.ima_link]
command = "node"
args = ["/absolute/path/to/ima-link/dist/cli.js"]
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY"]
```

`env_vars` 只列变量名。不要在 TOML 的 `env` 中填写占位符，也不要向 `--env` 传入密钥。如果已经用命令添加过服务，只需在原表中补充 `env_vars`。

### 使用命令注册

这是手动编辑配置的替代方式。运行前确保启动环境未设置写入策略。Claude Code 用户级配置会继承启动环境，Codex 注册后仍须补上上面的 `env_vars`。

**macOS / Linux**

```sh
claude mcp add --transport stdio --scope user ima-link -- node "$PWD/dist/cli.js"
codex mcp add ima_link -- node "$PWD/dist/cli.js"
```

**Windows PowerShell**

```powershell
$entry = (Resolve-Path -LiteralPath '.\dist\cli.js').Path
claude mcp add --transport stdio --scope user ima-link -- node "$entry"
codex mcp add ima_link -- node "$entry"
```

## 验证连接

保存配置后重启客户端。在项目目录执行所用客户端的检查命令。

| 检查项 | Claude Code | Codex |
| --- | --- | --- |
| 核对注册信息 | `claude mcp get ima-link` | `codex mcp get ima_link` |
| 列出服务 | `claude mcp list` | `codex mcp list` |
| 检查工具发现 | 在会话输入 `/mcp` | 在新会话输入 `/mcp` |

Claude Code 显示 `Pending approval` 时需先批准项目配置。Codex 的 `get` 和 `list` 可以确认注册信息，stdio 下的 `Auth: Unsupported` 表示服务不使用 MCP OAuth。请在会话中确认能看到 `ima_list_notebooks` 等 21 个默认只读工具。

只有准备好让客户端接收笔记本信息后，才请求一次“列出我的笔记本名称和 ID”。若失败，按[排错指南](troubleshooting.md)检查。

## 启用写入

1. 在目标客户端的启动环境中设置 `IMA_READ_ONLY=false`。只有小写字符串 `false` 生效。
2. 如需关联知识库，另设 `IMA_ALLOWED_BASE_IDS` 为目标库 ID，多个值用英文逗号分隔。留空时仍可新建和追加，无法挂库。通过 `ima_list_addable_bases` 查看上游权限，再确认哪些库可共享。
3. 确认客户端转发策略变量，重启后用 `ima_get_capabilities` 核对。仅开启写入时 28 个工具，额外配置上传、下载目录并允许远程访问后共 34 个。另启用管理和建库权限后共 43 个。

**Claude Code** 用户级命令继承启动环境。使用项目配置时，在已有 `env` 中替换只读开关并增加白名单引用，保留凭证引用。

```json
{
  "IMA_READ_ONLY": "${IMA_READ_ONLY:-true}",
  "IMA_ALLOWED_BASE_IDS": "${IMA_ALLOWED_BASE_IDS:-}"
}
```

**Codex** 在现有表中替换 `env_vars` 行。

```toml
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY", "IMA_READ_ONLY", "IMA_ALLOWED_BASE_IDS"]
```

挂库可能让其他成员读取笔记。请在客户端逐次确认写操作，并了解[如何核对写入结果](tools.md#处理写入结果)。

更多权限和 Windows、Linux 目录示例见[文件与图文指南](media.md)。通过 `IMA_TOOLS` 传入允许注册的工具名列表只会缩小可见范围。例如只转发 `ima_list_notebooks,ima_list_notes`，只开放两个入口。工具筛选不限制组合工具内部调用的读取端点。

管理扩展需单独转发 `IMA_ENABLE_MANAGEMENT`，新建个人库还需转发 `IMA_ALLOW_CREATE_BASE`。建议同时开启 `IMA_PRIVATE_BASE_ONLY=true`，挂库时复核单人自建个人库。详见[管理指南](management.md)。

## 撤销权限

**恢复只读**时清除两项写入策略变量，清除管理、建库、目录、远程访问与原件读取变量，恢复只读模板，重启并确认默认 21 个工具。仅清空白名单不会关闭新建或追加。

**移除服务**时只执行匹配当前注册方式的一行，也可以直接删除相应的配置条目。

```sh
claude mcp remove --scope user ima-link
claude mcp remove --scope project ima-link
codex mcp remove ima_link
```

停止转发凭证并重启客户端。若曾泄露密钥，请在 ima 端撤销或轮换。

## 兼容性

参考 [Claude Code MCP](https://code.claude.com/docs/en/mcp)、[Codex MCP](https://developers.openai.com/codex/mcp/)、[Codex App Server](https://developers.openai.com/codex/app-server/)。

第一轮 Windows 隔离验收覆盖 21 个默认、34 个非管理工具和限定 2 个入口。第二轮使用 Codex CLI 0.178.0 的 App Server 和 Claude Code 2.1.317 的 MCP 工具钩子，在合成上游下执行了各 13 项直接调用，包括搜索、正文、图文、文件与拒绝场景。真实腾讯业务通过独立的 MCP SDK 客户端执行。未验证自然语言模型自行选工具的行为。
