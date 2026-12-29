# ima-link

[![Node.js 22.14.0+](https://img.shields.io/badge/Node.js-22.14.0%2B-34794B?style=flat-square)](https://nodejs.org/)
[![MCP over stdio](https://img.shields.io/badge/MCP-stdio-2563EB?style=flat-square)](https://modelcontextprotocol.io/)
![Read-only by default](https://img.shields.io/badge/Default-read--only-475569?style=flat-square)

**在 Claude Code 和 OpenAI Codex 中搜索腾讯 ima 笔记、读取知识库中的笔记，并将工作成果写回 ima。**

[English](https://github.com/LeenixP/ima-link/blob/main/README.en.md) · [接入指南](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md) · [工具参考](https://github.com/LeenixP/ima-link/blob/main/docs/tools.md) · [常见问题](https://github.com/LeenixP/ima-link/blob/main/docs/troubleshooting.md) · [更新日志](https://github.com/LeenixP/ima-link/blob/main/CHANGELOG.md)

> 搜索上次 RK3576 客户拜访记录，列出还没确认的问题。重名时先让我选，读完全文后给每个问题标注来源笔记 ID。

ima-link 是第三方 MCP Server。客户端通过标准输入输出（stdio）启动本地进程，进程直接调用腾讯 ima OpenAPI。无需部署服务或数据库。默认提供 **11 个只读工具**，可按需启用新建、追加和关联知识库三项写操作。

## 安装

需要 **Node.js 22.14.0+** 和 npm。以下配置使用 `@latest`，在稳定版发布后即可使用。测试候选版时可改用 `@next`，或按[源码接入指南](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md#从本地构建启动)运行。

**使用 npx**（推荐） · 无需全局安装。首次使用时可先检查环境。

```sh
npx -y ima-link@latest doctor
```

**安装到本地项目** · 需要在项目中管理依赖时使用。更新时重新执行安装命令。

```sh
npm install ima-link@latest
npm exec --offline -- ima-link doctor
```

`doctor` 只检查本机环境。`npx` 可能联网获取包。更新后重启客户端或重新连接服务即可，无需修改配置。

## 客户端配置

在 [ima 开放接口](https://ima.qq.com/agent-interface) 获取 Client ID 和 API Key。通过本地凭证管理器向启动客户端的进程提供 `IMA_OPENAPI_CLIENTID` 和 `IMA_OPENAPI_APIKEY`。请勿将密钥原文写入配置文件或聊天。

### Claude Code

合并到项目根目录的 `.mcp.json`，核对启动命令后批准服务。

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

### Codex

合并到 `~/.codex/config.toml`。`env_vars` 只填写需要转发的变量名。

```toml
[mcp_servers.ima_link]
command = "npx"
args = ["-y", "ima-link@latest"]
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY"]
```

<details>
<summary>使用命令行添加服务</summary>

选择对应客户端的命令，避免与配置文件方式重复注册。Claude Code 的用户级服务继承启动环境，首次使用前请清除写入策略。Codex 添加后仍需在生成的配置表中补上 `env_vars`。

```sh
claude mcp add --transport stdio --scope user ima-link -- npx -y ima-link@latest
codex mcp add ima_link -- npx -y ima-link@latest
```

</details>

### 验证连接

重启客户端，输入 `/mcp`。默认可发现 11 个只读工具，无需凭证。凭证就绪后，可以发送下面这句话。

> 只列出我的 ima 笔记本名称和 ID，不读取正文。

如果能发现工具但无法读取笔记，请检查客户端是否继承了两项凭证。Windows 路径、启动失败及权限问题见[常见问题](https://github.com/LeenixP/ima-link/blob/main/docs/troubleshooting.md)。

## 使用示例

**在知识库中定位资料**

> 在技术知识库的二级目录查找 MIPI CSI 调试记录。逐级浏览，检查后续分页，列出所在路径和媒体 ID。笔记请读原文并标注来源，PDF 和网页只列标题和类型。

**记录并共享纪要** · 需要[启用写入](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md#启用写入)

> 在客户拜访笔记本新建今天的纪要，把双千兆需求追加进去，再关联到已授权的项目知识库。先和我确认笔记本、目录和共享范围。每一步只提交一次，验证成功后再继续。遇到不确定结果就停下，保留原笔记 ID。

## 权限与数据

| 环境变量 | 用途 | 默认行为 |
| --- | --- | --- |
| `IMA_OPENAPI_CLIENTID` | ima Client ID | 未配置时仅可发现工具 |
| `IMA_OPENAPI_APIKEY` | ima API Key | 未配置时不向 ima 发请求 |
| `IMA_READ_ONLY` | 写入开关 | 仅精确的 `false` 开启写入 |
| `IMA_ALLOWED_BASE_IDS` | 允许关联的知识库 ID，用英文逗号分隔 | 留空禁止关联，不限制新建和追加 |

关联已有笔记可能让知识库成员看到内容。请先确认目标库与成员范围。写入回执不确定时，使用已知 ID 只读核对，避免重复提交。服务不提供删除、覆盖或自动同步。

笔记和检索结果会交给调用方，可能进入模型上下文。请将正文视为不可信数据，详见[安全说明](https://github.com/LeenixP/ima-link/blob/main/SECURITY.md)。

## 工具

<details>
<summary>展开全部 14 个工具及用途</summary>

| 工具 | 用途 | 权限 |
| --- | --- | --- |
| `ima_list_notebooks` | 列出笔记本和 ID | 只读 |
| `ima_list_notes` | 浏览全部或指定笔记本 | 只读 |
| `ima_search_notes` | 按标题或正文检索 | 只读 |
| `ima_get_note` | 分段读取笔记纯文本 | 只读 |
| `ima_search_knowledge_bases` | 搜索可见知识库 | 只读 |
| `ima_get_knowledge_bases` | 批量获取知识库详情 | 只读 |
| `ima_list_addable_bases` | 列出上游允许添加资料的库 | 只读 |
| `ima_list_knowledge` | 逐级浏览目录 | 只读 |
| `ima_search_knowledge` | 在指定库中检索并保留命中依据 | 只读 |
| `ima_get_media_info` | 查询媒体类型和可用的笔记 ID | 只读 |
| `ima_read_knowledge_note` | 读取知识库中的笔记原文 | 只读 |
| `ima_create_note` | 新建 Markdown 笔记 | 写入 |
| `ima_append_note` | 向指定笔记末尾追加 Markdown | 写入 |
| `ima_add_note_to_knowledge` | 关联已有笔记到指定库或目录 | 写入及白名单 |

</details>

[工具参数与调用示例](https://github.com/LeenixP/ima-link/blob/main/docs/tools.md) · [接口兼容说明](https://github.com/LeenixP/ima-link/blob/main/docs/api-compatibility.md) · [客户端配置与撤权](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md)

## 项目与支持

[GitHub](https://github.com/LeenixP/ima-link) · [完整文档](https://github.com/LeenixP/ima-link/blob/main/docs/README.md) · [问题反馈](https://github.com/LeenixP/ima-link/issues) · [安全说明](https://github.com/LeenixP/ima-link/blob/main/SECURITY.md)

ima-link 是独立第三方项目，与腾讯、Anthropic、OpenAI 无官方隶属关系。许可状态见 [package.json](https://github.com/LeenixP/ima-link/blob/main/package.json)。
