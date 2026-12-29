# ima OpenAPI 兼容说明

[文档首页](README.md) / 接口兼容说明

本文面向接口维护者。MCP 参数和调用示例见[工具参考](tools.md)。上游契约以腾讯公开的 ima-skills 1.1.11 为基准，社区样本作为兼容性补充。已验证独立测试库、笔记、文件和组织管理流程，按[业务验收](acceptance.md)逐项区分。

## 请求约定

| 项目 | 行为 |
| --- | --- |
| 传输 | 仅 HTTPS POST，JSON 请求体，不跟随重定向 |
| 固定前缀 | `https://ima.qq.com/openapi/note/v1/` 与 `https://ima.qq.com/openapi/wiki/v1/` |
| 鉴权 | `ima-openapi-clientid` 和 `ima-openapi-apikey`，仅从环境获取 |
| 兼容标记 | 参照官方调用器发送 `ima-openapi-ctx: skill_version=1.1.11`，未验证省略该字段的行为 |
| 成功响应 | 业务码为 0 且 `data` 为对象。兼容 `code` 与 `retcode` |
| 标识符 | ID 与游标均保留原始字符串，禁止转换为数值 |

## 工具与上游路径

表中的 `note/` 和 `wiki/` 分别对应上面的两个固定前缀。库内笔记读取复用媒体查询与正文读取两个接口。

| 工具 | 上游路径 | 字段和处理 |
| --- | --- | --- |
| `ima_list_notebooks` | note/list_notebook | 列表、游标、版本、更新标记 |
| `ima_list_notes` | note/list_note | 笔记列表与页范围 |
| `ima_search_notes` | note/search_note | 候选、命中数、高亮和 next_start |
| `ima_get_note` | note/get_doc_content | 当前页、revision、续读位置 |
| `ima_get_notes` | note/get_doc_content | 每项的 text 或 json 页与错误 |
| `ima_get_note_structure` | note/get_doc_content | 脱敏结构、字符串、子节点或 MCP 图片 |
| `ima_get_recording_evidence` | note/get_doc_content | 两种格式的字面命中及路径，不证明内容完整 |
| `ima_search_knowledge_bases` | wiki/search_knowledge_base | 可见库与下一页 |
| `ima_get_knowledge_bases` | wiki/get_knowledge_base | 详情和 missing_ids |
| `ima_list_addable_bases` | wiki/get_addable_knowledge_base_list | 可添加库、下一页 |
| `ima_list_knowledge` | wiki/get_knowledge_list | 路径、文件夹与媒体 |
| `ima_search_knowledge` | wiki/search_knowledge | 命中、父目录、片段和分页证据 |
| `ima_get_media_info` | wiki/get_media_info | 类型、可用的笔记 ID，省略访问凭证 |
| `ima_read_knowledge_note` | wiki/get_media_info → note/get_doc_content | 类型 11 的笔记正文页 |
| `ima_create_note` | note/import_doc | note_id、回读状态 |
| `ima_append_note` | note/append_doc | note_id、增量核验 |
| `ima_add_note_to_knowledge` | wiki/add_knowledge | 媒体与笔记 ID、位置核验 |
| `ima_get_capabilities` | 本机 | 已启用功能、工具和端点 |
| `ima_get_supported_formats` | 本机 | 扩展名、签名、MIME 与上限 |
| `ima_check_connection` | check_skill_update、note/list_notebook、可添加库 | 版本、鉴权、可选的可添加状态 |
| `ima_read_media` | wiki/get_media_info → GET 或笔记读取 | 正文或原始 HTML 页、MCP 图片，或明确的字段缺失 |
| `ima_download_files` | wiki/get_media_info → GET | 本地路径、大小、SHA256、完整性依据 |
| `ima_export_notes` | note/get_doc_content | 每项路径、大小、SHA256 |
| `ima_validate_file` | 本机 | 媒体类型、字节、MIME、时长 |
| `ima_check_duplicates` | wiki/check_repeated_names | 按输入顺序给出是否重复 |
| `ima_upload_files` | 文件链 | 逐项进度、媒体 ID、核验或恢复提示 |
| `ima_import_directory` | 文件链 | 逐文件结果及完成数 |
| `ima_import_urls` | wiki/import_urls 或文件链 | 按索引给出受理、失败及媒体 ID |
| `ima_link_content` | wiki/add_knowledge 或 import_urls → rename_knowledge | 媒体 ID、改名或回读状态，未验证会话 |
| `ima_create_rich_note` | note/import_doc → note/append_doc | 笔记 ID 和批次进度 |
| `ima_append_rich_note` | note/append_doc | 批次状态和停止位置 |
| `ima_create_notes` | note/import_doc → note/append_doc | 逐篇结果，未启动数量 |
| `ima_search_all` | 笔记列表与搜索、搜库、库内检索、目录和详情 | 来源 ID、依据、未知项、截断与范围 |
| `ima_get_tree` | wiki/get_knowledge_list、wiki/get_media_info | 分层条目、路径、限制和问题 |
| `ima_create_notebook` | note/add_notebook | folder_id、created、核验状态 |
| `ima_create_knowledge_base` | wiki/create_knowledge_base | knowledge_base_id、created、核验状态 |
| `ima_create_folder` | wiki/create_folder | folder_id、created、路径核验状态 |
| `ima_list_tags` | wiki/tag_list | items、游标及末页标记 |
| `ima_manage_tags` | wiki/tag_add、tag_remove、tag_rename | 状态、改变或冲突依据 |
| `ima_rename_knowledge` | wiki/rename_knowledge | ID、回读状态和恢复说明 |
| `ima_move_knowledge` | wiki/move_knowledge | 原位置与新位置的核对结果 |
| `ima_search_square` | wiki/search_knowledge_base_in_square | 名称、ID、公开计数和下一页 |
| `ima_update_base_description` | wiki/update_knowledge_base_basic_info | 状态、内容变化和回执核验 |

