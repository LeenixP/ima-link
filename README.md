# ima-link

[![Node.js 22.14.0+](https://img.shields.io/badge/Node.js-22.14.0%2B-34794B?style=flat-square)](https://nodejs.org/)
[![MCP over stdio](https://img.shields.io/badge/MCP-stdio-2563EB?style=flat-square)](https://modelcontextprotocol.io/)
![Read-only by default](https://img.shields.io/badge/Default-read--only-475569?style=flat-square)

**在 Claude Code 和 Codex 中检索腾讯 ima、按来源读取笔记和资料，并将图文或文件归档到指定位置。**

[English](https://github.com/LeenixP/ima-link/blob/main/README.en.md) · [接入指南](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md) · [工具参考](https://github.com/LeenixP/ima-link/blob/main/docs/tools.md) · [常见问题](https://github.com/LeenixP/ima-link/blob/main/docs/troubleshooting.md) · [更新日志](https://github.com/LeenixP/ima-link/blob/main/CHANGELOG.md)

> 搜索上次 RK3576 客户拜访记录，列出还没确认的问题。重名时先让我选，读完全文后给每个问题标注来源笔记 ID。

ima-link 是第三方 MCP Server，使用 Node.js 和 stdio，无需另设服务或数据库。默认开放 21 个只读工具。全部开关开启后共 43 个工具，含 24 个只读和 19 个写入工具。

**0.2.0 新增受控文件传输、图文笔记与知识库管理。** 22 种文件已在隔离个人库逐一上传、回读、下载并通过 SHA-256 比对。图文笔记、网页和公众号导入已实测。公众号原文读取可能遇到跳转。手机 AI 速记的完整转写与原生纪要尚未验证。见[真实验收](https://github.com/LeenixP/ima-link/blob/main/docs/acceptance.md)。

腾讯 ima-skills 1.1.11 的 16 条业务路径和 11 条实测扩展路径分开管理。新建笔记本、私人库、目录、标签、改名和同库移动等扩展默认关闭，服务端可能随时调整。见[管理指南](https://github.com/LeenixP/ima-link/blob/main/docs/management.md)。

## 安装

需要 **Node.js 22.14.0+** 和 npm。使用 `@latest` 跟随稳定版，也可以[从源码运行](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md#从本地构建启动)。

**使用 npx**（推荐） · 无需全局安装。首次使用时可先检查环境。

```sh
npx -y ima-link@latest doctor
```

**安装到本地项目** · 需要在项目中管理依赖时使用。更新时重新执行安装命令。

```sh
npm install ima-link@latest
npm exec --offline -- ima-link doctor
```

`doctor` 只检查本机环境。配置凭证后可用 `npx -y ima-link@latest doctor --online` 验证联网和笔记本读取权限。`npx` 可能联网获取包。更新后重启客户端或重新连接服务即可，无需修改配置。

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

重启客户端，输入 `/mcp`。默认可发现 21 个只读工具，无需凭证。凭证就绪后，可以发送下面这句话。

> 只列出我的 ima 笔记本名称和 ID，不读取正文。

如果能发现工具但无法读取笔记，请检查客户端是否继承了两项凭证。Windows 路径、启动失败及权限问题见[常见问题](https://github.com/LeenixP/ima-link/blob/main/docs/troubleshooting.md)。

## 使用示例

**在知识库中定位资料**

> 在技术知识库的二级目录查找 MIPI CSI 调试记录。逐级浏览，检查后续分页，列出所在路径和媒体 ID。笔记请读原文并标注来源，需要原件时仅在授权后下载 PDF 或读取网页 HTML。

**记录并共享纪要** · 需要[启用写入](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md#启用写入)

> 在客户拜访笔记本新建今天的纪要，把双千兆需求追加进去，再关联到已授权的项目知识库。先和我确认笔记本、目录和共享范围。每一步只提交一次，验证成功后再继续。遇到不确定结果就停下，保留原笔记 ID。

**查询会议记录**

> 先在指定笔记本按创建时间查找今天的拜访笔记。分别读取纯文本与 JSON，列出转写和纪要的来源路径与笔记 ID。没有找到逐字稿就明确告诉我。

**归档项目文件**

> 先核对目标知识库和目录，预检指定目录的文档与图片。按文件名查重，跳过重名，逐项回报媒体 ID 和回读状态。

## 权限与数据

| 环境变量 | 用途 | 默认行为 |
| --- | --- | --- |
| `IMA_OPENAPI_CLIENTID` | ima Client ID | 未配置时仅可发现工具 |
| `IMA_OPENAPI_APIKEY` | ima API Key | 未配置时不向 ima 发请求 |
| `IMA_READ_ONLY` | 写入开关 | 仅精确的 `false` 开启写入 |
| `IMA_ALLOWED_BASE_IDS` | 允许写入的知识库 ID，用英文逗号分隔 | 留空禁止写库，不限制新建和追加 |
| `IMA_UPLOAD_ROOT`、`IMA_DOWNLOAD_ROOT` | 独立输入、输出目录，均需开启写入 | 默认禁止本地文件操作 |
| `IMA_ALLOW_REMOTE`、`IMA_ALLOW_MEDIA_READ` | 分别控制公网导入与授权原件读取 | 默认关闭，启用下载目录同时允许读取原件 |
| `IMA_ENABLE_MANAGEMENT` | 开启实测扩展，写入仍需写开关和相应授权 | 默认关闭 |
| `IMA_ALLOW_CREATE_BASE` | 独立的新建个人库权限，需开启管理写入 | 默认关闭 |
| `IMA_PRIVATE_BASE_ONLY` | 写库前检查创建者、单人和私人属性 | 设置为 `true` 开启 |
| `IMA_TOOLS` | 仅注册列出的工具名，英文逗号分隔 | 未设置时按权限注册 |

详见[文件和图文使用指南](https://github.com/LeenixP/ima-link/blob/main/docs/media.md)。

关联已有笔记可能让知识库成员看到内容。请先确认目标库与成员范围。写入回执不确定时，使用已知 ID 只读核对，避免重复提交。服务不提供删除、覆盖或自动同步。

笔记和检索结果会交给调用方，可能进入模型上下文。请将正文视为不可信数据，详见[安全说明](https://github.com/LeenixP/ima-link/blob/main/SECURITY.md)。

## 工具

<details>
<summary>展开全部 43 个工具及用途</summary>

| 工具 | 用途 | 权限 |
| --- | --- | --- |
| `ima_list_notebooks` | 笔记本列表与增量版本 | 只读 |
| `ima_list_notes` | 浏览笔记，支持日期及排序 | 只读 |
| `ima_search_notes` | 按标题或正文搜索笔记 | 只读 |
| `ima_get_note` | 按码点读取纯文本 | 只读 |
| `ima_get_notes` | 批量读取笔记 | 只读 |
| `ima_get_note_structure` | 按路径读取 JSON 内容块或图片 | 只读 |
| `ima_get_recording_evidence` | 对照速记原文和纪要定位词 | 只读 |
| `ima_search_knowledge_bases` | 按关键词查找可见知识库 | 只读 |
| `ima_get_knowledge_bases` | 批量查询知识库 | 只读 |
| `ima_list_addable_bases` | 检查可添加范围 | 只读 |
| `ima_list_knowledge` | 浏览根或子目录 | 只读 |
| `ima_search_knowledge` | 库内检索 | 只读 |
| `ima_get_media_info` | 查询媒体类型和元数据 | 只读 |
| `ima_read_knowledge_note` | 读取库内笔记 | 只读 |
| `ima_create_note` | 新建 Markdown 笔记 | 写 |
| `ima_append_note` | 追加 Markdown | 写 |
| `ima_add_note_to_knowledge` | 将已有笔记关联到指定目录 | 库写 |
| `ima_get_capabilities` | 检查权限开关及可见工具 | 离线 |
| `ima_get_supported_formats` | 列出格式和限额 | 离线 |
| `ima_check_connection` | 验证账号和可选库权限 | 只读 |
| `ima_read_media` | 读取授权原文、图片或单独的摘要字段 | 只读，原件需媒体权限 |
| `ima_download_files` | 批量保存原件 | 写＋输出目录 |
| `ima_export_notes` | 批量导出脱敏笔记 | 写＋输出目录 |
| `ima_validate_file` | 本地文件预检 | 输入目录 |
| `ima_check_duplicates` | 批量文件名查重 | 只读 |
| `ima_upload_files` | 单个或批量上传 | 库写＋输入目录 |
| `ima_import_directory` | 非递归导入本地目录 | 库写＋输入目录 |
| `ima_import_urls` | 批量导入网页、公众号或远程文件 | 库写＋远程 |
| `ima_link_content` | 关联会话或导入自定义标题网页 | 库写，网页默认需远程和管理权限 |
| `ima_create_rich_note` | 新建图文笔记 | 写＋来源权限 |
| `ima_append_rich_note` | 顺序追加图文 | 写＋来源权限 |
| `ima_create_notes` | 批量新建图文或普通笔记 | 写＋来源权限 |
| `ima_search_all` | 联合、跨库、目录内检索或最近更新 | 只读 |
| `ima_get_tree` | 递归浏览目录 | 只读 |
| `ima_create_notebook` | 新建笔记本，精确重名时回查 | 管理写 |
| `ima_create_knowledge_base` | 新建仅本人可见的个人库 | 管理写＋独立建库开关 |
| `ima_create_folder` | 创建一级或嵌套目录 | 私人管理写 |
| `ima_list_tags` | 列出或筛选标签 | 管理读 |
| `ima_manage_tags` | 关联、移除或改名标签 | 私人管理写 |
| `ima_rename_knowledge` | 重命名文件或目录 | 私人管理写 |
| `ima_move_knowledge` | 移动文件至同库已有子目录 | 私人管理写 |
| `ima_search_square` | 查找公开知识库 | 管理读 |
| `ima_update_base_description` | 替换私人库简介 | 私人管理写 |

</details>

[工具参数与调用示例](https://github.com/LeenixP/ima-link/blob/main/docs/tools.md) · [接口兼容说明](https://github.com/LeenixP/ima-link/blob/main/docs/api-compatibility.md) · [客户端配置与撤权](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md)

## 项目与支持

[GitHub](https://github.com/LeenixP/ima-link) · [完整文档](https://github.com/LeenixP/ima-link/blob/main/docs/README.md) · [问题反馈](https://github.com/LeenixP/ima-link/issues) · [安全说明](https://github.com/LeenixP/ima-link/blob/main/SECURITY.md)

ima-link 是独立第三方项目，与腾讯、Anthropic、OpenAI 无官方隶属关系。项目采用 [MIT 许可证](https://github.com/LeenixP/ima-link/blob/main/LICENSE)。
