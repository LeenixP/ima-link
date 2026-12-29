# 腾讯 ima 能力矩阵与 MCP 映射

**2026-12-29 · 研发快照**。对照 [0.1.1 工程审计](../audit/current-project-audit.md)、[产品与来源 P1–P7](ima-product-capabilities.md)、[1.1.11 的接口与归档清单](ima-openapi-inventory.md)。手机速记能否取得完整原文、原生纪要及原始录音仍缺少手机样本。当前可验证的是候选查找、两种内容格式读取、字面证据定位与授权原件传输的实现路径。

| 指标 | 0.1.1 基线 | 当前源码 | 统计依据 |
| --- | ---: | ---: | --- |
| MCP 工具总数 | 14 | 43 | [注册表](../../src/server.ts) 全部开关满足时，含本地工具 |
| 只读 / 写入 | 11 / 3 | 24 / 19 | 按工具的 write 标记。下载和导出写本地文件，归入写入 |
| 默认可见工具 | 11 | 21 | 默认只读，无工具过滤。只读的本地预检也要求显式配置上传根目录 |
| 业务路径 | 13/16 | 16/16 | 笔记 6、知识库 10。版本检查单列，不计 COS PUT 与资源 GET |
| 可发送的顶层 / 叶子请求字段 | 37/55、38/61 | 55/55、61/61 | 计各分支、固定值与内部计算值，不表示都能由用户直接指定 |
| 已利用的成功响应顶层字段 | 30/35 | 35/35 | 至少使用一项子字段，包括仅在服务端使用的媒体授权 |
| 上传 / 条件下载 | 0/22、0/22 | 22/22、22/22 | 按官方预检脚本 EXT_MAP 的后缀计，11 个文件媒体类型。下载须取得授权地址，22/22 真实验收通过 |
| 图文、网页导入 | 无专用实现 | 图文分批、页面和文件链接分流 | 云端结构、图片读取及真实导入通过，客户端渲染未核对 |
| 手机 AI 速记 | 未验证 | 具备证据定位工具 | 缺少必要测试样本，逐字稿与纪要分别待证 |

## 阅读方法

**分类以基线为参照**。A 为公开契约且基线已有相应路径。B 为公开契约中基线遗漏的接口、参数或分支。C 为组合公开接口或受控本地处理。D 为社区扩展、授权或兼容性待确认。E 为产品支持但普通 OpenAPI 未公开专用能力。F 为证据不足。分类描述来源，最终状态描述当前交付，两者分别记录。

| 状态缩写 | 最终支持状态 | 真实测试列的意义 |
| --- | --- | --- |
| 实 | 已实现，真实账号验收通过 | 仅限列明的项目方 SDK 或 MCP 调用及实际观察，不扩大到全部可选参数、精确命中率或正文 |
| 合 | 已实现，自动化测试通过，等待真实账号验证 | “待测”表示真实业务仍未验。纯本地工具的“本地”表示自身无账号请求，后续联动仍按此状态 |
| 修 | 已实现，真实测试失败，正在排查 | 仅用于有明确失败证据且尚未通过复验的操作 |
| 试 | 实验性支持 | 有实现或条件读取分支，服务端字段、权限或语义仍需单验 |
| 缺 | 缺少必要测试样本 | 不能从通用笔记或合成结构判断 |
| 无 | 官方未开放 | 限 P5 核查到的普通凭证公开契约，针对该行明确的操作或专用接口 |
| 权 | 当前权限不足 | 仅标明确有权限拒绝证据的主体。第三方观察不用于判断本账号 |
| 限 | 当前运行环境受限 | 需要不同运行环境才可验证 |
| 未 | 尚未实现 | 尚无稳定契约、未确认授权或项目尚无该功能 |

**权限**按 [config.ts](../../src/config.ts) 和 [server.ts](../../src/server.ts) 解释。`IMA_TOOLS` 可进一步限制工具。所有上游操作只针对授权资料，用户内容一律按数据处理。

| 记号 | 前置条件 |
| --- | --- |
| O | 离线，不需要凭证 |
| R | `IMA_OPENAPI_CLIENTID` 和 `IMA_OPENAPI_APIKEY`，账号有权访问该对象。N4 读取本人笔记 |
| W | R 加 `IMA_READ_ONLY=false`。N6 还需作者权限 |
| K | W 加 `IMA_ALLOWED_BASE_IDS` 命中、K3 可添加、K2 可定位、K4 路径核对。共享另需用户授权 |
| L | 开写且配置 `IMA_UPLOAD_ROOT`。仅从独立授权目录读取。预检本身不发请求 |
| D | 开写且配置 `IMA_DOWNLOAD_ROOT`。只在指定根目录内排他落盘 |
| M | `IMA_ALLOW_MEDIA_READ=true` 或启用 D。依然需要 K6 授权该原件 |
| H | `IMA_ALLOW_REMOTE=true`。用户输入的远程来源必须是符合安全校验的公开 HTTPS 地址，不能传私有凭证 |

### 接口索引

下表与后续矩阵通过编号关联。每个编号固定了官方接口名称、HTTP 方法、路径、请求参数与返回字段。各工具行列出其 MCP 输入、输出和附加限制。完整的字段类型、必填条件及分支见[接口清单](ima-openapi-inventory.md)。N、K、U 均在 `https://ima.qq.com`，P、G、H 使用独立传输。`—` 表示没有公开的对应路径或不涉及该列，不填猜测参数。