新增 11 个扩展端点仅在开启管理扩展时可用。[实际证据](research/management-sources.md)与正式契约分别记录。

文件链和版本检查的完整路径、必填与可选字段见[接口清单](research/ima-openapi-inventory.md)。

## 分页与兼容性

### 笔记

- 笔记本列表从 `"0"` 开始，笔记列表从空串开始。二者的 `limit` 都为 1–20。标题搜索与正文搜索用 `start` 和 `end`，每次跨度最多 20。
- 笔记列表文档没有承诺必定提供下一页游标。若 `is_end=false` 但新游标缺失或重复，停止翻页。内部定位最多检查 10 页并检测循环。
- 分段前先脱敏，每页最多 32000 个 Unicode 码点。续读重新获取全文。期间若发生编辑，可能需要从头读取。签名链接请使用 Markdown 或空格与正文分隔，裸链接边界可能有歧义。

### 知识库

- 首游标为空串。省略关键词时按空串列举可见库。可见范围与可添加范围分别查询。实际账号的可见范围未验证。
- 兼容 `id/name` 与 `kb_id/kb_name` 的非空值，出现冲突时拒绝猜测。文件夹支持 `folder_id/name` 和 `media_type=99` 配合 `media_id/title`。仅凭 ID 前缀无法判断条目类型。
- [learn-pace 检索报告](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L29) 与 [Learnima 分页记录](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L110) 均观察到仅含 `info_list` 的响应。仅 `search_knowledge` 在两个分页字段同时缺失时返回 `pagination: "not_provided"`，保留空列表或命中条目，不补写结束标记或游标。此时停止翻页，无法判断结果是否完整。分页字段存在时继续校验，缺少有效下一页游标或游标重复时拒绝继续。见 [检索回归](../test/read.test.mjs)。
- [Learnima 错误码记录](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L811) 和 [learn-pace 媒体访问报告](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L44) 补充了 `200002`（凭证被拒）和 `220030`（资料访问被拒）。对 `code` 和 `retcode` 均生效。HTTP 200 或 403 携带前者时返回 `AUTH_FAILED`，HTTP 200 携带后者时返回 `PERMISSION_DENIED`，均不重试或透传原始错误体。

## 写入证据

| 操作 | 核对方式 |
| --- | --- |
| 新建 | 回执 ID 和纯文本正文一致。指定目标时还需在目标笔记本中找到新笔记 |
| 追加 | 先读取原文，再比对回执、原文前缀和新增段落，避免将已存在的相同段落当成新增 |
| 挂库 | 写前核对本地授权、上游可添加权限、库详情及目录路径。写后核对媒体关联的笔记、标题、父目录及路径 |

