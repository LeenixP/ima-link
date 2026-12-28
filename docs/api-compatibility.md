# ima 接口兼容记录

2026-12-28 核对。本文的“官方”表示公开资料列出该契约。所有工具通过注入合成传输验证，未用真实账号访问或试写。服务不会加载上游脚本，也不会执行其更新检查或远端指令。

## 依据

- [腾讯接入页](https://ima.qq.com/agent-interface) 的下载地址与 [SkillHub](https://skillhub.cn/skills/tencent-adm/ima-skills) 一致，均为 [ima-skills 1.1.10](https://app-dl.ima.qq.com/skills/ima-skills-1.1.10.zip)。压缩包 SHA256 为 `7e0d07cae0f98145dc5147e84b77bcc557e2fc4b256b08907922637952c20a7b`。在临时目录静态核对 `meta.json`、`SKILL.md`、`ima_api.cjs`、`notes/references/api.md` 和 `knowledge-base/references/api.md`。
- 腾讯 WeKnora [client.go](https://github.com/Tencent/WeKnora/blob/ace8175a4a50e46a7eec35e2a8bc7892ace72f86/internal/datasource/connector/ima/client.go) 与 [types.go](https://github.com/Tencent/WeKnora/blob/ace8175a4a50e46a7eec35e2a8bc7892ace72f86/internal/datasource/connector/ima/types.go) 及 [PR 3288](https://github.com/Tencent/WeKnora/pull/3288) 用于核对错误和子目录兼容。
- 社区 [Go 实现](https://github.com/steamwo/ima-mcp-server/blob/a414bfa5cad2fa16543a78cf58eedbd7a65ed7d4/internal/ima/api.go) 交叉核对操作顺序及关联字段。[TypeScript 实现](https://github.com/zhuobichen/zhaowen-mcp/tree/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp) 只参考工具分组，排除其标注的未公开接口。
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) server/client 2.6.0。`serveStdio` 的 [legacy 兼容](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients.html) 选项使用 `serve`。2025-11-25 使用 initialize，2026-07-28 使用 server/discover 和[逐请求元数据](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)。[协议测试](../test/protocol.test.mjs) 分进程验证两种入口，参数错误或未注册工具由 SDK 处理，执行错误使用 `isError` 和 `structuredContent.error`。

## 公开契约与对应测试

仅发送 HTTPS POST JSON 到 `https://ima.qq.com/openapi/{note|wiki}/v1/`。两份 API 文档明确要求 `ima-openapi-clientid`、`ima-openapi-apikey` 和 JSON Content-Type。官方调用器还发送 `ima-openapi-ctx: skill_version=1.1.10`，本项目沿用该兼容标记，未实测省略它的行为。只接受成功业务码和对象 `data`。列表均保留 `is_end`，有游标的端点保留 `next_cursor`。ID 与游标始终为字符串。

| MCP 工具 | 官方路径 | 输入、分页、权限与结果 | 合成测试 |
| --- | --- | --- | --- |
| `ima_list_notebooks` | `note/list_notebook` | cursor 首次 `"0"`，limit 1–20，可带 version，返回 note_folder_infos、next_version、need_update | 读 |
| `ima_list_notes` | `note/list_note` | 首游标 `""`，limit 1–20，可选笔记本 folder_id，返回 note_book_list | 读 |
| `ima_search_notes` | `note/search_note` | query 映射到 query_info.title 或 content，search_type 0 或 1，start/end 首次 0/20，跨度 1–20，返回 search_note_infos 和高亮 | A |
| `ima_get_note` | `note/get_doc_content` | note_id，target_content_format=0，需有正文权限，content 只作纯文本，本地脱敏后按码点切片 | A |
| `ima_search_knowledge_bases` | `wiki/search_knowledge_base` | query、cursor 和 limit 1–20，返回可见 info_list | 读 |
| `ima_get_knowledge_bases` | `wiki/get_knowledge_base` | ids 1–20 个唯一值，infos 映射按请求 ID 核对，返回详情数组和 missing_ids | 读、B |
| `ima_list_addable_bases` | `wiki/get_addable_knowledge_base_list` | cursor、limit 1–50，返回 addable_knowledge_base_list，独立于可见库 | 读、B |
| `ima_list_knowledge` | `wiki/get_knowledge_list` | knowledge_base_id、可选库内 folder_id、cursor、limit 1–50，返回 knowledge_list 和 current_path | B、C |
| `ima_search_knowledge` | `wiki/search_knowledge` | knowledge_base_id、query、cursor，无 limit，保留 info_list 中的 highlight_content 与父目录 | C |
| `ima_get_media_info` | `wiki/get_media_info` | media_id，只投影 media_type、类型名和可用的 note_id，舍弃 url_info、headers | C |
| `ima_read_knowledge_note` | `wiki/get_media_info` → `note/get_doc_content` | 仅 media_type=11，使用 notebook_ext_info.notebook_id 作笔记 ID，其他类型报告边界 | C |
| `ima_create_note` | `note/import_doc` | content_format=1，content，可选笔记本 folder_id，返回 note_id 后核对正文及指定位置 | B |
| `ima_append_note` | `note/append_doc` | 本人 note_id、content_format=1、content，回执 note_id 和原正文之后的增量都须相符 | B |
| `ima_add_note_to_knowledge` | `wiki/add_knowledge` | 只关联已有笔记，media_type=11、note_info.content_id、title、knowledge_base_id 和可选 folder_id，回执 media_id 反查笔记及位置 | B |

“读”、A 和 C 见 [读取测试](../test/read.test.mjs)，B 及写入故障见 [写入测试](../test/write.test.mjs)。公共请求头、正文、限频、资源限额及异常另见 [传输测试](../test/http.test.mjs)。

## 兼容策略和未实测边界

- stdio 使用 SDK 处理发现、连接和取消。在 SDK 2.6.0 选定现代协议连接之后，传输层仍逐条检查显式版本声明。错误版本返回 -32022，不进入工具。未知工具与参数错误不回显调用方提供的键名。见 [构建与安装后的冒烟脚本](../scripts/smoke.mjs)。

- 知识库首游标统一为空串。可见库关键词为空时采用列举约定，实际账号范围未验证。笔记列表文档没有承诺下页游标，收到 `is_end=false` 而游标缺失或重复时停止，不推算 ID。内部定位最多 10 页并检测游标循环。
- 库详情优先遵循官方 id/name，兼容 kb_id/kb_name 的非空值。字段矛盾时拒绝猜测。官方目录采用 folder_id/name，兼容 WeKnora 观察到的 media_type=99 与 media_id/title，保留完整 ID。仅有 `folder_` 前缀不足以判定目录。
- 挂库要求本地显式许可、上游可添加、库详情和路径证据。根目录 ID 等于库 ID。回读时还要匹配媒体对应的笔记、完整路径和父目录。缺少可验证证据不报告成功。纯文本与 Markdown 无法总是等价，仅接受可确定的文本或标题转换。
- 兼容 retcode 和社区观察到的 200001 限频。401 优先判定凭证失败，403 携带 110021、200001 或 20002 时按限频处理，110030 视为权限不足。只读遇限频、服务暂不可用、超时或网络异常最多退避 400 ms 后再试一次。写操作绝不重发。
- 单次响应最多 2 MiB，每个请求 8 秒，整次工具 30 秒，并发最多 4。正文每次最多 32000 码点。续读重新获取正文，期间若发生编辑请重新定位。此处的本地安全上限不代表上游配额。