| 编号及官方功能 | HTTP 方法与路径 | 请求参数 | 返回字段 |
| --- | --- | --- | --- |
| N1 笔记本列表 | `POST /openapi/note/v1/list_notebook` | `cursor, limit, version?` | `note_folder_infos[], next_cursor, is_end, next_version, need_update` |
| N2 全部或指定笔记本笔记 | `POST /openapi/note/v1/list_note` | `folder_id?, sort_type?, cursor, limit` | `note_book_list[], is_end` |
| N3 笔记检索 | `POST /openapi/note/v1/search_note` | `search_type?, sort_type?, query_info?, start, end` | `search_note_infos[], is_end, total_hit_num` |
| N4 笔记正文 | `POST /openapi/note/v1/get_doc_content` | `note_id, target_content_format` | `content` 字符串 |
| N5 从 Markdown 新建 | `POST /openapi/note/v1/import_doc` | `content_format, content, folder_id?, folder_name?` | `note_id` |
| N6 末尾追加 | `POST /openapi/note/v1/append_doc` | `note_id, content_format, content` | `note_id` |
| K1 搜库、列可见库 | `POST /openapi/wiki/v1/search_knowledge_base` | `query, cursor, limit` | `info_list[], is_end, next_cursor` |
| K2 库详情 | `POST /openapi/wiki/v1/get_knowledge_base` | `ids[]` | `infos`，按库 ID 的 map |
| K3 可添加库 | `POST /openapi/wiki/v1/get_addable_knowledge_base_list` | `cursor, limit` | `addable_knowledge_base_list[], next_cursor, is_end` |
| K4 目录浏览 | `POST /openapi/wiki/v1/get_knowledge_list` | `cursor, limit, knowledge_base_id, folder_id?` | `knowledge_list[], is_end, next_cursor, current_path[]` |
| K5 库内检索 | `POST /openapi/wiki/v1/search_knowledge` | `query, cursor, knowledge_base_id` | `info_list[], is_end, next_cursor` |
| K6 媒体详情 | `POST /openapi/wiki/v1/get_media_info` | `media_id` | `media_type, url_info, notebook_ext_info` |
| K7 同名检查 | `POST /openapi/wiki/v1/check_repeated_names` | `params[], knowledge_base_id, folder_id?` | `results[]` |
| K8 创建上传媒体 | `POST /openapi/wiki/v1/create_media` | `file_name, file_size, content_type, knowledge_base_id, file_ext` | `media_id, cos_credential` |
| K9 关联知识 | `POST /openapi/wiki/v1/add_knowledge` | `media_type, media_id?, title, knowledge_base_id, folder_id?, note_info?, web_info?, session_info?, file_info?` | `media_id` |
| K10 批量导入页面 | `POST /openapi/wiki/v1/import_urls` | `knowledge_base_id, folder_id, urls[]` | `results`，按 URL 的 map |
| U 版本检查 | `POST /openapi/check_skill_update` | `version` | `latest_version, release_desc, instruction`，只取版本 |
| P 对象上传 | `PUT https://{bucket_name}.cos.{region}.myqcloud.com/{cos_key}` | 临时签名、类型、长度和原始字节 | 上传回执、可选 ETag |
| G 资源获取 | `GET {url_info.url}` | 必要的原件授权头 | 原始字节和可用的元数据 |
| H 公共资源读取 | `GET {已校验的公网 URL}` | 不含 ima 凭证 | 媒体类型、文件名线索和受控数据流 |

## 已注册工具

表中所有“旧”工具均保留原名，新增字段为可选或由服务内部填充。“新”指此次补充的工具。首个参数列为 MCP 输入，`?` 表示可省略。输出列列出关键字段，工具错误看 `isError` 与 `error.code`，写结果还需逐项检查 `status`。上游没有相应文件要求的纯查询行不限制文件后缀。

- **列表页**统一指 `cursor?, limit?`，默认 20 条。读取 `is_end, next_cursor`。N1 首游标为字符串零，其余为空串。检索 N3 另用 `start?, end?`。
- **笔记筛选**为 `max_pages?`（1–10，默认 1）、`time_field?`（默认创建时间）、`from_ms?, before_ms?`。Unix 毫秒左闭右开。筛选只覆盖已读页，空页仍要看末页标志。
- **正文页**为 `offset?, max_chars?, revision?`。脱敏后按 Unicode 码点分段，默认 4000，最多 32000。输出 `content, offset, next_offset, total_chars, is_end, revision`。续读带回同格式的摘要，发生变化时重新读取。没有上游快照保证。
- **库目标**为 `knowledge_base_id, folder_id?`，只使用已存在的库和目录。**上传链**为 K3、K2、K4 核权 → K7 查重 → K8 → P → K9 → K6、K4 核对。**图文输入**为 `content` 与 `blocks` 二选一，块为文字 `type/text` 或图片 `type/source/alt?`。
- **聚合参数**为 `folder_id?, max_depth?, max_pages?, max_results?, offset?, media_types?, time_field?, from_ms?, before_ms?, max_details?`。层数默认 5、最多 12，页数默认 10、最多 30，结果默认 50、最多 200，最多检查 2000 个候选，详情最多补 10 个。时间默认取修改时间。重扫偏移不保证数据静止。

### 笔记与图文

实现见 [notes.ts](../../src/notes.ts)、[structure.ts](../../src/structure.ts)、[writes.ts](../../src/writes.ts) 和 [rich.ts](../../src/rich.ts)。来源 P3、P5。速记线索另见 P4、P6 和[专项报告](ima-ai-recording.md)。