根目录 ID 等于库 ID。父目录 ID 省略时可以使用完整路径作证。已限定笔记本的列表若命中目标笔记，可接受未回显所属 ID 的情况。显式空串、数字、布尔值和 null 均不能作为有效 ID。实测完整顶层笔记本的父 ID 以及未归类笔记的目录 ID 和名称可为空串，这些空值表示缺少归属，不能用于授权。

已受理后发现明确的标题、位置或对象 ID 冲突，返回 `partial_success`。缺少必要字段、标题疑似截短或纯文本无法可靠还原 Markdown 时返回 `accepted_unverified`。只读调用若收到不同的对象 ID 会拒绝返回该对象。完整状态见[写入结果](tools.md#处理写入结果)。

## 错误与资源限制

- HTTP 401 优先按鉴权失败处理。HTTP 403 携带 110021、200001 或 20002 时按限频处理。110030 表示权限不足。
- 普通 JSON 响应最多 2 MiB，笔记正文响应最多 32 MiB。常规请求 8 秒，正文、图文提交和网址导入 25 秒。普通工具 30 秒，传输及部分批处理最多 10 分钟，并发最多 4 个。这些是本地限制。
- 只读遇到限频、暂不可用、超时或网络中断时，预算内等待 400 ms 后最多重试一次。完整但损坏的 JSON、非法 UTF-8、超限和主动取消不按断流重试。
- 写请求不重发。HTTP 200 后回执中断也可能已经生效，返回 `WRITE_OUTCOME_UNKNOWN` 和已知 ID。

## MCP 兼容性

- [MCP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 与 [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) 都建议将结构化结果同时以 JSON 文本返回。[SDK v2](https://ts.sdk.modelcontextprotocol.io/v2/servers/tools.html) 允许工具提供自己的文本。两个笔记读取工具始终返回完整当前页。其他工具的序列化结果超过 32000 个 UTF-16 码元时，文本只返回可解析的提示对象，仍保留结构化结果。已用合成正文和实际 stdio 子进程验证两代协议，未验证所有客户端的显示上限。
- stdio 通过 SDK 处理初始化、发现和取消。现代连接仍逐条检查显式版本声明，不支持的版本返回 -32022。未知工具和参数错误不回显用户提供的键名。

## 依据与测试

2026-12-29 核对官方包与社区实现。服务只在显式联机诊断时查询版本，不加载外部脚本或执行更新指令。

- [腾讯接入页](https://ima.qq.com/agent-interface) 与账号版本检查给出 1.1.11，[SkillHub](https://skillhub.cn/skills/tencent-adm/ima-skills) 页面仍为 1.1.10。归档摘要、文件清单与差异见[接口清单](research/ima-openapi-inventory.md)。
- 腾讯 WeKnora [client.go](https://github.com/Tencent/WeKnora/blob/ace8175a4a50e46a7eec35e2a8bc7892ace72f86/internal/datasource/connector/ima/client.go) 与 [types.go](https://github.com/Tencent/WeKnora/blob/ace8175a4a50e46a7eec35e2a8bc7892ace72f86/internal/datasource/connector/ima/types.go) 及 [PR 3288](https://github.com/Tencent/WeKnora/pull/3288) 用于核对错误和子目录兼容。
- 社区 [Go 实现](https://github.com/steamwo/ima-mcp-server/blob/a414bfa5cad2fa16543a78cf58eedbd7a65ed7d4/internal/ima/api.go) 交叉核对操作顺序及关联字段。[TypeScript 实现](https://github.com/zhuobichen/zhaowen-mcp/tree/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp) 只参考工具分组，排除其标注的未公开接口。
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) server/client 2.6.0。`serveStdio` 的 [legacy 兼容](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients.html) 选项使用 `serve`。2025-11-25 使用 initialize，2026-07-28 使用 server/discover 和[逐请求元数据](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)。[协议测试](../test/protocol.test.mjs) 分进程验证两种入口，参数错误或未注册工具由 SDK 处理，执行错误使用 `isError` 和 `structuredContent.error`。

| 验证范围 | 对应测试 |
| --- | --- |
| 接口、分页与 ID | [读取](../test/read.test.mjs) · [写入](../test/write.test.mjs) |
| 错误处理与数据保护 | [传输](../test/http.test.mjs) · [脱敏](../test/redaction.test.mjs) |
| 两代协议与打包后入口 | [协议测试](../test/protocol.test.mjs) · [子进程冒烟](../scripts/smoke.mjs) |
