# 在 Claude Code 和 Codex 中使用 ima-link

两款客户端都能通过 stdio 在本机启动 ima-link。先用本地构建验证工具发现，再决定是否提供 ima 凭证。每个客户端只选一种配置方式，避免重复注册。

## 1. 准备本地入口

在可信的仓库根目录使用 Node.js >=22.14.0 和 npm。已有最新构建可以跳过前两条命令。

```sh
npm ci
npm run build
node dist/cli.js doctor
node -p "process.execPath"
```

`doctor` 只检查当前进程的环境，不联网。没有凭证时 `configured` 为 `false`，仍可发现 11 个只读工具。最后一条命令输出 Node 的绝对路径，供客户端找不到 `node` 时使用。

需要读取 ima 数据时，通过本机的凭证管理器向**启动客户端的进程**注入 `IMA_OPENAPI_CLIENTID` 和 `IMA_OPENAPI_APIKEY`。不要把值写进仓库、命令行、聊天或配置文件。桌面应用可能没有继承终端环境，修改变量后需完全退出，在新的环境中重新启动。

## 2. 注册客户端

### 从命令行添加

在仓库根目录，按所用客户端选一条。Claude Code 的用户级服务继承启动环境，首次接入前请清除 `IMA_READ_ONLY` 和 `IMA_ALLOWED_BASE_IDS`。Codex 添加后还要按下文补上 `env_vars`。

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

`--` 后面是服务进程的命令和参数。路径含空格时，命令行用引号包住整个路径。若 PowerShell 选中了脚本包装器，可直接使用已安装的 `.exe` 或 `.cmd`，也可按下文配置文件。

### Claude Code

- `--scope user` 对当前用户的所有项目生效，默认写入 `~/.claude.json`。省略 `--scope` 时为 `local`，仅当前用户在当前项目使用。
- 如需项目配置，将 [Claude Code 模板](../examples/claude.mcp.json) 的 `mcpServers` 条目合并到**使用服务的项目根目录**的 `.mcp.json`，替换入口绝对路径。首次在项目中启动 `claude` 时，先核对命令和路径，再批准该服务。不要用模板覆盖其他服务。
- 同名服务按 `local`、`project`、`user` 的顺序取第一项。项目模板固定只读，即使父进程设了开写变量也不会开启写入。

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

### Codex

将 [Codex 模板](../examples/codex.config.toml) 合并到 `~/.codex/config.toml`。Windows 默认位置是 `$HOME\.codex\config.toml`，设置了 `CODEX_HOME` 时使用该目录下的 `config.toml`。如果已运行 `codex mcp add`，只在生成的表中补上 `env_vars`，保留实际路径，不要重复声明表。

```toml
[mcp_servers.ima_link]
command = "node"
args = ["/absolute/path/to/ima-link/dist/cli.js"]
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY"]
```

`env_vars` 列出需要从本地环境转发的变量名。不要用 `--env` 传入密钥，也不要把 Claude Code 的变量占位符放进 TOML 的 `env`，占位符可能会被当作普通字符串传给服务。

两份配置中的 `args` 都把整个入口路径写成一个数组元素。例如 Windows 可用 `"C:/Work Files/ima-link/dist/cli.js"`，`command` 可用 `"C:/Program Files/nodejs/node.exe"`。使用正斜杠可避免反斜杠转义。

## 3. 检查连接

保存配置后重启客户端，在项目目录执行相应命令。

```sh
claude mcp get ima-link
claude mcp list
codex mcp get ima_link
codex mcp list
```

- **Claude Code** 应显示 `Connected`。若显示 `Pending approval`，在项目中启动 `claude` 并检查批准提示。未设置凭证时，项目模板可能同时提示缺少环境变量。
- **Codex** 的 `get` 和 `list` 用于核对配置和启用状态。打开新的 Codex CLI 会话，输入 `/mcp` 查看实际可用的服务和工具。stdio 的 `Auth: Unsupported` 表示这里不用 MCP OAuth 登录。
- 两款客户端都可用 `/mcp` 检查 `ima_search_notes` 等工具。连接成功只能说明本地服务可用。缺少有效凭证时，工具调用会返回配置提示。若启动失败，先核对 `dist/cli.js` 是否存在，再改用 Node 和入口的绝对路径。

## 开写与撤权

只有 `IMA_READ_ONLY` 精确为字符串 `false` 才会新增 `ima_create_note`、`ima_append_note` 和 `ima_add_note_to_knowledge`，共 14 个工具。`IMA_ALLOWED_BASE_IDS` 只控制把已有笔记关联到知识库的权限。使用英文逗号分隔明确授权的知识库 ID，留空即禁止关联。关联仍须通过上游权限和目录检查，操作前请确认共享范围。

1. 仅在需要写入的客户端进程环境中设置上述策略。Claude Code 用户级命令可直接继承。使用项目模板时，在 `env` 中将 `IMA_READ_ONLY` 的值改为 `"${IMA_READ_ONLY:-true}"`，并添加 `"IMA_ALLOWED_BASE_IDS": "${IMA_ALLOWED_BASE_IDS:-}"`。
2. Codex 开写时将原表中的 `env_vars` 行替换为下行。保存后重启相应客户端，用 `/mcp` 检查新增工具。

```toml
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY", "IMA_READ_ONLY", "IMA_ALLOWED_BASE_IDS"]
```

**撤销写权限**时，清除启动环境的两项策略变量，恢复只读模板并重启，确认只剩 11 个工具。只清空知识库白名单仍允许新建和追加。

**完全移除**时，删除对应配置条目或运行匹配作用域的命令，停止向客户端注入凭证并重启。若密钥曾泄露，还需在 ima 端撤销或轮换。

```sh
claude mcp remove --scope user ima-link
claude mcp remove --scope project ima-link
codex mcp remove ima_link
```

## 发布后使用 npx

**仅在维护者确认 `ima-link@0.1.0-rc.1` 已正式发布且来源可信后才执行。** 这是候选版本示例。发布前使用上面的本地入口。已有同名服务时先移除旧条目，Codex 重新添加后仍需补上 `env_vars`。

```sh
claude mcp add --transport stdio --scope user ima-link -- npx -y ima-link@0.1.0-rc.1
codex mcp add ima_link -- npx -y ima-link@0.1.0-rc.1
```

若客户端找不到 `npx`、Windows 无法直接启动命令脚本或无法下载包，改回本地构建，把 `command` 设为 Node 可执行文件的绝对路径，`args` 仅保留 `dist/cli.js` 的绝对路径。

## 核验范围

官方参考：[Claude Code MCP](https://code.claude.com/docs/en/mcp)、[Codex MCP](https://developers.openai.com/codex/mcp/)、[Codex App Server](https://developers.openai.com/codex/app-server/)。

在 Windows、Node.js 24.15.0、隔离配置下，以本地 `dist/cli.js` 验证 Claude Code 2.1.317 和 Codex CLI 0.180.0-alpha.5.1 的添加、查询、移除及工具发现。Claude Code 通过连接检查观察 `tools/list`，Codex 通过本地 App Server 的 `mcpServerStatus/list` 读取工具清单。两者无凭证时均发现 11 个只读工具，显式开写时均发现 14 个工具。未登录账户、访问真实 ima、执行写入或运行候选 npm 包。macOS 和 Linux 命令未在对应系统实测。