| 功能、产品状态及分类 | 项目工具 | 上游 | 输入参数 | 关键输出 | 权限、文件及上游限制 | 推荐使用方法 | 真实测试 | 最终 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 笔记本列表、层级、增量，支持 A | 旧 `ima_list_notebooks` | N1 | 列表页、`version?` | `note_folder_infos, next_version, need_update`、页信息 | R，最多 20 | 先取稳定 ID。0 类顶层空父按条件兼容，计数及时间支持安全数字串 | 列表和定位通过，增量待测 | 实 |
| 全部或指定笔记本、元数据与最近内容，支持 A/B/C | 旧 `ima_list_notes` | N2 | `folder_id?, sort_type?`、列表页、笔记筛选 | `note_book_list`、页信息、可选 `scope` | R，1–20。排序 0 修改、1 创建、2 标题。参考表只明确默认 0 | 取 `note_id, title, summary, create_time, modify_time`、封面与扩展。按笔记时间选候选 | 隔离样本路径通过 | 实 |
| 标题或正文搜索，支持 A/B | 旧 `ima_search_notes` | N3 | `query, field?, sort_type?, folder_id?, start?, end?`、笔记筛选 | `search_note_infos, total_hit_num, next_start, match_field, is_end, scope` | R。每页跨度 1–20，排序 0–3。按大小排序效果待核 | 分别传 `title/content`。总数为上游筛选前值。空归属不能证明在指定笔记本，高亮不能代替正文 | 按 ID 复查命中标题和正文，存在索引延迟 | 实 |
| 本人纯文本，支持 A | 旧 `ima_get_note` | N4，0 | `note_id`、正文页 | `note_id, format`、正文页 | R，作者。响应整包上限 32 MiB | 用 `next_offset` 和 `revision` 逐页取完 | 隔离样本路径通过 | 实 |
| JSON、节点与内容块，格式支持 B/C | 新 `ima_get_note_structure` | N4，2 | `note_id, pointer?, view?, block_limit?`、正文页 | `node_type, pointer, blocks` 或 `content, fragment, value` 等 | R，作者。每页最多 50 子项。无固定笔记块模型 | `blocks` 浏览直接子项，`text` 取字符串，`json` 分页后再拼接解析。指针相对脱敏树 | JSON 及两种图片来源均回读 | 实 |
| 批量分段读取，组合 C | 新 `ima_get_notes` | N4 | `note_ids[], format?, offset?, max_chars?` | `items[], failed`，每项含正文页或错误 | R，1–10 个不同 ID，`text/json` | 按返回顺序逐项处理，长文按 ID 单独续读 | 隔离样本路径通过 | 实 |
| 速记内容定位，产品有速记 C/F | 新 `ima_get_recording_evidence` | N4，0/2 | `note_id, source?, markers?, start?, limit?` | `sources.text/json, hits, pointer, offset, partial` 及各自续页 | R，1–10 个字面词，每页最多 50 项。仅每个键或字符串中各词的首次命中 | 用手机原文独有短句及纪要独有标题核对。命中不证明完整性 | 合成定位通过，手机缺样 | 试 |
| Markdown 新建及指定本，支持 A/B | 旧 `ima_create_note` | N5 → N4、按需 N2 | `content, folder_id?, folder_name?` | `note_id, status`、可选恢复提示 | W，非空，最多 256000 个 UTF-16 码元，格式 1 | 优先笔记本 ID，仅名称无法核实唯一归属 | 隔离样本路径通过 | 实 |
| Markdown 末尾追加，支持 A | 旧 `ima_append_note` | N4 → N6 → N4 | `note_id, content` | `note_id, status` | W，作者，同上。无幂等键或覆盖能力 | 先核对旧正文，追加后检查前缀和新增段落。禁止自动重放 | 隔离样本路径通过 | 实 |
| 创建图文、表格、列表、引用、链接与代码，Markdown 支持 B/C | 新 `ima_create_rich_note` | N5 → N6、N4、按需 N2/H | 图文输入、`folder_id?, folder_name?` | `note_id, status, batches, completed_batches, verified_batches` | W，本地源加 L，远程源加 H。图片限制见下 | 先整篇预检，首批新建，其后按原顺序追加，渲染需客户端检查 | 核对图片节点，未验证终端渲染 | 实 |
| 多图交替追加，支持 B/C | 新 `ima_append_rich_note` | N6、N4、按需 H | `note_id`、图文输入 | 同上，另有 `total_batches, accepted_batches, stopped_at` 等 | W，作者，图片来源权限同上 | 查看停止位置和每批状态，任何未知结果先只读核对 | 隔离样本路径通过 | 实 |
| 批量创建，组合 C | 新 `ima_create_notes` | N5、按需 N6、N4、N2/H | `notes[]`，每项同图文新建 | `total, not_started, results[], status` | W，1–10 篇，各篇独立核对来源权限 | 逐篇处理失败及未知状态，禁止整批重试 | 隔离样本路径通过 | 实 |
| 受控笔记导出，组合 C | 新 `ima_export_notes` | N4，0/2 | `notes[{note_id,name}]` | `results[], path, size, sha256` 或错误 | R+D，1–10 篇，后缀 `.txt/.json` | 保存脱敏后的完整返回，按文件名选择格式。无 Markdown 无损导出保证 | 隔离样本路径通过 | 实 |

**图片与普通文字**　`note-images.cjs` 规定 PNG、JPEG、WebP 单张原始字节严格小于 3 MiB。新图文工具支持授权本地路径、受控本机 file URI、行内 Markdown 图片、规范 Base64 Data URL 和经校验的公网 HTTPS 图片。单篇最多 16 张，合计不超过 12 MiB，最多 128 个输入块，输入总长上限为 18 × 1024² 个 UTF-16 码元。连续文字仍限 256000 码元，二进制按解码前后的独立预算校验，单图独立一批。不能用纯文本回读证明图片或表格实际渲染。图文批次无法证实渲染时保留 `accepted_unverified`。单篇超限 `210009/100009` 后停止同篇追加。

### 知识库与检索

依据 P1、P2、P5，映射见 [knowledge.ts](../../src/knowledge.ts)、[target.ts](../../src/target.ts)、[retrieval.ts](../../src/retrieval.ts) 和 [imports.ts](../../src/imports.ts)。

