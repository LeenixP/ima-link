# ima OpenAPI 兼容说明

[文档首页](README.md) / 接口兼容说明

本文面向接口维护者。MCP 参数和调用示例见[工具参考](tools.md)。上游契约以腾讯公开的 ima-skills 1.1.10 为基准，社区样本作为兼容性补充。业务验证均使用合成请求和响应，未接入真实 ima 账号。

## 请求约定

| 项目 | 行为 |
| --- | --- |
| 传输 | 仅 HTTPS POST，JSON 请求体，不跟随重定向 |
| 固定前缀 | `https://ima.qq.com/openapi/note/v1/` 与 `https://ima.qq.com/openapi/wiki/v1/` |
| 鉴权 | `ima-openapi-clientid` 和 `ima-openapi-apikey`，仅从环境获取 |
| 兼容标记 | 参照官方调用器发送 `ima-openapi-ctx: skill_version=1.1.10`，未验证省略该字段的行为 |
| 成功响应 | 业务码为 0 且 `data` 为对象。兼容 `code` 与 `retcode` |
| 标识符 | ID 与游标均保留原始字符串，禁止转换为数值 |

## 工具与上游路径

表中的 `note/` 和 `wiki/` 分别对应上面的两个固定前缀。库内笔记读取复用媒体查询与正文读取两个接口。

| 工具 | 上游路径 | 字段和处理 |
| --- | --- | --- |
| `ima_list_notebooks` | `note/list_notebook` | cursor 首次 `"0"`，limit 1–20，可带 version，返回 note_folder_infos、next_version、need_update |
| `ima_list_notes` | `note/list_note` | 首游标 `""`，limit 1–20，可选笔记本 folder_id，返回 note_book_list |
| `ima_search_notes` | `note/search_note` | query 映射到 query_info.title 或 content，search_type 0 或 1，start/end 首次 0/20，跨度 1–20，返回 search_note_infos 和高亮 |
| `ima_get_note` | `note/get_doc_content` | note_id，target_content_format=0，需有正文权限，content 只作纯文本，本地脱敏后按码点切片 |
| `ima_search_knowledge_bases` | `wiki/search_knowledge_base` | query、cursor 和 limit 1–20，返回可见 info_list |
| `ima_get_knowledge_bases` | `wiki/get_knowledge_base` | ids 1–20 个唯一值，infos 映射按请求 ID 核对，返回详情数组和 missing_ids |
| `ima_list_addable_bases` | `wiki/get_addable_knowledge_base_list` | cursor、limit 1–50，返回 addable_knowledge_base_list，独立于可见库 |
| `ima_list_knowledge` | `wiki/get_knowledge_list` | knowledge_base_id、可选库内 folder_id、cursor、limit 1–50，返回 knowledge_list 和 current_path |
| `ima_search_knowledge` | `wiki/search_knowledge` | knowledge_base_id、query、cursor，无 limit，保留 info_list 中的 highlight_content 与父目录 |
| `ima_get_media_info` | `wiki/get_media_info` | media_id，只投影 media_type、类型名和可用的 note_id，舍弃 url_info、headers |
| `ima_read_knowledge_note` | `wiki/get_media_info` → `note/get_doc_content` | 仅 media_type=11，使用 notebook_ext_info.notebook_id 作笔记 ID，其他类型报告边界 |
| `ima_create_note` | `note/import_doc` | content_format=1，content，可选笔记本 folder_id，返回 note_id 后核对正文及指定位置 |
| `ima_append_note` | `note/append_doc` | 本人 note_id、content_format=1、content，回执 note_id 和原正文之后的增量都须相符 |
| `ima_add_note_to_knowledge` | `wiki/add_knowledge` | 只关联已有笔记，media_type=11、note_info.content_id、title、knowledge_base_id 和可选 folder_id，回执 media_id 反查笔记及位置 |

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

根目录 ID 等于库 ID。父目录 ID 省略时可以使用完整路径作证。已限定笔记本的列表若命中目标笔记，可接受未回显所属 ID 的情况。显式空串、数字、布尔值和 null 均不能作为有效 ID。

