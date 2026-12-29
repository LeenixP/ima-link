# 腾讯 ima OpenAPI 清单与版本核查

**2026-12-29 · 普通 OpenAPI 凭证 · ima-skills 1.1.11**。两个业务参考文件共定义 **16 条 POST 路径**，笔记 6 条、知识库 10 条。另有一次版本查询、两条环境依赖未确认的临时图片路径和两类对象传输。对照 [0.1.1 审计](../audit/current-project-audit.md)、[产品能力](ima-product-capabilities.md) 和 [能力矩阵](capability-matrix.md) 使用。这里的“接入”只统计源码发出的请求。真实联调另列。

## 版本与来源

[腾讯接入页](https://ima.qq.com/agent-interface) 的[公开页面资源](https://fe-static.ima.myqcloud.com/ima/assets/agent-interface/assets/index-BcXRDubZ.js)直接列出 1.1.11。项目方本轮实测 `check_skill_update` 也返回 1.1.11。[SkillHub 的 @tencent-adm/ima-skills](https://skillhub.cn/skills/tencent-adm/ima-skills) 在核查时仍展示 1.1.10。采用前两项和归档 `meta.json` 一致的 1.1.11，不能仅按市场页面判断最新版。

| 官方 HTTPS 归档 | 字节 | SHA-256 | ZIP 条目（文件树内文件 + 目录 + AppleDouble） |
| --- | ---: | --- | --- |
| [1.1.10](https://app-dl.ima.qq.com/skills/ima-skills-1.1.10.zip) | 62183 | `7e0d07cae0f98145dc5147e84b77bcc557e2fc4b256b08907922637952c20a7b` | 50（17 + 8 + 25） |
| [1.1.11](https://app-dl.ima.qq.com/skills/ima-skills-1.1.11.zip) | 51362 | `08de03960dd2ab69fd50de68c8403cab492e171e7fdea48ff322aedb8ecaeb20` | 36（11 + 7 + 18） |

两个地址均直接返回 HTTP 200。禁用 Cookie、默认身份和重定向，在内存中重取公开归档，字节数、摘要分别与工作区 `.tmp/full-api/ima.zip`、`.tmp/full-api/latest.zip` 相符。逐项核对 ZIP 内 `ima-skill/` 的文件与对应解包副本，版本分别为 1.1.10、1.1.11。摘要用于识别本次下载的字节，未见供独立验签的发布签名。只静态审阅上游包，未执行其脚本、安装或更新指令。完整清单在文末。

### 1.1.10 到 1.1.11

| 证据（路径相对 ima-skill/） | 差异及影响 |
| --- | --- |
| `meta.json`、根 `SKILL.md`、`ima_api.cjs` | 版本更新，脚本声明 Node ≥18 保持不变。根说明和客户端字节相同。ima-link 自身的 Node 要求以 [package.json](../../package.json) 为准 |
| `notes/references/api.md`、`notes/scripts/note-images.cjs` | 两文件分别逐字节相同。没有新增速记路径、逐字稿模型、图片格式或读写格式 |
| `notes/SKILL.md` | 旧版建议超限后分次追加。新版写出单篇条件 `(P > 5000 且 S > 4 MB) 或 P > 10000 或 S > 7 MB`，未约定 P、S 的精确计算方法。`210009` 或内部码 `100009` 后应停止向该篇写入，人工核对后才可拆到新篇 |
| `knowledge-base/SKILL.md` | 重述文件预检、原名、全部文件查重、COS 成功后挂库流程。明确副本时间戳样式，根目录示例改为省略 `folder_id`，新增子目录 `folder_` 前缀说明。实际以查询返回的完整 ID 为准 |
| `knowledge-base/references/api.md` | 改动集中在预检说明和命令示例，十个接口及其字段未增加。根目录规则仍与新版子技能冲突 |
| `knowledge-base/scripts/preflight-check.cjs` | 两版 EXT_MAP 和大小阈值相同。新版移除旧版知识库图片真实签名比对，仍以已知 MIME 优先、扩展名兜底。MHTML/XHTML 拒绝提示提到 `add_url_knowledge`，参考表没有同名方法。两版脚本均未实际测音频时长。项目继续独立校验签名、结构与时长 |
| `knowledge-base/scripts/cos-upload.cjs` | 字节相同。脚本整文件读入，以临时凭证签名 PUT，按 2xx 退出。项目采用流式传输，校验发送长度、回执和可用的 ETag，再执行挂库和回读 |
| 归档附带文件 | 新版移除 `.history/` 的两组旧脚本和元数据，以及两个子目录的 `.DS_Store`。未新增业务模块 |

## 统计口径与权限

| 项目 | 0.1.1 | 当前源码 | 分母来源 |
| --- | ---: | ---: | --- |
| 业务请求路径 | 13/16 | 16/16 | 两份 `references/api.md` 的接口详情按方法加路径去重 |
| 可发送的顶层请求字段 | 37/55 | 55/55 | 笔记 21、知识库 34，含常量和程序计算的值 |
| 可发送的叶子请求字段 | 38/61 | 61/61 | 笔记 22、知识库 39，将对象替换为其直接叶子，标量数组算一项 |
| 成功响应 data 顶层至少使用一个值或子字段 | 30/35 | 35/35 | 笔记 13、知识库 22，包含仅在服务器内使用的授权数据 |

按接口分别计数。`query_info` 和 `params[]` 各展开为 2 项，`file_info` 为 5 项，另三个 `*_info` 各 1 项。`web_info.content_id` 属于 `web_info`，顶层只算一次。基线可由用户控制的顶层字段另为 33/55，不能拿它跟可发送字段直接比较。当前统计包含固定格式、互斥分支、来自上传回执的 ID、COS 对象键、文件属性和仅由本地环境提供的密码。统计不保证每种合法组合、额外字段、格式或账号实际可用。

- 所有业务请求为 `https://ima.qq.com` 上的 UTF-8 JSON POST。认证头为 `ima-openapi-clientid`、`ima-openapi-apikey`，`Content-Type` 为 `application/json`，脚本与当前服务附 `ima-openapi-ctx` 版本上下文 `skill_version=1.1.11`。响应约定 `code/msg/data`，项目兼容 `retcode`，任一非零即失败。原始消息、请求头、签名 URL 和临时凭证不应传到 MCP。
- R 表示有效凭证与资源访问权。本人笔记正文和追加需作者权。W 另需 `IMA_READ_ONLY=false`。K 在 W 上增加 `IMA_ALLOWED_BASE_IDS` 命中和上游可添加、库详情及目录归属核验。读权限、添加权限与文件导出权独立。工具注册、远程抓取及本地读写权限见[矩阵](capability-matrix.md)。
- 下表 `?` 表示可选，条件必填见说明。ID、游标、版本、名称、检索词和内容为字符串，页长为正整数，枚举为整数，时间及计数按接口为整数，`is_*`、`need_update` 为布尔值。ID 保留字符串，避免超大数字舍入。`[]` 为数组，`map` 为键值映射。请求/响应数均为顶层数。
- 证据以 1.1.11 笔记、知识库参考表和对应子技能为准，当前映射见 [HTTP](../../src/http.ts)、[笔记](../../src/notes.ts)、[结构化读取](../../src/structure.ts)、[知识库](../../src/knowledge.ts)、[基础写入](../../src/writes.ts)、[图文](../../src/rich.ts)、[文件上传](../../src/upload.ts)、[导入](../../src/imports.ts)、[下载](../../src/download.ts)。

## 笔记接口

| 编号和功能 | HTTP 方法与路径 | 请求参数 | 返回 data 字段 | 请求/响应数 | 权限、上游限制与 MCP 对应 |
| --- | --- | --- | --- | ---: | --- |
| N1 笔记本列表 | `POST /openapi/note/v1/list_notebook` | `cursor, limit, version?` | `note_folder_infos[], next_cursor, is_end, next_version, need_update` | 3/5 | R。首游标 `"0"`，1–20 条，增量比较传上次版本。`ima_list_notebooks` |
| N2 全部或指定笔记本笔记 | `POST /openapi/note/v1/list_note` | `folder_id?, sort_type?, cursor, limit` | `note_book_list[], is_end` | 4/2 | R。首游标空串，1–20 条。省略笔记本读全部。`ima_list_notes` 接受排序 0–2。非末页需要额外的 `next_cursor` |
| N3 笔记检索 | `POST /openapi/note/v1/search_note` | `search_type?, sort_type?, query_info?, start, end` | `search_note_infos[], is_end, total_hit_num` | 5/3 | R。区间差不超过 20，首次 0 到 20。`ima_search_notes` 将 `field` 与 `query` 转为标题或正文条件，排序 0–3 |
| N4 笔记正文 | `POST /openapi/note/v1/get_doc_content` | `note_id, target_content_format` | `content` 字符串 | 2/1 | R，作者。0 纯文本，2 JSON 字符串，1 Markdown 读取明确不支持。`ima_get_note`、`ima_get_note_structure` 等 |
| N5 从 Markdown 新建 | `POST /openapi/note/v1/import_doc` | `content_format, content, folder_id?, folder_name?` | `note_id` | 4/1 | W。格式固定 1，正文非空。`ima_create_note`、`ima_create_rich_note`、`ima_create_notes`。优先 ID，未承诺按名称自动建本 |
| N6 末尾追加 | `POST /openapi/note/v1/append_doc` | `note_id, content_format, content` | `note_id` | 3/1 | W，作者。格式固定 1，不能定位插入或覆盖。`ima_append_note`、`ima_append_rich_note`，图文新建后续批次也用此路径 |

### 笔记字段和冲突

| 对象 | 参考表字段与处理 |
| --- | --- |
| `NoteFolderInfo` | `folder_id, name, create_time, modify_time, note_number, parent_folder_id, folder_type`。类型 0 自建、1 全部、2 未分类。子技能提示笔记本 ID 不用 `"0"`，它是 N1 的首游标。根 ID 取实际返回，不构造 |
| `NoteBookInfo` | `note_id, title, summary, create_time, modify_time, cover_image, note_ext_info`。`note_ext_info` 明列 `folder_id, folder_name`。时间单位为 Unix 毫秒。`summary` 是简介，`cover_image` 是缩略图，均不能证明有录音或纪要 |
| `SearchNoteInfo` | `note_book_info` 为上述笔记，`highlightInfo` 为字符串映射，文档键为 `doc_title`。联调另见 `format_content`。高亮含标记，只供定位 |
| `QueryInfo` | `search_type=0` 使用 `title`，1 使用 `content`。接口表把条件列为可选，项目检索要求非空查询。笔记本及时间过滤属于已读页的本地操作 |
| `SortType` | 0 修改时间，1 创建时间，2 标题，3 大小。N3 参考表列出四值，N2 只注明默认 0。子技能把 3 限定给未独立列出的 `search_note_book`。非默认顺序须用多条样本验证，不能从能传参推断排序生效 |

N2 的响应表未列 `next_cursor`。当前代码在非末页缺有效新游标时以 `INVALID_CURSOR` 停止，不猜下一页。N3 续页用 `next_start` 并按原跨度同步增加 `end`。N4 没有服务器端 offset 参数。当前 HTTP 客户端对 N4 的完整响应限制为 32 MiB，其他请求 2 MiB。MCP 分页、脱敏和 `revision` 都在取回后进行，缩小返回页不能解决上游或整包截断。

## 知识库接口

| 编号和功能 | HTTP 方法与路径 | 请求参数 | 返回 data 字段 | 请求/响应数 | 权限、上游限制与 MCP 对应 |
| --- | --- | --- | --- | ---: | --- |
| K1 搜库、列可见库 | `POST /openapi/wiki/v1/search_knowledge_base` | `query, cursor, limit` | `info_list[], is_end, next_cursor` | 3/3 | R。空查询列可见库，1–20 条。`ima_search_knowledge_bases` |
| K2 库详情 | `POST /openapi/wiki/v1/get_knowledge_base` | `ids[]` | `infos`，按库 ID 的 map | 1/1 | R。1–20 个唯一 ID。`ima_get_knowledge_bases` 按请求顺序转数组，另列 `missing_ids` |
| K3 可添加库 | `POST /openapi/wiki/v1/get_addable_knowledge_base_list` | `cursor, limit` | `addable_knowledge_base_list[], next_cursor, is_end` | 2/3 | R。1–50 条。`ima_list_addable_bases`。列表不替代本地白名单 |
| K4 目录浏览 | `POST /openapi/wiki/v1/get_knowledge_list` | `cursor, limit, knowledge_base_id, folder_id?` | `knowledge_list[], is_end, next_cursor, current_path[]` | 4/4 | R。1–50 条，根目录省略目录 ID。`ima_list_knowledge`，递归用 `ima_get_tree` |
| K5 库内检索 | `POST /openapi/wiki/v1/search_knowledge` | `query, cursor, knowledge_base_id` | `info_list[], is_end, next_cursor` | 3/3 | R。单库，无 limit 或目录筛选参数。`ima_search_knowledge`。两个分页字段同时缺失时标记 `pagination=not_provided` |
| K6 媒体详情 | `POST /openapi/wiki/v1/get_media_info` | `media_id` | `media_type, url_info, notebook_ext_info` | 1/3 | R。后两项按分支返回，成功也可没有地址。`ima_get_media_info` 只给安全字段，`ima_read_media`、`ima_download_files` 内部使用授权 |
| K7 同名检查 | `POST /openapi/wiki/v1/check_repeated_names` | `params[], knowledge_base_id, folder_id?` | `results[]` | 3/1 | R。1–2000 个文件名及类型，目录内按文件名匹配。`ima_check_duplicates`。录音适用性有歧义，见下文 |
| K8 创建上传媒体 | `POST /openapi/wiki/v1/create_media` | `file_name, file_size, content_type, knowledge_base_id, file_ext` | `media_id, cos_credential` | 5/2 | K。文件名最长 1024 字符，大小为字节，扩展名不含点，MIME 对应文件类型。由上传流程调用，不能作为独立凭证工具 |
| K9 关联知识 | `POST /openapi/wiki/v1/add_knowledge` | `media_type, media_id?, title, knowledge_base_id, folder_id?, note_info?, web_info?, session_info?, file_info?` | `media_id` | 9/1 | K。按类型选择一组数据。`ima_add_note_to_knowledge`、`ima_link_content`、`ima_upload_files`、`ima_import_directory` 及远程文件流程 |
| K10 批量导入页面 | `POST /openapi/wiki/v1/import_urls` | `knowledge_base_id, folder_id, urls[]` | `results`，按 URL 的 map | 3/1 | K。1–10 条非空地址，自动区分网页与公众号。`ima_import_urls`。参考表将目录列为必填，根目录存在分歧 |

K1、K3、K4、K5 首游标均为空字符串。按 `is_end` 和 `next_cursor` 翻页。目录 ID 与笔记本 ID 不可互用。服务内部权限和回读查找有 10 页上限，未查全不能推定可写。

### 知识库字段和条件参数

| 数据结构 | 字段、分支与处理 |
| --- | --- |
| `SearchedKnowledgeBaseInfo`、`KnowledgeBaseInfo`、`AddableKnowledgeBaseInfo` | K1 为 `id, name, cover_url`。K2 再有 `description, recommended_questions[]`。K3 为 `id, name`。项目兼容 `kb_id/kb_name`，相互冲突时拒绝。`role, permission, is_personal, is_shared` 等仅当响应实际存在才可用 |
| `KnowledgeInfo`、`SearchedKnowledgeInfo` | `media_id, title, parent_folder_id`，检索另有 `highlight_content`。类型、时间、状态等不在此基础结构的保证范围，按需用 K6 补证 |
| `FolderInfo` | `folder_id, name, file_number, folder_number, parent_folder_id, is_top`。K4 列表可混合文件与文件夹，`current_path` 给路径。K5 也可命中文件夹。项目另兼容类型 99 的 `media_id/title` |
| `URLInfo`、`NotebookExtInfo` | K6 非笔记可给 `url_info.url` 和 `url_info.headers` 字符串映射。11 取 `notebook_ext_info.notebook_id` 作为 N4 的 `note_id`。详情没有保证返回 `summary`、`parsed_content`、`duration`、音频或转写 |
| `CheckRepeatedNamesParam/Result` | K7 输入 `name, media_type`，输出 `name, is_repeated`。参考表枚举 1、3、4、5、7、9、13、14、20、21，漏列 15。子技能要求所有上传文件均查重。项目对 15 同样检查，缺项、失败或歧义不能作无重名处理 |
| `Credential` | K8 的 `cos_credential` 包含 `token, secret_id, secret_key, start_time, expired_time, appid, bucket_name, region, custom_domain, cos_key`。时间以秒计。项目从桶和区域限定 COS 主机，无需输出密钥或采用自定义域。流程注释另提 URL，K8 响应表没有这一保证 |
| `ContentInfo` | K9 类型 11 用 `note_info.content_id` 传笔记 ID，12 用 `session_info.content_id` 传会话 ID。2、6 可用 `web_info.content_id` 传 URL。参考表推荐网页统一改用 K10。已知会话 ID 的关联不能用于发现或读取会话 |
| `FileInfo` | K9 文件必须传 K8 的 `media_id` 和 `file_info`，其中 `cos_key, file_size, file_name` 来自上传流程，`title` 与最终文件名一致。另列 `last_modify_time`（秒，本地文件）和 `password`（如有，来自 `IMA_FILE_PASSWORD`）。未验证加密容器能否通过预检或被解析 |
| `ImportURLData` | K10 逐项含 `url, ret_code, media_id`。必须检查每个 `ret_code` 与回执 ID，缺项不按成功处理。用原始输入索引关联结果，不把整张 URL 映射交给模型 |

**根目录冲突**　K10 的参考表及文件夹说明要求根目录传库 ID。1.1.11 的 `knowledge-base/SKILL.md` 却明确省略根目录参数并反对把库 ID 当目录 ID。当前 `ima_import_urls` 在不提供目录时按子技能省略该字段。应分别在隔离根和子目录验证，并对照 K4、K6。回执丢失时禁止换一组参数重放。K9 文件分支还必须在 COS 成功后才能执行。

## 非业务路径与传输

| 来源 | HTTP 方法与路径 | 输入 → 输出 | 适用范围和实现 |
| --- | --- | --- | --- |
| U · `ima_api.cjs` | `POST /openapi/check_skill_update` | `version` → `latest_version, release_desc, instruction` | R。官方脚本有每日检查和版本变化退出逻辑。项目只在显式联网诊断时查版本，仅采纳格式有效的版本号，不执行指令 |
| X1 · `note-images.cjs` 的 `--url` 分支 | `POST /openapi/mcp_cloud_agent/upload_temp_file` | `file_path` → `coskey` | 传的是环境内路径，未证实普通本机与凭证适用。尚未实现 |
| X2 · 同一分支 | `POST /openapi/mcp_cloud_agent/get_access_url` | `coskey` → `download_url` | 未证实普通授权。尚未实现，不向模型交付签名链接。图文写入不依赖 X1/X2 |
| P · `cos-upload.cjs` | `PUT https://{bucket_name}.cos.{region}.myqcloud.com/{cos_key}` | K8 临时身份、内容类型与字节流 → HTTP 回执、可能有 ETag | [COS 实现](../../src/cos.ts) 只在服务内部签名。原始数据不转码，未确认上传不得挂库 |
| G · K6 的原件分支 | `GET {url_info.url}` | 官方指定的必要授权头 → 原件字节、可用的长度与校验头 | [网络策略](../../src/network.ts) 限制公网 HTTPS、地址解析、可转发头和目标域，拒绝重定向。无地址或拒绝访问时保留限制 |
| H · 远程导入/图文 | `GET {用户明确授权的公网 HTTPS 地址}` | 无 ima 认证头 → MIME、文件名线索和受限字节流 | 项目自身分流，不是新增腾讯 REST 接口。网页走 K10，文件走 K7、K8、P、K9 |

根说明里的 `openapi/list_docs` 是通用调用示例，缺少配对的接口定义。`search_note_book`、`add_url_knowledge` 仅见于说明或提示。未把这些名称、社区沙箱方法、对象传输和应用内工具计入 16 条业务路径。

## 失败处理和真实联调

| 来源 | 错误码与含义 | 处理原则 |
| --- | --- | --- |
| 根脚本 | -100 运行或参数异常，-200 有版本变化 | 都是脚本本地码，不当作业务响应 |
| 共用 | 20002 频控，20004 鉴权失败 | 降低读取频率或核对凭证，写入不自动重试 |
| 笔记参考表 | 210001 参数，210002 用户标识，210003 服务，210004 空间，210005 非作者，210006 已删除，210007 COS 凭证，210008 版本冲突，210009 单篇超限，210010 引导重复，210011 共享无权，210012 用户注销 | 区分权限、容量、冲突与临时服务错误。单篇超限不再追加 |
| 笔记参考表 | 210030 笔记本同名，210031 数量上限，210032 批量部分失败，210033 批量全部失败，210034 私有且非作者，210035 笔记本不存在，210036 挂库失败 | 枚举包含管理和批量错误不能证明存在对应业务接口 |
| 笔记子技能另列 | 100001 参数，100002 ID，100003 服务，100004 大小或空间，100005 权限，100006 删除，100008 冲突，100009 超限，310001 笔记本不存在 | 保留实际业务码，不假设所有版本错误编号一致 |
| 知识库参考表 | 110001 参数，110002 配置，110010 下游网络，110011 下游逻辑，110012 接口无效，110013 取消，110020 安全限制，110021 频控，110030 无权限 | 读取可按预算重试临时错误，明确拒绝即停止。其他兼容映射见 [http.ts](../../src/http.ts) 和[社区对照](community-comparison.md) |

写入要分别检查授权、业务回执、对象 ID、内容与位置。`verified` 表示对应核对条件满足，`accepted_unverified` 表示已受理但证据不足，`partial_success` 表示部分完成或回读冲突，`unknown` 表示结果不明，`failed` 表示有明确失败证据。批量另看跳过、未开始和取消项。无法确定时仅按 ID 做只读核对，不重放。

**第二轮真实证据**。N1–N6、K1–K10 均在测试范围调用成功。U 返回 1.1.11。N1 的父 ID 和 K4 根路径的父 ID 可为空字符串。N3 有 `highlightInfo.format_content`。N4 文本可能无分隔地串接多个块。K9 直挂网页曾返回 220001，K10 导入后为本轮新建条目改名实测通过。K6 未给出 22 个上传样本的独立解析正文或摘要。

## 扩展路径另计

下列 POST 接口在普通凭证下实测生效，不计入 16 个正式业务路径的分母。

- `/openapi/note/v1/add_notebook` 创建笔记本。
- `/openapi/wiki/v1/` 下的 `create_knowledge_base`、`create_folder`、`rename_knowledge`、`move_knowledge`、`update_knowledge_base_basic_info`。
- 同一 wiki 前缀下的 `tag_list`、`tag_add`、`tag_remove`、`tag_rename`、`search_knowledge_base_in_square`。
- 额外字段包括 K1 的 `knowledge_base_id` 与 K4 的 `tags`。完整请求、返回、权限与可复核来源见[管理扩展证据](management-sources.md)。

## ZIP 逐项清单

下表列出两个归档内全部非目录条目。单元格格式为解压后字节数与该条目的 SHA-256，`同左` 表示字节数与摘要均相同，`—` 表示无此条目。两版目录均含 `ima-skill/`、其下 `notes/` 和 `knowledge-base/`，以及两个模块各自的 `references/` 和 `scripts/`。旧版另有 `ima-skill/.history/`。这些目录条目均为零字节，空串摘要为 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`。

### 技能文件、历史副本和目录元数据

| ZIP 路径 | 1.1.10 字节数和 SHA-256 | 1.1.11 字节数和 SHA-256 |
| --- | --- | --- |
| `ima-skill/.DS_Store` | 6148 `f5512d7523dbca729776ef650f28fa2bdf40d796d5d11d35e1b95616eaec7680` | 6148 `7603cf5f97f16ffca5a258bbf35e369a2e699b0318c2b02b624110c90a79d301` |
| `ima-skill/.history/ima_api_20260422214731.cjs` | 6390 `3ef318c47cdcd894e41d3c33fb675b592a33c36555800a123119b7ed1451b1e5` | — |
| `ima-skill/.history/ima_api_20260916113132.cjs` | 6390 `3ef318c47cdcd894e41d3c33fb675b592a33c36555800a123119b7ed1451b1e5` | — |
| `ima-skill/.history/meta_20260729155410.json` | 236 `ba0601f6d312eb76b7296f43b2eddbb470afc6d96c94a45efd7085755b8b9115` | — |
| `ima-skill/.history/meta_20260916113127.json` | 237 `91d0f9f8372854e005c895368d86139b16603e27881a3014d63eb6e637d1f3a7` | — |
| `ima-skill/SKILL.md` | 16082 `2e6b773625bad07e8589f8515d8be835a9ebcdc104083b1cdc8711c2a89c447a` | 同左 |
| `ima-skill/ima_api.cjs` | 6390 `3ef318c47cdcd894e41d3c33fb675b592a33c36555800a123119b7ed1451b1e5` | 同左 |
| `ima-skill/knowledge-base/.DS_Store` | 6148 `87b97a98dd438b5470330ed4bc2d3eab97bf517c66200dd22fc795b8e270f093` | — |
| `ima-skill/knowledge-base/SKILL.md` | 18838 `745ec81126718cc5aacf46a98af7bf264067d1b4238c10057c5a291321da97ad` | 18101 `50c1854c3352558bbc26486764303e7b62a4ea91121f99978611a361b0767e83` |
| `ima-skill/knowledge-base/references/api.md` | 27510 `fa434c4417f5a39f696aff23161d958a712ebf35c690745b71bc1ae54b04e596` | 27417 `053ea380dfb0f358a066213d5302a92b38687bfe801cdac4e08ad9817c7e7ae5` |
| `ima-skill/knowledge-base/scripts/cos-upload.cjs` | 5267 `523440e1f724b27fac79660a649afe1c38dcc788304e90003c774bbb332fd083` | 同左 |
| `ima-skill/knowledge-base/scripts/preflight-check.cjs` | 13752 `03e193c11b7256ff2fcd256366dc30e9f771f1c654e34281e56b330f2d32eaef` | 12056 `8189a2c0959b4dd2e1208b6805ce860e130682a342ee350e6e67b7a7ed7c57df` |
| `ima-skill/meta.json` | 237 `91d0f9f8372854e005c895368d86139b16603e27881a3014d63eb6e637d1f3a7` | 237 `506c26a4df609431ac488f17d5e9936c7caff8d3cd19f873a12efd8b569ed7f5` |
| `ima-skill/notes/.DS_Store` | 6148 `958ab914b7cdc465f1534d854e3a75b6ed9a22c5d1c5472e02f3cb60b68c0548` | — |
| `ima-skill/notes/SKILL.md` | 11535 `be6c469ee8baff18c91cde2e3c7fd9e0c16b87974cc494810585d333c538b0fa` | 11806 `ed3afb94bc4b04dd6baab8e1cf13df84289d03bc83b17e451c3671f430c045fa` |
| `ima-skill/notes/references/api.md` | 16154 `1dcd0615eb913a62a09c4fc164a3f8294f745196783791d20fe350120589311a` | 同左 |
| `ima-skill/notes/scripts/note-images.cjs` | 10376 `3ee40feb18254ef81adeead4332fe9517d675f990809338ee92f459fa2477a7c` | 同左 |

### 归档附带的 AppleDouble 元数据

| ZIP 路径 | 1.1.10 字节数和 SHA-256 | 1.1.11 字节数和 SHA-256 |
| --- | --- | --- |
| `__MACOSX/._ima-skill` | 389 `a438fafc053197dfef81c906d72eaaee59652181ba2d0ec7c02669ac611f44ba` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/._.DS_Store` | 217 `ff394f167b995947877243d6c035ba6d38641a698aafa25e8870b6c71e038032` | 120 `2f380f4a3d05a8d90c2106f50da75064e9ce57a598599dc5404f8f69a0223aa9` |
| `__MACOSX/ima-skill/._.history` | 163 `8c763bbed6e6006b2b8fa062641aa818b316049bed94b8d15fa9ed5d118b5fde` | — |
| `__MACOSX/ima-skill/._SKILL.md` | 416 `41428ef61266b6e61fd7989f94de149fcc695b5b292e1e0d915757ffbab1a40a` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/._ima_api.cjs` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/._knowledge-base` | 217 `69fc37ea328292281f77083f2cbf46424a39945292983f77ffdd578be59af839` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/._meta.json` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `77902eaac517df6a8422d0a0664bba4efdb0262c9f1df8ea722a76417e60a114` |
| `__MACOSX/ima-skill/._notes` | 317 `f73006845de7d4f75abb6369b562ce60748bb73620186c382dd87246590965bb` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/.history/._ima_api_20260422214731.cjs` | 163 `8c763bbed6e6006b2b8fa062641aa818b316049bed94b8d15fa9ed5d118b5fde` | — |
| `__MACOSX/ima-skill/.history/._ima_api_20260916113132.cjs` | 163 `8c763bbed6e6006b2b8fa062641aa818b316049bed94b8d15fa9ed5d118b5fde` | — |
| `__MACOSX/ima-skill/.history/._meta_20260729155410.json` | 163 `8c763bbed6e6006b2b8fa062641aa818b316049bed94b8d15fa9ed5d118b5fde` | — |
| `__MACOSX/ima-skill/.history/._meta_20260916113127.json` | 163 `8c763bbed6e6006b2b8fa062641aa818b316049bed94b8d15fa9ed5d118b5fde` | — |
| `__MACOSX/ima-skill/knowledge-base/._.DS_Store` | 217 `ff394f167b995947877243d6c035ba6d38641a698aafa25e8870b6c71e038032` | — |
| `__MACOSX/ima-skill/knowledge-base/._SKILL.md` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/knowledge-base/._references` | 217 `69fc37ea328292281f77083f2cbf46424a39945292983f77ffdd578be59af839` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/knowledge-base/._scripts` | 217 `69fc37ea328292281f77083f2cbf46424a39945292983f77ffdd578be59af839` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/knowledge-base/references/._api.md` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/knowledge-base/scripts/._cos-upload.cjs` | 260 `280f01bdadb90ea30efe6bf0d82bc79ff5b271583f239a7c3a7d778a8ae2a29f` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/knowledge-base/scripts/._preflight-check.cjs` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/notes/._.DS_Store` | 217 `ff394f167b995947877243d6c035ba6d38641a698aafa25e8870b6c71e038032` | — |
| `__MACOSX/ima-skill/notes/._SKILL.md` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `77902eaac517df6a8422d0a0664bba4efdb0262c9f1df8ea722a76417e60a114` |
| `__MACOSX/ima-skill/notes/._references` | 217 `69fc37ea328292281f77083f2cbf46424a39945292983f77ffdd578be59af839` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/notes/._scripts` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/notes/references/._api.md` | 217 `69fc37ea328292281f77083f2cbf46424a39945292983f77ffdd578be59af839` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
| `__MACOSX/ima-skill/notes/scripts/._note-images.cjs` | 260 `75cede2f0ca9b3134238c770ecfa00048ae17cf48827b0a46db81f0b5290c955` | 261 `560947fa306638e7214746cc606c9191e3a1068c35e04f39daff46ce1623e969` |