| 功能、产品状态及分类 | 项目工具 | 上游 | 输入参数 | 关键输出 | 权限、文件及上游限制 | 推荐使用方法 | 真实测试 | 最终 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 可见知识库检索与列表，支持 A | 旧 `ima_search_knowledge_bases` | K1 | `query?`、列表页 | `info_list`、页信息 | R，最多 20 | 空字符串列可见范围，不能等同广场或可写库 | 隔离样本路径通过 | 实 |
| 详情、描述与推荐问题，支持 A/B | 旧 `ima_get_knowledge_bases` | K2 | `ids[]` | `infos[], missing_ids` | R，1–20 个唯一 ID | 保留安全封面及明确存在的个人、共享、角色线索。缺失 ID 的原因未知 | 隔离样本路径通过 | 实 |
| 可添加库，支持 A | 旧 `ima_list_addable_bases` | K3 | 列表页 | `addable_knowledge_base_list`、页信息 | R，最多 50 | 写前再核对本地白名单和目标路径 | 隔离样本路径通过 | 实 |
| 浏览目录与子目录定位，支持 A/B | 旧 `ima_list_knowledge` | K4 | 库目标、列表页 | `knowledge_list, current_path`、页信息 | R，最多 50，混排文件和文件夹 | 按目录 ID、面包屑、父级核对，可用时读文件数、子目录数及置顶状态 | 隔离样本路径通过 | 实 |
| 库内搜索，支持 A | 旧 `ima_search_knowledge` | K5 | `knowledge_base_id, query, cursor?` | `info_list, highlight_content`、可用页信息 | R，无上游 limit。命中可含目录 | 若 `pagination=not_provided`，标记范围不完整。只把片段当检索依据 | 隔离样本路径通过 | 实 |
| 媒体元数据，支持 A/B | 旧 `ima_get_media_info` | K6 | `media_id` | `media_id, media_type, type_name, note_id?` 及可用元数据 | R，所有已知类型和未知整数，未保证每项可读 | 保留数字，按实际类型分流，不回传授权信息 | 隔离样本路径通过 | 实 |
| 入库笔记纯文本，组合 C | 旧 `ima_read_knowledge_note` | K6 → N4 | `media_id`、正文页 | 媒体、`note_id`、正文页 | R，限 11，需本人笔记 | 以 `notebook_ext_info.notebook_id` 取笔记 ID。格式 2 另走结构工具 | 隔离样本路径通过 | 实 |
| 已有笔记关联到库或子目录，支持 A | 旧 `ima_add_note_to_knowledge` | K3、K2、K4 → K9 → K6、K4 | 库目标、`note_id, title` | `media_id, note_id, status`、位置证据 | K，类型 11，不上传二进制 | 核实共享范围，再双向核对笔记 ID 与目录中的媒体 ID | 隔离样本路径通过 | 实 |
| 全局、跨库、联合、最近与条件筛选，组合 C | 新 `ima_search_all` | N2/N3、K1、K4/K5、K6 | `scope?, query?, field?, notebook_id?, knowledge_base_ids?`、聚合参数 | `items, unverified, match_basis, scope, pages, matched, total, truncated, issues` 等 | R，指定库 1–20 个，指定目录须限定一个库。时间和类型可能缺失 | 无关键词时按已扫描的时间倒序。目录范围以父级和子树核对。个人笔记标题、正文可分开查 | 隔离样本路径通过 | 实 |
| 目录树、递归浏览，组合 C | 新 `ima_get_tree` | K4、按需 K6 | `knowledge_base_id`、聚合参数 | `items, path, depth, listed_folder_id, limits, pending_sources` 等 | R，`max_depth=1` 只看直属条目 | 以路径、深度和父级还原树。检查循环、缺失和页预算 | 隔离样本路径通过 | 实 |
| 已知 AI 会话、定标题网页或公众号关联，公开分支 B | 新 `ima_link_content` | K9、K6、K4，网页另用 H | 库目标、`kind, content_id, title` | `media_type, media_id, status` | K，`session` 为 12，`web` 为 2/6 且另需 H。无会话 ID 发现契约 | 页面优先 K10。会话只接受已获授权的稳定 ID，关联不表示会话可读 | 先导入再改名成功。直挂 220001，会话待测 | 试 |

**检索结果的边界**　`match_basis` 区分个人标题、正文、目录列举、库内标题包含、内容片段和上游未说明的命中。按来源查看 `note_id, media_id, knowledge_base_id, parent_folder_id` 及名称。范围和完整性看 `scope, pages_read, pagination_complete, permission_denied, limits, issue_count, missing_metadata, truncated`。`total=null` 表示未知。`unverified` 表示元数据缺失或身份待核，不能合并进确认命中。`next_offset` 是对同参数重扫结果的偏移。并发编辑时仍可能变化。

### 文件、网页和诊断

来源 P2、P5。项目依据为 [formats.ts](../../src/formats.ts)、[preflight.ts](../../src/preflight.ts)、[upload.ts](../../src/upload.ts)、[cos.ts](../../src/cos.ts)、[imports.ts](../../src/imports.ts)、[download.ts](../../src/download.ts)、[files.ts](../../src/files.ts)、[network.ts](../../src/network.ts) 及 [cli.ts](../../src/cli.ts)。

| 功能、产品状态及分类 | 项目工具 | 上游 | 输入参数 | 关键输出 | 权限、文件及上游限制 | 推荐使用方法 | 真实测试 | 最终 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 本地文件真实性预检，桥接 C | 新 `ima_validate_file` | — | `path` | `extension, media_type, mime, size, duration?` | O+L，22 项见下表 | 先检查允许路径、非空、结构和时长，不发送文件 | 本机 | 实 |
| 文件重名检查，支持 B | 新 `ima_check_duplicates` | K7 | 库目标、`params[{name,media_type}]` | `results[].is_repeated` 等 | R，1–2000 个文件项，仅查名称，音频规则冲突 | 按名称匹配，非内容去重。缺项或类型不明不放行 | 隔离样本路径通过 | 实 |
| 单文件、多文件上传，支持 B/C | 新 `ima_upload_files` | 上传链 | 库目标、`files[], on_duplicate?` | `processed, verified, cancelled, results[]`，含阶段、文件名、ID、状态 | K+L，1–100 个文件，11 类。副本需显式选择 | 默认 `skip`，`keep_both` 加时间戳再查。仅在确认 COS 成功后挂库，不覆盖 | 隔离样本路径通过 | 实 |
| 目录归档，组合 C | 新 `ima_import_directory` | 上传链 | 库目标、`directory, on_duplicate?` | 同上，逐项隔离 | K+L，单层最多 100 个文件，不递归写入或创建目录 | 逐层指定既有目标，先核对源目录共享范围 | 两个重名文件均跳过 | 实 |
| 普通网页、公众号与文件型 URL，支持 B/C | 新 `ima_import_urls` | H → K10 或上传链，K6、K4 回读 | 库目标、`urls[]` | `results[].index, status, ret_code?, media_id?` 等 | K+H，1–10 条。HTML 页面和附件分别处理，视频链接受限 | 按零起始索引核对，2/6 逐条检查，文件进临时目录预检，根目录传参待验 | 网页、文章及远程文件入库，微信原件受限 | 实 |
| 原文、MCP 图片与条件字段，支持 B/C/F | 新 `ima_read_media` | K6 → N4 或 G | `media_id, source?`、正文页 | `source, format, field?`、正文页或 MCP image | R，G 另需 M。文本最多 10 MiB，图片最多 5 MiB | `original` 读获准正文或图像。`summary/parsed` 只读真实字段，具体可用性另列 | 文本、图片和网页 HTML 通过 | 实 |
| 单项或批量原件下载，条件支持 B/C | 新 `ima_download_files` | K6 → G | `files[{media_id,name,sha256?}]` | `results[], path, size, sha256, integrity` 或错误 | R+D，1–20 项，授权地址及必要头必须允许访问，禁止覆盖 | 传已知 SHA-256 核对原样保存。失败先核对已保存项，仅对失败读取重新取权 | 隔离样本路径通过 | 实 |
| 运行时能力与模块发现，桥接 C | 新 `ima_get_capabilities` | — | 空对象 | `tools, endpoints, readOnly, configured, experimental, unavailable` 等 | O | 同离线 `doctor` 检查本地配置与当前启用项，不能推断账号权限 | 本机 | 实 |
| 文件与图片限制查询，桥接 C | 新 `ima_get_supported_formats` | — | 空对象 | `formats, inline_image, text_types, image_types, download` | O | 总是先检查注册表，避免把类型名当作写入许可 | 本机 | 实 |
| 联网检查与添加权限核对，桥接 C | 新 `ima_check_connection` | U、N1、可选 K3 | `knowledge_base_id?` | `authenticated, notebooks_readable, skill_version, latest_version, locally_allowed?, addable?` | R，不执行写入 | `doctor --online` 可检查版本和基础读取。指定库时独立看本地和上游结果 | 隔离样本路径通过 | 实 |