已受理后发现明确的标题、位置或对象 ID 冲突，返回 `partial_success`。缺少必要字段、标题疑似截短或纯文本无法可靠还原 Markdown 时返回 `accepted_unverified`。只读调用若收到不同的对象 ID 会拒绝返回该对象。完整状态见[写入结果](tools.md#处理写入结果)。

## 错误与资源限制

- HTTP 401 优先按鉴权失败处理。HTTP 403 携带 110021、200001 或 20002 时按限频处理。110030 表示权限不足。
- 每次响应最多 2 MiB，每个请求 8 秒，单次工具调用总时限 30 秒，并发最多 4 个。这些是本地限制。
- 只读遇到限频、暂不可用、超时或网络中断时，预算内等待 400 ms 后最多重试一次。完整但损坏的 JSON、非法 UTF-8、超限和主动取消不按断流重试。
- 写请求不重发。HTTP 200 后回执中断也可能已经生效，返回 `WRITE_OUTCOME_UNKNOWN` 和已知 ID。

## MCP 兼容性

- [MCP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 与 [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) 都建议将结构化结果同时以 JSON 文本返回。[SDK v2](https://ts.sdk.modelcontextprotocol.io/v2/servers/tools.html) 允许工具提供自己的文本。两个笔记读取工具始终返回完整当前页。其他工具的序列化结果超过 32000 个 UTF-16 码元时，文本只返回可解析的提示对象，仍保留结构化结果。已用合成正文和实际 stdio 子进程验证两代协议，未验证所有客户端的显示上限。
- stdio 通过 SDK 处理初始化、发现和取消。现代连接仍逐条检查显式版本声明，不支持的版本返回 -32022。未知工具和参数错误不回显用户提供的键名。

## 依据与测试

公开资料核对日期为 2026-12-28，社区样本补充核对日期为 2026-12-29。仅静态阅读上游资料，服务不会加载外部脚本或执行其更新指令。

- [腾讯接入页](https://ima.qq.com/agent-interface) 的下载地址与 [SkillHub](https://skillhub.cn/skills/tencent-adm/ima-skills) 一致，均为 [ima-skills 1.1.10](https://app-dl.ima.qq.com/skills/ima-skills-1.1.10.zip)。压缩包 SHA256 为 `7e0d07cae0f98145dc5147e84b77bcc557e2fc4b256b08907922637952c20a7b`。在临时目录静态核对 `meta.json`、`SKILL.md`、`ima_api.cjs`、`notes/references/api.md` 和 `knowledge-base/references/api.md`。
- 腾讯 WeKnora [client.go](https://github.com/Tencent/WeKnora/blob/ace8175a4a50e46a7eec35e2a8bc7892ace72f86/internal/datasource/connector/ima/client.go) 与 [types.go](https://github.com/Tencent/WeKnora/blob/ace8175a4a50e46a7eec35e2a8bc7892ace72f86/internal/datasource/connector/ima/types.go) 及 [PR 3288](https://github.com/Tencent/WeKnora/pull/3288) 用于核对错误和子目录兼容。
- 社区 [Go 实现](https://github.com/steamwo/ima-mcp-server/blob/a414bfa5cad2fa16543a78cf58eedbd7a65ed7d4/internal/ima/api.go) 交叉核对操作顺序及关联字段。[TypeScript 实现](https://github.com/zhuobichen/zhaowen-mcp/tree/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp) 只参考工具分组，排除其标注的未公开接口。
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) server/client 2.6.0。`serveStdio` 的 [legacy 兼容](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients.html) 选项使用 `serve`。2025-11-25 使用 initialize，2026-07-28 使用 server/discover 和[逐请求元数据](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)。[协议测试](../test/protocol.test.mjs) 分进程验证两种入口，参数错误或未注册工具由 SDK 处理，执行错误使用 `isError` 和 `structuredContent.error`。

| 验证范围 | 对应测试 |
| --- | --- |
| 接口、分页与 ID | [读取](../test/read.test.mjs) · [写入](../test/write.test.mjs) |
| 错误处理与数据保护 | [传输](../test/http.test.mjs) · [脱敏](../test/redaction.test.mjs) |
| 两代协议与打包后入口 | [协议测试](../test/protocol.test.mjs) · [子进程冒烟](../scripts/smoke.mjs) |
