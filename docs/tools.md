# 工具参考

[文档首页](README.md) / 工具参考

默认提供 21 个只读工具。全权限共 43 个工具。[启用写入](clients.md#启用写入)后按实际权限注册。下列 JSON 是合成的 MCP 调用参数。实际执行前先用 `ima_get_capabilities` 核对工具和开关。

## 工具与参数

“写”需 `IMA_READ_ONLY=false`。“库写”还需目标库白名单及上游权限。“来源权限”按本地路径、远程网址或 Data URL 区分，详见[媒体指南](media.md)。输入目录预检也要求开写。文件链包含查重、创建媒体、COS PUT、关联、目录及媒体回读。联机工具均需凭证。

“实”表示已实现，真实账号验收通过，仅限[本次业务范围](acceptance.md)。“待”表示已实现，自动化测试通过，等待真实账号验证。“样”表示缺少必要测试样本。“验”表示实验性支持。本机工具实测与账号无关。“管理读”需开启管理扩展，“管理写”还需开启写入。“私人管理写”另需目标白名单、本人创建的单成员个人库及上游可添加权限。管理扩展虽已实测，仍属于实验性支持。详见[管理指南](management.md)。

| 工具 | 功能 | 必填 | 可选 | 输出 | 权限 | 上游 | 验收 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ima_list_notebooks` | 笔记本列表与增量版本 | 无 | cursor、limit、version | 列表、游标、版本、更新标记 | 只读 | note/list_notebook | 实 |
| `ima_list_notes` | 浏览笔记，支持日期及排序 | 无 | folder_id、cursor、limit、sort_type、max_pages、time_field、from_ms、before_ms | 笔记列表与页范围 | 只读 | note/list_note | 实 |
| `ima_search_notes` | 按标题或正文搜索笔记 | query | field、sort_type、folder_id、start、end、max_pages、time_field、from_ms、before_ms | 候选、命中数、高亮和 next_start | 只读 | note/search_note | 实 |
| `ima_get_note` | 按码点读取纯文本 | note_id | offset、max_chars、revision | 当前页、revision、续读位置 | 只读 | note/get_doc_content | 实 |
| `ima_get_notes` | 批量读取笔记 | note_ids | format、offset、max_chars | 每项的 text 或 json 页与错误 | 只读 | note/get_doc_content | 实 |
| `ima_get_note_structure` | 按路径读取 JSON 内容块或图片 | note_id | pointer、view、offset、max_chars、block_limit、revision | 脱敏结构、字符串、子节点或 MCP 图片 | 只读 | note/get_doc_content | 实 |
| `ima_get_recording_evidence` | 对照速记原文和纪要定位词 | note_id | source、markers、start、limit | 两种格式的字面命中及路径，不证明内容完整 | 只读 | note/get_doc_content | 样 |
| `ima_search_knowledge_bases` | 按关键词查找可见知识库 | 无 | query、knowledge_base_id、cursor、limit | 可见库与下一页 | 只读 | wiki/search_knowledge_base | 实 |
| `ima_get_knowledge_bases` | 批量查询知识库 | ids | 无 | 详情和 missing_ids | 只读 | wiki/get_knowledge_base | 实 |
| `ima_list_addable_bases` | 检查可添加范围 | 无 | cursor、limit | 可添加库、下一页 | 只读 | wiki/get_addable_knowledge_base_list | 实 |
| `ima_list_knowledge` | 浏览根或子目录 | knowledge_base_id | folder_id、tags、cursor、limit | 路径、文件夹与媒体 | 只读 | wiki/get_knowledge_list | 实 |
| `ima_search_knowledge` | 库内检索 | knowledge_base_id、query | cursor | 命中、父目录、片段和分页证据 | 只读 | wiki/search_knowledge | 实 |
| `ima_get_media_info` | 查询媒体类型和元数据 | media_id | 无 | 类型、可用的笔记 ID，省略访问凭证 | 只读 | wiki/get_media_info | 实 |
| `ima_read_knowledge_note` | 读取库内笔记 | media_id | offset、max_chars、revision | 类型 11 的笔记正文页 | 只读 | wiki/get_media_info → note/get_doc_content | 实 |
| `ima_create_note` | 新建 Markdown 笔记 | content | folder_id、folder_name | note_id、回读状态 | 写 | note/import_doc | 实 |
| `ima_append_note` | 追加 Markdown | note_id、content | 无 | note_id、增量核验 | 写 | note/append_doc | 实 |
| `ima_add_note_to_knowledge` | 将已有笔记关联到指定目录 | note_id、title、knowledge_base_id | folder_id | 媒体与笔记 ID、位置核验 | 库写 | wiki/add_knowledge | 实 |
| `ima_get_capabilities` | 检查权限开关及可见工具 | 无 | 无 | 已启用功能、工具和端点 | 离线 | 本机 | 本地 |
| `ima_get_supported_formats` | 列出格式和限额 | 无 | 无 | 扩展名、签名、MIME 与上限 | 离线 | 本机 | 本地 |
| `ima_check_connection` | 验证账号和可选库权限 | 无 | knowledge_base_id | 版本、鉴权、可选的可添加状态 | 只读 | check_skill_update、note/list_notebook、可添加库 | 实 |
| `ima_read_media` | 读取授权原文、图片或单独的摘要字段 | media_id | source、offset、max_chars、revision | 正文或原始 HTML 页、MCP 图片，或明确的字段缺失 | 只读，原件需媒体权限 | wiki/get_media_info → GET 或笔记读取 | 实 |
| `ima_download_files` | 批量保存原件 | files | 无 | 本地路径、大小、SHA256、完整性依据 | 写＋输出目录 | wiki/get_media_info → GET | 实 |
| `ima_export_notes` | 批量导出脱敏笔记 | notes | 无 | 每项路径、大小、SHA256 | 写＋输出目录 | note/get_doc_content | 实 |
| `ima_validate_file` | 本地文件预检 | path | 无 | 媒体类型、字节、MIME、时长 | 输入目录 | 本机 | 本地 |
| `ima_check_duplicates` | 批量文件名查重 | knowledge_base_id、params | folder_id | 按输入顺序给出是否重复 | 只读 | wiki/check_repeated_names | 实 |
| `ima_upload_files` | 单个或批量上传 | knowledge_base_id、files | folder_id、on_duplicate | 逐项进度、媒体 ID、核验或恢复提示 | 库写＋输入目录 | 文件链 | 实 |
| `ima_import_directory` | 非递归导入本地目录 | knowledge_base_id、directory | folder_id、on_duplicate | 逐文件结果及完成数 | 库写＋输入目录 | 文件链 | 实 |
| `ima_import_urls` | 批量导入网页、公众号或远程文件 | knowledge_base_id、urls | folder_id | 按索引给出受理、失败及媒体 ID | 库写＋远程 | wiki/import_urls 或文件链 | 实 |
| `ima_link_content` | 关联会话或导入自定义标题网页 | knowledge_base_id、kind、content_id、title | folder_id、web_strategy | 媒体 ID、改名或回读状态，未验证会话 | 库写，网页默认需远程和管理权限 | wiki/add_knowledge 或 import_urls → rename_knowledge | 验 |
| `ima_create_rich_note` | 新建图文笔记 | 无 | content、blocks、verify_images、folder_id、folder_name | 笔记 ID 和批次进度 | 写＋来源权限 | note/import_doc → note/append_doc | 实 |
| `ima_append_rich_note` | 顺序追加图文 | note_id | content、blocks、verify_images | 批次状态和停止位置 | 写＋来源权限 | note/append_doc | 实 |
| `ima_create_notes` | 批量新建图文或普通笔记 | notes | 无 | 逐篇结果，未启动数量 | 写＋来源权限 | note/import_doc → note/append_doc | 实 |
| `ima_search_all` | 联合、跨库、目录内检索或最近更新 | 无 | scope、query、field、notebook_id、knowledge_base_ids、folder_id、max_depth、max_pages、max_results、offset、media_types、time_field、from_ms、before_ms、max_details | 来源 ID、依据、未知项、截断与范围 | 只读 | 笔记列表与搜索、搜库、库内检索、目录和详情 | 实 |
| `ima_get_tree` | 递归浏览目录 | knowledge_base_id | folder_id、max_depth、max_pages、max_results、offset、media_types、time_field、from_ms、before_ms、max_details | 分层条目、路径、限制和问题 | 只读 | wiki/get_knowledge_list、wiki/get_media_info | 实 |
| `ima_create_notebook` | 新建笔记本，精确重名时回查 | folder_name | 无 | folder_id、created、核验状态 | 管理写 | note/add_notebook | 验 |
| `ima_create_knowledge_base` | 新建仅本人可见的个人库 | name | description | knowledge_base_id、created、核验状态 | 管理写＋独立建库开关 | wiki/create_knowledge_base | 验 |
| `ima_create_folder` | 创建一级或嵌套目录 | knowledge_base_id、name | folder_id | folder_id、created、路径核验状态 | 私人管理写 | wiki/create_folder | 验 |
| `ima_list_tags` | 列出或筛选标签 | knowledge_base_id | keyword、cursor | items、游标及末页标记 | 管理读 | wiki/tag_list | 验 |
| `ima_manage_tags` | 关联、移除或改名标签 | knowledge_base_id、action、tag_name | media_id、folder_id、title、new_tag_name | 状态、改变或冲突依据 | 私人管理写 | wiki/tag_add、tag_remove、tag_rename | 验 |
| `ima_rename_knowledge` | 重命名文件或目录 | knowledge_base_id、media_id、title、name | folder_id、reconcile_only | ID、回读状态和恢复说明 | 私人管理写 | wiki/rename_knowledge | 验 |
| `ima_move_knowledge` | 移动文件至同库已有子目录 | knowledge_base_id、media_id、title、dst_folder_id | folder_id、reconcile_only | 原位置与新位置的核对结果 | 私人管理写 | wiki/move_knowledge | 验 |
| `ima_search_square` | 查找公开知识库 | query | cursor、limit | 名称、ID、公开计数和下一页 | 管理读 | wiki/search_knowledge_base_in_square | 验 |
| `ima_update_base_description` | 替换私人库简介 | knowledge_base_id、current_name、description | reconcile_only | 状态、内容变化和回执核验 | 私人管理写 | wiki/update_knowledge_base_basic_info | 验 |

## 笔记

标题检索是默认行为。改为正文检索时将 `field` 设为 `content`。`start` 从 0 开始，`end` 必须大于 `start`，跨度最多 20。未结束时使用返回的 `next_start`，同步更新 `end`。

```json
{
  "name": "ima_search_notes",
  "arguments": { "query": "RK3576", "field": "content", "start": 0, "end": 20 }
}
```

笔记重名时，根据所在笔记本、更新时间和 `note_id` 确认目标。名称不能代替 ID。

## 知识库

从根目录开始时省略 `folder_id`。进入子目录时使用上一次返回的 `kind: "folder"` 条目的 `folder_id`。下面的请求只浏览指定目录。

```json
{
  "name": "ima_list_knowledge",
  "arguments": { "knowledge_base_id": "kb-project", "folder_id": "dir-camera", "limit": 20 }
}
```

- 全库搜索不能代替目录浏览。如需限定二级目录，逐级进入后核对 `current_path` 和 `parent_folder_id`。
- 仅 `media_type=11` 支持转为笔记读取。网页可尝试读取原始 HTML，PDF 可尝试下载。检索片段不能代表全文。
- 全部 ID 和游标都用原始字符串传递，包括 `"0"` 和带前导零的长 ID。笔记本与知识库目录都使用字段名 `folder_id`，必须从对应工具获取。

### 列表分页

首次调用省略 `cursor`，服务会为不同接口选择正确的初始值。收到 `is_end=false` 时原样传回 `next_cursor`，保留其他检索条件。收到 `is_end=true` 时停止。

笔记本、笔记和可见库每页最多 20 条。可添加库与目录每页最多 50 条。库内搜索不接受 `limit`。若它返回 `pagination: "not_provided"`，保留当前命中并停止翻页，不能推断结果已完整。

## 续读正文

两个读取工具都按脱敏后的 Unicode 码点计算长度。默认每页 4000 个码点，`max_chars` 范围为 1–32000。正文是纯文本。

```json
{
  "name": "ima_get_note",
  "arguments": { "note_id": "00042", "offset": 0, "max_chars": 4 }
}
```

假设合成笔记为“接口😀已确认”，第一页的 `structuredContent` 如下。

```json
{
  "note_id": "00042",
  "format": "text",
  "content": "接口😀已",
  "offset": 0,
  "next_offset": 4,
  "is_end": false,
  "total_chars": 6
}
```

下一页使用 `offset: 4`，得到“确认”。读取到 `is_end=true` 后停止。只消费文本的客户端可以解析 `content[0].text` 获取同一页 JSON。每次续读会重新获取正文，期间若有编辑，请从头读取。

## 写入

三个动作相互独立。仅要求新建时，调用一次新建工具即可。创建或追加的正文不能为空。关联前请先确认有权共享原笔记，并确认库与目录 ID。

```json
{
  "name": "ima_add_note_to_knowledge",
  "arguments": {
    "note_id": "00042",
    "title": "客户拜访纪要",
    "knowledge_base_id": "kb-project",
    "folder_id": "dir-meetings"
  }
}
```

## 新增操作示例

```json
{"name":"ima_search_all","arguments":{"query":"RK3568","field":"both","knowledge_base_ids":["kb-test"],"notebook_id":"book-test","max_pages":10}}
```

```json
{"name":"ima_get_note_structure","arguments":{"note_id":"note-test","view":"blocks"}}
```

```json
{"name":"ima_get_recording_evidence","arguments":{"note_id":"note-test","markers":["IMALINK-3576","会议纪要"]}}
```

批量 `notes` 或 `files` 的子字段与[文件和图文示例](media.md)一致。图文工具必须提供 `content` 或 `blocks` 之一。组合查询的 `issues`、`truncated`、`unverified` 需与结果一并阅读。工具不会启动常驻任务，取消通过客户端 MCP 取消请求传递。客户端提供 `progressToken` 时，会在每次上游请求或传输前发送 `notifications/progress`，内容为该次调用内递增的步骤编号与端点名或传输方式。它不代表已上传字节量。

## 处理写入结果

| 状态 | 含义 | 下一步 |
| --- | --- | --- |
| `verified` | 回执和必要回读证据一致 | 可以执行用户已授权的下一步 |
| `accepted_unverified` | 已受理，证据不足 | 保留 ID，检查格式转换、目录和访问权限 |
| `partial_success` | 部分环节成功或存在回读冲突 | 停止后续写入，人工核对 |
| `failed` | 已明确拒绝 | 按错误提示修正原因 |
| `unknown` / `WRITE_OUTCOME_UNKNOWN` | 请求可能已生效 | 先查正文或目录，禁止盲目重发 |

批量结果先看每项的 `status`，例如 `skipped_duplicate` 表示未重传，`saved` 表示本地保存成功。缺少媒体 ID 或只有 COS 回执时不能宣称已入库。

遇到 `isError=true` 时读取 `structuredContent.error`。新建后查原笔记和笔记本，追加后比对新增段落，挂库后按媒体 ID 查目录及关联的笔记 ID。优先使用返回的 `recovery` 提示。详见[排错指南](troubleshooting.md)。