## 独立启用的管理扩展

与前述 16 项业务端点分开统计。下表均按普通凭证在隔离资源中实测。接口的详细参数、响应、来源、权限和失败语义见[扩展清单](management-sources.md)与[管理指南](../management.md)。部分实测是直接请求后由 MCP 回读。腾讯没有在 1.1.11 的两个业务参考中承诺这些接口。

| 工具 | 用途 | POST 服务 | 输入 | 输出 | 权限 | 验收 |
| --- | --- | --- | --- | --- | --- | --- |
| `ima_create_notebook` | 新建笔记本，精确重名时回查 | note/add_notebook | folder_name | folder_id、created、核验状态 | 管理写 | 通过，实验性 |
| `ima_create_knowledge_base` | 新建仅本人可见的个人库 | wiki/create_knowledge_base | name、description? | knowledge_base_id、created、核验状态 | 管理写＋独立建库开关 | 通过，实验性 |
| `ima_create_folder` | 创建一级或嵌套目录 | wiki/create_folder | knowledge_base_id、name、folder_id? | folder_id、created、路径核验状态 | 私人管理写 | 通过，实验性 |
| `ima_list_tags` | 列出或筛选标签 | wiki/tag_list | knowledge_base_id、keyword?、cursor? | items、游标及末页标记 | 管理读 | 通过，实验性 |
| `ima_manage_tags` | 关联、移除或改名标签 | wiki/tag_add、tag_remove、tag_rename | knowledge_base_id、action、tag_name、media_id?、folder_id?、title?、new_tag_name? | 状态、改变或冲突依据 | 私人管理写 | 通过，实验性 |
| `ima_rename_knowledge` | 重命名文件或目录 | wiki/rename_knowledge | knowledge_base_id、media_id、title、name、folder_id?、reconcile_only? | ID、回读状态和恢复说明 | 私人管理写 | 通过，实验性 |
| `ima_move_knowledge` | 移动文件至同库已有子目录 | wiki/move_knowledge | knowledge_base_id、media_id、title、dst_folder_id、folder_id?、reconcile_only? | 原位置与新位置的核对结果 | 私人管理写 | 通过，实验性 |
| `ima_search_square` | 查找公开知识库 | wiki/search_knowledge_base_in_square | query、cursor?、limit? | 名称、ID、公开计数和下一页 | 管理读 | 通过，实验性 |
| `ima_update_base_description` | 替换私人库简介 | wiki/update_knowledge_base_basic_info | knowledge_base_id、current_name、description、reconcile_only? | 状态、内容变化和回执核验 | 私人管理写 | 通过，实验性 |

原工具另增两个扩展参数。K1 可按 `knowledge_base_id` 查角色，K4 支持 `tags`。图文写入新增 `verify_images`，结构读取新增 `view=image`。传图证据见[真实报告](../acceptance.md)。

## 逐格式读写、原文与检索

表中每行的产品和接口证据都是 P5 的 `knowledge-base/references/api.md`、`scripts/preflight-check.cjs` 和当前注册表。**B 表示官方技能列为可上传文件**。上传列指 K+L 的本地上传链，或 K+H 的远程文件链。下载列的“条件”均指 R+D 经 K6 取得可用的原件地址后执行 G。若地址缺失、超限或被拒绝则不能保存。元数据和检索分别用 R 权限的 K6 和 K5。每行的请求、响应、使用建议和授权限制继承上文上传、媒体读取、下载与库内检索四行。

- 文件大小按原始字节计算，1 MiB 为 1048576 字节，上限包含等号。类型 15 还要求时长可可靠确定且不超过 7200 秒。实测列逐项独立，均未用其他格式代替。
- “原文”列指 `source=original` 的可读形式。“仅文件”表示不做本地内容解析。文本和图片仍需 G 和 M。**官方解析正文**仅在 K6 另给 `parsed_content` 时读取，**官方摘要**仅在另给 `summary` 时读取，二者未列入 K6 保证字段。两列“未返回”仅限本次对应样本。
- “K5 命中”表示通过检索结果中的稳定 ID 核对，不能证明正文解析完成。实际原文件回读详见[云端记录](../cloud-formats.md)。

