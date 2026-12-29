# 管理笔记本、私人知识库和目录

本轮普通 OpenAPI 账号已成功创建独立笔记本、个人知识库和 8 个目录，并验证标签、角色查询、广场搜索、改名、同库移动和简介更新。这些管理扩展默认关闭。腾讯 ima-skills 1.1.11 未将它们列入正式业务契约，其他账号的权限和返回字段可能不同。详见[逐项证据及来源](research/management-sources.md)。

- 只想浏览目录树时，直接用 `ima_list_knowledge` 或 `ima_get_tree`，无需开启扩展。
- 希望查询角色、筛选标签或搜索公开库时，只启用[只读扩展](#权限设置)。
- 希望准备隔离的真实验收环境时，直接运行[自动准备](#自动准备验收环境)。不必先用 MCP 手工创建同名对象。

## 权限设置

凭证由启动环境提供，沿用 `IMA_OPENAPI_CLIENTID` 和 `IMA_OPENAPI_APIKEY`。在启动 MCP 服务的进程中配置以下变量，改动后重启服务。布尔值区分大小写。工具参数不能改变授权。

| 用途 | 启动条件 | 范围 |
| --- | --- | --- |
| 只读扩展 | `IMA_ENABLE_MANAGEMENT=true`，保留默认只读 | 新增 `ima_list_tags`、`ima_search_square`。已有工具可按库 ID 查角色、按标签筛选 |
| 创建笔记本 | 只读扩展开关加 `IMA_READ_ONLY=false` | 个人笔记本，无需知识库白名单 |
| 新建个人库 | 上述写权限再加 `IMA_ALLOW_CREATE_BASE=true` | 固定使用 `KBT_MINE_KB`，无需预先知道库 ID。不会自动修改白名单 |
| 管理已有库 | `IMA_ENABLE_MANAGEMENT=true`、`IMA_READ_ONLY=false` 和 `IMA_ALLOWED_BASE_IDS` 包含目标完整 ID | 建目录、标签写入、改名、移动和更新简介。每次另核准目标为单人自建且可添加的个人库。无需允许建库 |
| 缩小可见工具范围 | `IMA_TOOLS`，逗号分隔的精确工具名 | 只能收窄已有权限。只开放特定管理操作时建议配置，避免同时启用其他写工具 |

`IMA_ALLOWED_BASE_IDS` 用逗号分隔。它约束目标库写入，不能限制账号能读到哪些库，也不能限制独立笔记写入。启用写权限前请按用途收窄工具。以下示例是新建个人库时传给服务子进程的环境变量片段，凭证另由客户端安全传入。

```json
{
  "IMA_ENABLE_MANAGEMENT": "true",
  "IMA_READ_ONLY": "false",
  "IMA_ALLOW_CREATE_BASE": "true",
  "IMA_TOOLS": "ima_create_knowledge_base,ima_search_knowledge_bases,ima_get_knowledge_bases,ima_list_addable_bases,ima_get_capabilities"
}
```

建库后用新进程关闭建库开关，按已确认的库 ID 设置白名单和需要的工具。用 `node dist/cli.js doctor` 或 `ima_get_capabilities` 离线检查 `managementEnabled`、`managementWrites`、`privateBaseCreation` 及 `tools`。`extensionEndpoints` 是开关允许的路径，具体工具以 `tools` 为准。离线结果不能确认上游权限。

## 按 ID 操作

下面的 ID 均为占位符。请始终使用上一步返回的完整字符串，保留前缀和前导零。第一步先确定笔记本与知识库的用途，笔记本的 `folder_id` 只能用于笔记操作。

| MCP 工具 | 输入 | 结果和限制 |
| --- | --- | --- |
| `ima_create_notebook` | `folder_name`，1–256 字符 | 返回笔记本 `folder_id`。用 `ima_list_notebooks` 核对同名自建笔记本 |
| `ima_create_knowledge_base` | `name`，1–25 字符。可选 `description`，最多 150 字符 | 返回 `knowledge_base_id`。不接受 `type`、公开、分享或订阅选项 |
| `ima_create_folder` | `knowledge_base_id, name`，可选父级 `folder_id` | 返回新目录的 `folder_id`。一次创建一层，名称 1–256 字符。根目录省略父 ID |
| `ima_search_knowledge_bases` | `knowledge_base_id`，省略 `query` 或传空串 | 在 `info_list` 核对 `id, name, role_type, base_type, member_count`，不同 ID 视为冲突 |
| `ima_list_knowledge` | `knowledge_base_id`，可选 `folder_id` 和 `tags` 数组（1–10 项） | 返回 `knowledge_list, current_path`。带标签的查询可能跨目录，精确核对位置须去掉筛选 |
| `ima_list_tags` | `knowledge_base_id`，可选 `keyword, cursor` | 每页 50 项，读取 `items[].tag_name`，按 `next_cursor` 翻页 |
| `ima_search_square` | `query`，可选 `cursor, limit`，每页 1–20 项 | 只查公开库，返回 `items` 和分页状态。空游标表示末页，不加入或订阅 |

创建工具会先检查同名对象。存在唯一且通过核验的目标时返回 `status="verified", created=false`。这只能说明已找到该对象，不能推断是本次创建。笔记本遇到上游同名码 `210030` 时会重新查询。私有库核验同时要求可见列表中的类型为个人知识库、角色为创建者、成员数为 1，并与可添加列表和详情中的 ID、名称一致。仅凭名称、成员数或广场搜不到均不充分。

例如，在已授权个人库内给已有一级目录增加子目录时，将父目录 ID 传入 `folder_id`。服务端根据路径补全上游需要的父目录名称。

```json
{
  "name": "ima_create_folder",
  "arguments": {
    "knowledge_base_id": "example-base",
    "folder_id": "example-parent",
    "name": "level-2"
  }
}
```

### 标签、文件和简介

以下操作都要传 `knowledge_base_id`。文件的 `media_id` 和当前完整标题从不带标签筛选的目录列表取得。位于子目录时传当前父级 `folder_id`，位于根目录时省略。不要把笔记 ID 当作资料 ID。

| MCP 工具 | 其余参数与影响 | 写后检查 |
| --- | --- | --- |
| `ima_manage_tags` | `action="add"` 或 `"remove"`，传 `media_id, tag_name`，可选 `title`。添加时可随关联创建标签，移除只解除该条关联 | 检查同一资料的完整标签集合，缺少 `tags` 时不假定为空。禁止目录打标 |
| `ima_manage_tags` | `action="rename"`，传旧名 `tag_name` 和新名 `new_tag_name`。不传资料、标题或目录。标签名限 1–25 字符 | **全库生效**。逐页检查名称，拒绝合并、删除和近似名称冲突 |
| `ima_rename_knowledge` | `media_id, title, name`，分别为目标 ID、原名、新名。文件夹用自己的 `folder_id` 作 `media_id`，父目录另传 | 按原 ID 复核标题、类型和路径。仅支持已知文件类型和目录，不改笔记 |
| `ima_move_knowledge` | `media_id, title, dst_folder_id`。目标必须是同库中已存在的另一子目录 | 单个已知文件的逐项回执成功，原位置消失且目标位置出现。禁止移动笔记、文件夹、移至根目录或跨库移动 |
| `ima_update_base_description` | `current_name, description`，必须提供准确库名和非空新简介，最多 150 字符 | 仅替换简介并重新读取详情。不会更新库名、封面、成员或可见性。相同简介返回 `changed=false` |

例如，把合成测试文件移至已核实的目标子目录。移回时应按最新目录结果交换源与目标，保持同一资料 ID。

```json
{
  "name": "ima_move_knowledge",
  "arguments": {
    "knowledge_base_id": "example-base",
    "folder_id": "example-source",
    "media_id": "example-file",
    "title": "样例.pdf",
    "dst_folder_id": "example-target"
  }
}
```

## 自动准备验收环境

**此命令会真实创建云端资源。** 在已安装开发依赖的源码仓库中执行，使用独立终端和已安全配置的 OpenAPI 凭证。无需预置库 ID、常驻写入开关或手工建目录。请勿在公共 CI、GitHub Actions 或普通测试进程中运行。

Windows PowerShell 示例将授权限定在一次命令内。先确认构建成功，默认使用本仓库的 `dist/cli.js`。如已配置 `IMA_LIVE_CLI`，只能指向自己核验过的本地入口，它将接收凭证。

```powershell
npm run build
if ($LASTEXITCODE -ne 0) { throw "构建失败" }
$previous = $env:IMA_LIVE_WRITE
try {
  $env:IMA_LIVE_WRITE = "true"
  npm run test:live:setup
  if ($LASTEXITCODE -ne 0) { throw "准备未完成，请检查脱敏状态" }
} finally {
  $env:IMA_LIVE_WRITE = $previous
}
```

Linux 或 macOS 可用单次命令授权。

```sh
npm run build && IMA_LIVE_WRITE=true npm run test:live:setup
```

[准备脚本](../scripts/setup.mjs)使用 MCP SDK 的 stdio 会话。它先只读检查，再为缺失的笔记本和库临时注册对应创建工具。只有通过私人库核验，才把该库 ID 单独传给建目录会话。脚本不沿用外层工具列表或长期写入白名单，不会修改用户环境变量。即使资源已齐，运行准备命令仍需显式授权，此时只进行远端读取。

初始名称为 `ima-link-test`。首次扫描发现同名库或笔记本时，两者共用带随机后缀的新名称。目标库根目录下有 7 个一级目录和 1 个二级目录。

```text
ima-link-test/
├── documents/
├── images/
├── audio/
├── websites/
├── notes/
├── recordings/
└── nested/
    └── level-2/
```

成功时输出 `{"status":"verified","notebooks":1,"bases":1,"folders":8}`。数量表示已核实的资源总数。退出码 0 表示通过，1 表示失败，2 表示缺少条件或验证未完成。准备过程不自动上传资料、关联速记或删除资源。

### 中断与恢复

1. 保留 Git 已忽略的 `.tmp/round2/private/state.json`。文件含客户端 ID 的 SHA-256 指纹、资源 ID、路径和创建记录。按私有数据保护，禁止粘贴到聊天、发布或提交。脚本在发出请求前写入意图，收到可信 ID 后再保存并独立回读。
2. 同一账号、同一工作区恢复时，重新运行准备命令。已有 ID 逐项核验。仅有回执 ID 时先只读复核，缺少可信 ID 时停止，不凭同名接管，不清空状态强制重建。准备脚本使用独占锁，出现 `SETUP_BUSY` 时先检查原进程，避免并行运行。
3. 遇到 `ACCOUNT_MISMATCH`、`PRIVATE_OWNER_REQUIRED`、`NAME_CONFLICT`、`IDENTITY_CONFLICT` 或 `RECONCILE_REQUIRED`，保留记录，核对账号、回执和远端资源。每次自动分页核对最多 10 页，超限、游标循环、父链不一致均应停止。
4. 后续脚本可用 `verifiedScope()` 只读复核整套资源。它不创建资源、不修补本地记录。[云端文件验收](../scripts/cloud-media.mjs)和[手机验收](../scripts/phone.mjs)使用该入口，各自的写入授权和其他前提见[真实验收指南](live.md)。

## 如何判断写入结果

正常操作中，`verified` 表示回读符合预期。结合 `created`、`changed` 或 `receipt` 区分新建、已有、未变化与回执丢失。标签操作的 `state_verified=true` 或资料操作的 `readback_verified=true` 只描述观察到的状态，不能把 `unknown` 升格为已确认写入。

遇到 `accepted_unverified`、`partial_success`、`unknown` 或超时，停止后续依赖操作，按原 ID 只读复核。明确拒绝应先检查授权、对象与参数。普通工具的并发和防重复保护限当前服务实例，不能阻止其他客户端同时修改。只有准备脚本跟踪的资源支持上述跨进程恢复。