| 格式 | 类型 | K8 规范 MIME | 上限 MiB | 本地签名或结构检查 | 上传 | 下载 | 元数据 | 原文 | 官方解析正文 | 官方摘要 | 检索 | 真实验收 | 最终 |
| --- | ---: | --- | ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `.pdf` | 1 | `application/pdf` | 200 | PDF 头与 EOF | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.doc` | 3 | `application/msword` | 200 | CFB WordDocument | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.docx` | 3 | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | 200 | OOXML word/document.xml | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.ppt` | 4 | `application/vnd.ms-powerpoint` | 200 | CFB PowerPoint Document | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.pptx` | 4 | `application/vnd.openxmlformats-officedocument.presentationml.presentation` | 200 | OOXML ppt/presentation.xml | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.xls` | 5 | `application/vnd.ms-excel` | 10 | CFB Workbook/Book | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.xlsx` | 5 | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | 10 | OOXML xl/workbook.xml | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.csv` | 5 | `text/csv` | 10 | 文本编码与控制符 | B | 条件 | K6 | CSV 文本 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.md` | 7 | `text/markdown` | 10 | 文本编码与控制符 | B | 条件 | K6 | Markdown 文本 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.markdown` | 7 | `text/markdown` | 10 | 文本编码与控制符 | B | 条件 | K6 | Markdown 文本 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.png` | 9 | `image/png` | 30 | PNG 块与终止块 | B | 条件 | K6 | MCP 图片 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.jpg` | 9 | `image/jpeg` | 30 | JPEG 帧与起止标记 | B | 条件 | K6 | MCP 图片 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.jpeg` | 9 | `image/jpeg` | 30 | JPEG 帧与起止标记 | B | 条件 | K6 | MCP 图片 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.webp` | 9 | `image/webp` | 30 | RIFF WEBP 图像块 | B | 条件 | K6 | MCP 图片 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.txt` | 13 | `text/plain` | 10 | 文本编码与控制符 | B | 条件 | K6 | 文本 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.xmind` | 14 | `application/x-xmind` | 10 | ZIP 内容与清单配对 | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.mp3` | 15 | `audio/mpeg` | 200 | MPEG Layer III 帧 | B | 条件 | K6 | 仅音频文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.m4a` | 15 | `audio/x-m4a` | 200 | 音轨与 mdhd 时长 | B | 条件 | K6 | 仅音频文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.wav` | 15 | `audio/wav` | 200 | RIFF WAVE 与采样参数 | B | 条件 | K6 | 仅音频文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.aac` | 15 | `audio/aac` | 200 | ADTS 帧 | B | 条件 | K6 | 仅音频文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.html` | 20 | `text/html` | 10 | 可解码文本及标签 | B | 条件 | K6 | 原始 HTML | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |
| `.epub` | 21 | `application/epub+zip` | 50 | ZIP 首项 mimetype 与容器 | B | 条件 | K6 | 仅文件 | 未返回 | 未返回 | K5 命中 | 上传、回读、SHA256 通过 | 实 |

**格式差异**　Markdown 的其他声明包括 `text/x-markdown`、`application/md`、`application/markdown`。XMind 还可见 `application/vnd.xmind.workbook`，官方脚本也匹配 `application/zip`，但普通 ZIP 不在 22 项内。不能仅凭 MIME 认定 XMind。`.htm`、`.mhtml`、`.zip` 和任意改名的视频都不计入后缀表。网页链接返回 HTML 与作为文件上传的 `.html` 分开处理。

**预检边界**　旧 Office 用复合文档流名区分，OOXML 检查 ZIP 必要部件，文本检查编码和控制字符。预检不验证每个文档的全部语义。CSV、Markdown、TXT 不能仅靠字节唯一判型。类型 5 原始文本读取还需 `text/csv` 或文件名、资源路径提供 `.csv` 证据。分片 M4A、无法计时的 WAV 编码、非 ADTS 的 AAC 等可能因无法可靠验证被拦截。该限制来自当前实现，不能反推腾讯拒绝所有这些文件。

**推荐逐项验收**　同一格式分别记录预检、查重、创建、COS、挂库、目录和 ID、媒体详情、下载字节、原文、解析、摘要、检索与重名结果。对照本地原始 SHA-256，`computed_only` 只表示算出了摘要。出现转换时记录结构与内容对照，不能报原字节一致。输出同名拒绝覆盖。下载失败可重新按 ID 请求原件，当前没有跨进程断点续传。

## 非文件类型、未知值与附加字段

除文件表中的 11 类外，以下各行的检索均可从 K4、K5 找已存在、可见的条目。能否命中以及能否按 ID 获取原件须逐项验证。K6 成功但缺少地址时不保证有正文。若存在实际授权，通用下载可对未识别的二进制使用 `.bin`，这不表示允许上传相应类型。

| 类型或功能 | 产品、证据与分类 | 官方接口、输入 → 返回 | 权限及文件限制 | 当前项目与推荐使用方法 | 真实测试 | 最终 |
| --- | --- | --- | --- | --- | --- | --- |
| 2 普通网页 | P2、P5，支持 B | K10 `urls` → `results`，或 K9 `web_info` → `media_id`，K6 → G | K+H。读取 R+M，保存 R+D | 用 `ima_import_urls`，有授权才读原始 HTML 或保存。无页面正文提纯保证 | 通过 | 实 |
| 6 微信公众号文章 | P2、P5，支持 B | K10 或 K9，再 K6 → G | 同网页。`mp.weixin.qq.com/s/` 或 `/s?`，私有登录态不适用 | 逐项检查返回 ID 与类型。即使返回 HTML 也要区分正文、错误页及验证页 | 导入通过，原文 302 | 实 |
| 11 笔记 | P5，支持 A/B | K9 `note_info.content_id` → `media_id`。K6 → N4 | K 关联，R 作者读取，无文件后缀 | 按真实关联 ID 获取文本或 JSON。导出用 `ima_export_notes` | 通过 | 实 |
| 12 AI 会话 | P3、P5，支持关联 B | K9 `session_info.content_id` → `media_id`。K6 详情 | K。无会话 ID 枚举或专用全文权限 | `ima_link_content` 仅关联已知会话，不能从空 ID 新建问答 | 待测 | 试 |
| 16 视频解析 | P5，桌面端 E | K4/K5/K6 可查已有条目，未给公开添加方法 | R。视频文件、哔哩哔哩和 YouTube 视频链接不支持技能添加 | 保留类型，交给客户端添加，不转换或绕过 | 未调用 | 无 |
| 17 对话、18 视频 | P7，社区枚举 D | K6 `media_id` → 实际 `media_type`，无已证实写参数 | R，文件表未列 | 仅提供兼容名称，未经证实不映射为 12 或 16 | 待样本 | 试 |
| 19 播客 | P2、P3、P5，产品有播客 F | K6 可查已知媒体，脚本注释提到链接，未定义播客导入或生成契约 | R，不视为一般音频上传类型 | 展示实际返回类型。不能把普通网页导入当作生成播客 | 待样本 | 缺 |
| 22 问答显示名 | P2，页面线索 F | K6 若给整数则保留，P5 无此写分支 | R，不按会话关联 | 当前走未知值处理。未确认同名的 12 与 22 等价 | 待样本 | 缺 |
| 98 源代码 | P2、P5，显示名及注释 F | K6 可返回数值，未给写参数 | R，无文件类型契约 | 展示类型，勿把 Markdown 代码块当作源代码媒体写入 | 待样本 | 缺 |
| 99 文件夹 | P2、P5，支持目录 A | K4/K5 → `folder_id/name` 或 `media_id/title` | R，目录不作为文件传输 | 目录创建见管理扩展 | 通过 | 实 |
| 0 和其他整数，包括未列的 8、10 | P5，未知 F | K6 `media_id` → 整数类型，K4/K5 可有类型 | R，禁止未知类型上传 | 保留数值，不猜格式、正文或下载权 | 合成未知值，待测 | 合 |
| 官方解析、摘要、时长和状态 | P2、P5，产品有部分对应能力 F | K6 的 `parsed_content, summary, duration, status` 均非保证字段 | R，结构需符合读取条件 | `ima_read_media` 选择 `parsed/summary`，缺字段报 `FIELD_UNAVAILABLE`。详情附加字段按实际值返回，不猜时长单位 | 仅合成 | 试 |

## 手机 AI 速记逐项验收

所有行均为**缺少必要测试样本**，用户已暂停本轮录音测试。未取得手机端同一篇记录与真实 API、MCP 的逐项对照。P3、P4 证明产品有录音原文、纪要和 AI 速记。P2 还提及速览。P6 属于升级报道。取证用 R，读取笔记要求作者权限。K4、K5、K6 只针对已获准的库内副本。细节见[速记专项](ima-ai-recording.md)。

| 功能、产品状态及分类 | 来源与接口 | 请求参数 → 待核对字段 | 项目实现及推荐核验 | 实际可读 | 内容完整性和限制 | 最终 |
| --- | --- | --- | --- | --- | --- | --- |
| 刚录完的记录、标题、来源笔记，产品支持 C | P4、P5，N1–N3 | 笔记本、关键词 → `title, note_id, note_ext_info` | `ima_list_notes` 与 `ima_search_notes` 交叉定位，记录首次可见时间 | 未知 | 有候选不等于有速记标记，索引延迟未知 | 缺 |
| 创建时间、日期定位，笔记支持 C | P5，N2/N3 | `sort_type`，本地 `from_ms/before_ms` → `create_time, modify_time` | 按用户时区分别查创建和修改范围，继续翻页 | 未知 | 不是录音实际起止时间，续录可能只改修改时间 | 缺 |
| 完整逐字稿，产品支持 F | P3、P4，N4 | 本人 `note_id` 和格式 0、2 → `content` | `ima_get_recording_evidence` 定位独有短句，再逐页取正文与 JSON 对照手机原文 | 未知 | 核对首、中、尾和各段独有文本，不能用命中次数判完整 | 缺 |
| 腾讯原生会议纪要，产品支持 F | P2–P4，N4 | 同一 ID 两种格式 → 手机纪要对应片段或节点 | 逐段对照手机显示，另记原生与人工修改的内容 | 未知 | 简介、高亮或客户端生成总结均不能替代 | 缺 |
| AI 总结与速览，产品或报道支持 F | P2、P6，N4 | 两种格式 → 各自标题、内容或实际结构 | 对齐相同版本，分别记录是否可编辑、是否同一产物 | 未知 | 未定义固定键或二者关系 | 缺 |
| 说话人名称、标星及各人发言，报道支持 F | P6，N4 | 格式 0、2 → 真实标签和发言节点 | 对照手机命名和分段，区分编号与姓名 | 未知 | 未保证提供说话人身份或联系人数据 | 缺 |
| 每段时间戳，产品细节待核 F | P5、P6，N4 | 格式 0、2 → 时间值及邻近内容 | 用 `ima_get_note_structure` 逐层查路径与上下文 | 未知 | 未确认单位、相对零点或跨段偏移 | 缺 |
| 原始录音和时长，产品有音频 F | P2、P5，N4、K6、G | 实际媒体引用及 `media_id` → `media_type, url_info` 和可选时长 | 有授权才用 `ima_download_files`。需 R+D，核对时长和音频归属 | 未知 | 不预设类型 15，不把独立音频上传当作手机录音证据 | 缺 |
| 随手记、手动备注，报道支持 F | P6，N4 | 格式 0、2 → 标记短语、节点位置 | 单列测试备注并与自动生成内容分开核对 | 未知 | 不从总结反推备注 | 缺 |
| 录制时插图或照片，报道支持 F | P6，N4、按需 K6/G | 格式 2 → 图片引用，已知媒体 ID → 实际图片 | 先核查关联关系，原图预览另需 M，落盘另需 D | 未知 | 封面、缩略图和原件分开 | 缺 |
| 同篇多段和续录，报道支持 F | P6，N2、N4 | 笔记 ID、修改时间、0/2 → 各段实际位置 | 每段放不同标记，对比续录前后顺序、边界和内容变化 | 未知 | 不假设固定数组、合并方式或一个媒体对应一段 | 缺 |
| 已关联知识库的速记，报道支持 C/F | P5、P6，K4/K5 → K6 → N4 | 库和目录 → `media_id` → 若为 11 再取 `note_id` | 入库前后对照同一笔记，独立检查目录证据与正文权限 | 未知 | 没有按笔记反查全部库的保证。普通成员可能看不到原文 | 缺 |
| 超长会议与截断，通用分页 C/F | P5，N4 | 两种格式 → `total_chars, revision, next_offset, is_end` 为桥接结果 | 读完两路所有页，确认版本稳定，对照手机最后一段 | 未知 | 读到本地末页不代表上游无截断，整包超限与字段缺失分开 | 缺 |

## 其他能力及范围

表内“—”表示在 P5 中没有可用于该操作的普通凭证 HTTP 方法、路径、请求参数或返回结构。社区名称仅用于比对，不代表已经获得调用许可。P7 的[扩展来源与授权分析](community-comparison.md)列有各报告的原始链接。项目没有通用任意端点调用工具。

| 功能、产品状态 | 分类与证据 | 公开方法、输入 → 返回或待确认名称 | 权限与文件限制 | 当前项目和建议 | 真实测试 | 最终 |
| --- | --- | --- | --- | --- | --- | --- |
| 重命名、移动、删除或恢复笔记，产品细节待核 | F，P5、P7 | — | 无公开操作契约 | 未实现，使用客户端核实。错误枚举不构成授权 | 未调用 | 未 |
| 修改已有正文、覆盖或指定位置插入 | D，P7 | —。社区 `update_note` | 未确认普通凭证适用，涉及覆盖 | 未接入，仅开放 N6 末尾追加 | 未调用 | 未 |
| 任意笔记附件、无损富文本或 Markdown 导出 | F，P3、P5 | —。N4 不支持格式 1 | 未定义通用附件类型与导出结构 | 可写 Markdown 或图片，也可将文件单独入库。不能声称等价 | 未调用 | 未 |
| 图片临时换链 | F，P5、P7 | `POST /openapi/mcp_cloud_agent/upload_temp_file` 的 `file_path` → `coskey`，再 `POST /openapi/mcp_cloud_agent/get_access_url` → `download_url` | 脚本分支依赖执行环境，普通本机授权未证实 | 未接入，不转交签名地址。图文使用公开 Data URL 路径 | 本账号未试 | 未 |
| 复制、删除资料或删除库 | E/F，P2、P7 | — | 无公开管理契约，可能不可逆 | 未接入。不通过下载再上传冒充保留身份的复制 | 未调用 | 未 |
| 角色、权限、成员、加入及访问状态 | D/E，P2、P7 | —。`update_knowledge_base_permission, join_knowledge, update_knowledge_access_status` | 不具备完整成员、管理员、共享策略契约 | 可按 K1 返回的 role_type 判断角色，未接入成员枚举或权限修改 | 未调用 | 未 |
| 入库收藏以外的收藏夹、快捷访问、订阅 | F，P1、P2 | — | 未确认独立状态接口 | 可以关联资料，不能管理独立收藏和订阅状态 | 未调用 | 未 |
| 微信会话文件、腾讯文档、插件直接导入 | E，P2、P3 | — | 不继承客户端登录态、Cookie 或其他产品授权 | 用户已导出的文件按原格式处理，公开页面可走 K10 | 未调用 | 无 |
| 沙箱导出 | D，P7 | —。`export_media_for_ima_sandbox` | 第三方普通凭证报告 220030，不是本账号结论 | 未接入，使用 K6 的公开原件授权 | 本账号未试 | 未 |
| 客户端录制控制、独立转写与会议产物专用接口 | E，P2–P6 | — | 无采集、转写任务或独立逐字稿调用契约 | 由腾讯客户端完成。已有内容走 N4、K6 核对，字段可读性仍待证 | 未调用 | 无 |
| 完整 AI 对话、问答历史、知识库问答及来源生成 | E，P1–P4 | — | 会话关联与查询权限分开 | 检索只返回真实来源。后续模型分析单独标注 | 未调用 | 无 |
| OCR 原生识别、文档解读、PDF 翻译与图表问答 | E，P2、P3 | — | 未见专门结果接口 | K6 附加字段须据实读取。不在本地重建解析引擎 | 未调用 | 无 |
| 思维导图、播客、视频总结、知识测验、报告生成 | E，P2、P3 | — | 现成 XMind、音频或演示文件只适用普通文件授权 | 未接入生成器，客户端负责生成 | 未调用 | 无 |
| 双向链接管理、图片搜索、配图、生图、写作、润色 | E，P2、P3 | — | 不从 Markdown 语法或 N3 推导这些能力 | 仅处理用户已授权的内容与已有链接 | 未调用 | 无 |
| Copilot 偏好、任务与过程文件、任务分享、技能调用、答案朗读 | E，P2、P3 | — | 没有普通 OpenAPI 任务权限契约 | 保留客户端入口，未实现内部执行或任务控制 | 未调用 | 无 |
| 发布知识库或技能、知识号分析、认证、评论互动 | E，P1、P2 | — | 公开发布需独立授权，关联资料不等于发布 | 未实现，使用腾讯的产品入口 | 未调用 | 无 |
| 后台任务查询与取消、断点续传 | C/F，项目实现 | —。使用当前 MCP 请求的取消信号 | 无独立上游任务 ID 契约 | 有在途取消、MCP 进度通知和批次结果，无常驻任务队列或断点续传。中止后先核实远端状态 | 独立方法未调用 | 未 |

## 测试证据及更新规则

- **基线**来自[原始工程审计](../audit/current-project-audit.md)，154 项已通过。专项核查结果与基线有重叠，不可相加。最终全量验证见[验收报告](../acceptance.md)。
- **合成回归**使用 Node 24.15.0，在内存加载当前 TypeScript，禁用真实抓取且不写构建目录。`read`、`http`、`write`、`redaction`、`structure`、`retrieval` 六组合计 160 项通过。另以 [preflight.test.mjs](../../test/preflight.test.mjs) 的 22 组合成容器验证服务调用，文件层使用内存句柄，OpenAPI、COS 与 GET 使用合成传输。逐项检查类型、上传字节、挂库回读、下载 SHA-256 及重复跳过。另检查图文顺序、网页和公众号分流、会话关联、导出、目录批处理及诊断。该检查不证明实际文件系统隔离、真实文档有效性、真实网络、服务器解析或客户端渲染。
- **真实账号**第二轮已完成全格式云端和组织管理实测。各项条件以[验收报告](../acceptance.md)为准，第一轮基础定位结果保留在 Git 历史中。
- **更新判据**按工具、后缀、样本与动作分别补证。写入结果不明时只做回读核对，不以 HTTP 200、批次总状态、查到标题、检查版本成功或单个文件成功替代整项验收。每次只记脱敏字段名、计数、错误分类和对照结论。
