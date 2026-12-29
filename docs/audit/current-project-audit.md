# ima-link 0.1.1 原始工程审计

**基线结论**　14 个 MCP 工具调用 13 条不同的 OpenAPI 业务路径。对照 ima-skills 1.1.11 的两份接口表，笔记路径已接入 6/6，知识库路径已接入 7/10。最影响日常使用的缺口分布在已接入的路径中。笔记读取固定取纯文本，列表丢弃创建时间，媒体详情丢弃原件访问信息，关联知识只实现了笔记分支。现有证据不能判定手机速记是否能读出完整逐字稿或原生纪要。

## 1. 范围和证据

- 审计对象为 `feature/ima-link-full-api` 开始审计时的 HEAD，Git SHA-256 为 `9f8e8b84140b038b5c409bfd72c492d27f1fd8e0d59749df72b29023c491015f`，提交日期 2026-12-29，主题为 `ci: run package checks on Windows and Ubuntu only`。工作目录为 `ima-link` 仓库根，初查工作树干净，`origin` 匹配 [LeenixP/ima-link](https://github.com/LeenixP/ima-link)。仅描述该快照，不包含并行开发中的修改。
- 用 `git ls-tree -r HEAD` 清点、`git show HEAD:<路径>` 逐件读取 46 个跟踪文件。包括根目录 10 个文件（双语 README、CHANGELOG、SECURITY、package.json、package-lock.json、tsconfig.json、LICENSE、Git 属性与忽略规则），`src/` 9、`scripts/` 7、`test/` 9、`docs/` 7、`examples/` 2、`.github/workflows/` 2。该提交没有 AGENTS.md。开发、验证及发行约定分别见 [开发指南](../development.md)、[兼容说明](../api-compatibility.md)、[发行手册](../releasing.md)。
- 对照材料为任务方从[腾讯接入页](https://ima.qq.com/agent-interface)下载的 ima-skills 1.1.11 解包副本。已静态核对 `meta.json`、根和两个子模块的 `SKILL.md`、`ima_api.cjs`、两份 `references/api.md`、`note-images.cjs`、`preflight-check.cjs`、`cos-upload.cjs`。未运行上游脚本、更新检查或任何账号请求。HEAD 的兼容文档及请求头仍基于 1.1.10，旧文档的压缩包摘要仅适用于旧版。这里确认的是副本版本和契约，未独立证明在线最新版、归档来源或两版逐字相同。
- 包清单和锁文件均为 `ima-link@0.1.1`、MIT，锁格式 v3。ESM，Node ≥22.14.0，目标 ES2023 / NodeNext，启用严格类型、下标可能缺失、未使用检查及错误时不输出，跳过依赖声明检查。运行时直接依赖仅 MCP server 2.6.0 和 Zod ^4.6.7（锁至 4.6.7）。锁文件去掉项目根后有 51 项，4 项非开发依赖（另含 MCP core 与 OpenTelemetry API），其余 47 项中含 31 项平台可选包。客户端 SDK、Biome、TypeScript、Node 类型及 TOML 解析器仅供开发。此处的版本指仓库清单，未查询 npm 渠道。

## 2. 覆盖统计与复算方法

分母取 1.1.11 的 `notes/references/api.md` 六组 Req/Rsp 和 `knowledge-base/references/api.md` 十节“接口详情”。按方法和路径去重。排除技能更新检查、根文档的通用示例、图片脚本专用的两个 `mcp_cloud_agent` 路径、COS PUT 和后续资源 GET。它们没有作为独立笔记或知识库业务接口列入这 16 项。不能据此推断腾讯产品的全部能力或其他接口的授权情况。

| 口径 | 笔记 | 知识库 | 合计 |
| --- | ---: | ---: | ---: |
| 有实际请求代码的业务路径 | 6/6 | 7/10 | 13/16 |
| 请求体顶层字段可由代码发送，含固定值 | 18/21 | 19/34 | 37/55 |
| 请求体顶层字段可由调用者控制，含间接映射 | 15/21 | 18/34 | 33/55 |
| 请求体叶子字段可发送，含固定值 | 19/22 | 19/39 | 38/61 |
| 成功响应 data 顶层字段至少使用一个值或子字段 | 13/13 | 17/22 | 30/35 |

同名字段按接口分别计算，每个接口内只算一次。请求顶层把 `query_info`、`params`、四种 `*_info` 各算一个，`web_info.content_id` 不重复计入顶层。叶子口径用子属性替换父对象，`query_info` 展开两项、查重 `params[]` 两项、`file_info` 五项，其他 ContentInfo 各一项。标量数组仍算一项。固定值包括两次 `content_format=1`、一次 `target_content_format=0` 和一次 `media_type=11`。搜索的 `field` 控制 `search_type`，`query` 映射到相应子字段。若只看已接入的 13 条路径，顶层请求为 37/44，响应为 30/31。字段出现不表示所有枚举、组合或嵌套字段可用。

MCP 的 14 个输入对象另有 38 个顶层属性位置，按工具分别求和，包括两个工具各自的本地 `offset/max_chars` 和组合工具重复接收的 `media_id`。不要把这 38 项与 OpenAPI 叶子字段混算。注册层默认提供 11 个只读工具，显式开写后共 14 个。HTTP 层为 10 条读路径、3 条写路径。

### 逐接口核对

全部采用 HTTPS POST JSON，表中 `note/`、`wiki/` 分别代指 `https://ima.qq.com/openapi/note/v1/`、`https://ima.qq.com/openapi/wiki/v1/`。请求列列出 HEAD 实际构造的字段，括号为已使用/文档顶层字段。响应同一口径，额外的兼容字段和本地派生字段不计入分子。写操作另见第 5 节。

| 上游路径 | 对应工具 | 请求及差距 | 成功响应 data |
| --- | --- | --- | --- |
| `note/list_notebook` | `ima_list_notebooks` | cursor、limit、version（3/3） | note_folder_infos、next_cursor、is_end、next_version、need_update（5/5） |
| `note/list_note` | `ima_list_notes` | folder_id、cursor、limit，缺 sort_type（3/4） | note_book_list、is_end（2/2），另接受 next_cursor |
| `note/search_note` | `ima_search_notes` | search_type、query_info、start、end，缺 sort_type（4/5） | search_note_infos、is_end、total_hit_num（3/3） |
| `note/get_doc_content` | `ima_get_note` | note_id、target_content_format 固定 0（2/2） | content 字符串（1/1） |
| `note/import_doc` | `ima_create_note` | content_format、content、folder_id，缺 folder_name（3/4） | note_id（1/1） |
| `note/append_doc` | `ima_append_note` | note_id、content_format、content（3/3） | note_id（1/1） |
| `wiki/get_knowledge_base` | `ima_get_knowledge_bases` | ids，1–20 个唯一字符串（1/1） | infos（1/1） |
| `wiki/get_knowledge_list` | `ima_list_knowledge` | cursor、limit、knowledge_base_id、folder_id（4/4） | knowledge_list、is_end、next_cursor、current_path（4/4） |
| `wiki/search_knowledge` | `ima_search_knowledge` | query、cursor、knowledge_base_id，无 limit（3/3） | info_list、is_end、next_cursor（3/3） |
| `wiki/search_knowledge_base` | `ima_search_knowledge_bases` | query、cursor、limit（3/3） | info_list、is_end、next_cursor（3/3） |
| `wiki/get_addable_knowledge_base_list` | `ima_list_addable_bases` | cursor、limit（2/2） | addable_knowledge_base_list、next_cursor、is_end（3/3） |
| `wiki/get_media_info` | `ima_get_media_info` | media_id（1/1） | media_type、notebook_ext_info，丢弃 url_info（2/3） |
| `wiki/add_knowledge` | `ima_add_note_to_knowledge` | media_type、title、knowledge_base_id、folder_id、note_info，缺 media_id、web_info、session_info、file_info（5/9） | media_id（1/1） |
| `wiki/check_repeated_names` | 无 | 缺 params、knowledge_base_id、folder_id（0/3） | results 数组含 name、is_repeated（0/1） |
| `wiki/create_media` | 无 | 缺 file_name、file_size、content_type、knowledge_base_id、file_ext（0/5） | media_id、cos_credential（0/2） |
| `wiki/import_urls` | 无 | 缺 knowledge_base_id、folder_id、urls（0/3） | results 映射含 url、ret_code、media_id（0/1） |
| 组合读取，不增路径数 | `ima_read_knowledge_note` | media_id → get_media_info → 仅类型 11 取 note_id → get_doc_content | 合并媒体投影和纯文本页，其他类型报 UNSUPPORTED_MEDIA |

## 3. 旧字段、分页与内容完整性

对应 `src/notes.ts:21–131`、`src/knowledge.ts:21–196`、`src/fields.ts:1–96`。下表以各结构体的标量或标量数组属性为分母，嵌套对象展开，共用结构只列一次。可选字段按存在且类型符合时计算。

| 结构 | 旧版保留及转换 | 未保留或受限 |
| --- | --- | --- |
| NoteFolderInfo（4/7） | folder_id、name、parent_folder_id、folder_type | create_time、modify_time、note_number |
| NoteBookInfo 含 NoteExtinfo（6/8） | note_id、title、summary、modify_time，展平 note_ext_info.folder_id 和 folder_name | create_time、cover_image。modify_time 仅接收数值 |
| SearchNoteInfo | 展平 note_book_info，highlightInfo.doc_title → highlight | 未透传其他高亮键。正文检索可能只有标题高亮，不能据此断言匹配片段 |
| KnowledgeBaseInfo（3/5） | id、name、description。按请求顺序将 infos 映射转为数组，补 missing_ids | cover_url、recommended_questions。缺失 ID 本身不能区分不存在与无权访问 |
| SearchedKnowledgeBaseInfo（2/3）及 AddableKnowledgeBaseInfo（2/2） | id、name，兼容 kb_id、kb_name 两组别名，非空值冲突即拒绝 | 搜索结果的 cover_url。可见和可添加分开查询，不能据此判定个人或共享属性 |
| KnowledgeInfo（3/3）和 SearchedKnowledgeInfo（4/4） | media_id、title、parent_folder_id，检索另有 highlight_content。兼容整数 media_type，派生 kind | 检索片段无全文保证，未输出跨库范围、所在库 ID 或汇总命中数 |
| FolderInfo（3/6） | folder_id、name、parent_folder_id。支持无类型的显式目录和类型 99 的 media_id/title 别名 | file_number、folder_number、is_top，目录和 current_path 均受影响 |
| 媒体详情（2/4 叶子） | media_type、类型 11 的 notebook_ext_info.notebook_id → note_id。补请求 media_id、type_name，兼容可选库及父目录 ID | 丢弃 url_info.url 和 url_info.headers。类型 11 缺笔记 ID 时报 INVALID_RESPONSE。保留未知整数类型但统一显示“其他媒体” |

- **ID 与参数。** Zod 严格对象拒绝额外键。ID 是 1–2048 个 UTF-16 码元的非空白、无控制字符字符串，保留前导零及超长数字。游标和笔记本版本最长 8192。普通搜索词去首尾空白后 1–512，搜库可为空。笔记本与知识库子目录都叫 folder_id，来源不同。1.1.11 笔记说明警告笔记本 ID 不用 `"0"`，代码未按上下文区分。不要把这条提示扩大为全局拒绝字符串零，尤其要保留笔记本首游标和知识库 ID 的回归。
- **列表。** 默认每页 20，笔记本、笔记、搜库上限 20，可添加库和目录上限 50。笔记本首游标为 `"0"`，其他列表为 `""`。非末页的下一游标缺失、空白、过长或等于当前值会拒绝整页。内部 `findPage` 另检查非相邻循环，最多 10 页，即笔记本内最多检查 200 条笔记、可添加库或目录最多 500 条。普通逐页工具不跨调用记忆游标。仅库内检索在两个分页字段都缺失时保留命中并标记 `pagination=not_provided`。1.1.11 的 ListNoteRsp 没有列出 next_cursor，合成非末页确实触发 INVALID_CURSOR。若实测如此，应保留已取得条目并标记无法继续，写前授权仍须证据充分。
- **搜索。** 标题/正文分别发送 0/1 和 query_info.title/content，start/end 默认 0/20，跨度 1–20，本地 next_start 取 end。SortType 枚举有修改时间、创建时间、标题、大小四值。参考表对 search_note 明列 0–3，列表只说明默认 0，子技能对大小排序另提及未列为接口的名称。应分别验证非默认组合。没有联合检索、递归浏览、按时间过滤、批量正文或导出工具。
- **正文。** 仅以格式 0 获取作者有权限访问的字符串，文档另列格式 2 JSON，格式 1 Markdown 读取明确不支持。每次续读重新请求全文，先脱敏再按 Unicode 码点切分，默认 4000，最大 32000，offset 超过长度报 OFFSET_RANGE。返回 note_id、format、content、offset、next_offset、is_end、total_chars。没有版本快照，期间编辑可造成遗漏或重复。2 MiB 是完整 HTTP 响应上限，调小页长无法解决。服务端若已截断，本地 is_end 也只能说明本次返回数据已读完。

### 手机 AI 速记

**状态为缺少必要测试样本。** 旧工具可按笔记标题、正文或笔记本找候选，列表只有修改时间。入库后可从目录或库内命中取 media_id，再查媒体详情。类型 11 指向一篇笔记，15 代表录音文件，二者均不足以证明有手机速记。旧版对类型 15 没有专用名称或原件请求。两份参考表未定义独立的速记查询或逐字稿接口，格式 2 的内容块结构也未在表内承诺。

后续应在隔离样本上按同一 note_id 对照手机显示、格式 0、格式 2、关联前后目录及媒体详情、MCP 的每页输出。分别核实标题、毫秒级创建时间、转写独有语句与首尾、原生纪要、速览、说话人、时间戳、音频及其时长、手记、插图、分段和续录。记录字段路径、长度、缺失原因、权限和索引延迟，避免保存原文、授权地址或真实 ID。summary 是简介，highlight_content 是命中片段，均不可当作逐字稿或完整纪要。未拿到样本时不据此推断上游未开放。

## 4. 文件、图片和 URL 的实际边界

HEAD 没有用户文件访问、上传、下载、外部 URL 拉取或 MCP 图片结果。按 1.1.11 的 `preflight-check.cjs` 中 EXT_MAP 统计，知识库文件上传为 **0/11 类、0/22 个扩展名**。以相同 22 项为对照，原件下载实现为 **0/22**，这不代表上游为每个格式都保证提供下载。媒体名称仅专门区分 1、2、6、11，目录识别另用 99。

| 知识库类型 | 扩展名 | 预检大小上限 |
| --- | --- | --- |
| 1 PDF、3 Word、4 PPT、15 录音 | pdf、doc、docx、ppt、pptx、mp3、m4a、wav、aac | 200 MiB，音频另限 2 小时 |
| 5 Excel、7 Markdown、13 文本、14 XMind、20 HTML | xls、xlsx、csv、md、markdown、txt、xmind、html | 10 MiB |
| 9 图片 | png、jpg、jpeg、webp | 30 MiB |
| 21 EPUB | epub | 50 MiB |

- **图文笔记。** 旧版只透传非空 Markdown，每次最多 256000 个 UTF-16 码元。表格、代码、列表、引用、链接可作为文本提交，未验证渲染或保真，没有下载、编码、验图或分批逻辑。官方图片脚本要求 PNG、JPEG、WebP 原始字节严格小于 3 MiB，先全部预检，再按原顺序以文字段和单图 Data URL 逐批调用 append_doc。接近上限的一张图仅 Base64 就达 4194304 个字符。应分开限制普通文本、解码字节、总批数与总字节，记录已确认批次、失败或未知批次及原笔记 ID。禁止整篇重放。脚本的临时换链分支另用 upload_temp_file 和 get_access_url，普通凭证适用性未证实，不作为必要依赖。
- **文件。** 官方预检脚本按 MIME 优先、扩展名回退和文件大小判断，未检查实际音频时长或容器内容。`application/zip` 也映射到 XMind，不能只依赖 MIME。上传前应校验实际格式、文件名、大小、时长及目标目录。查重 params 含 name、media_type，1–2000 条。知识库子技能要求所有文件含 15 查重，参考表的适用列表遗漏 15。需单测录音并保留拒绝原因，不能把查重失败解释为无重名。重名默认停下或跳过，保留两份时明确改名再查，不覆盖。
- **COS 与关联。** create_media 文件名上限 1024 字符，扩展名不带点。临时凭证仅在服务内部使用。官方示例脚本整文件读入并以命令行传密钥，不适合直接复用。用受控流式 PUT、限时取消、校验长度及可得的完整性证据。确认后再按原文件名、media_id 及 file_info 的 cos_key、file_size、file_name 提交，另有秒级 last_modify_time 和敏感 password 字段。后者不宜当普通明文工具参数传递。分别记录对象上传、知识关联、目录回读、媒体回读和索引可见性。
- **网页与会话。** import_urls 用于 2/6，每批 1–10 条，逐条检查结果映射、ret_code 和 media_id。参考表要求 folder_id 并允许根目录传库 ID，子技能示例则省略根目录且禁止传库 ID。应独立验证根与子目录，避免写出后改参数探测。文件型 URL 另走受控下载和文件流程。add_knowledge 另列 web_info.content_id 和类型 12 的 session_info.content_id，未见独立会话枚举接口。类型 16 视频解析明确不支持技能添加。其他脚本注释或未知枚举不足以证明可写。
- **原件。** 1.1.11 允许 get_media_info 成功但不返回 url_info。有授权时仅内部使用该 URL 和必要请求头。原件、官方解析正文、官方摘要、检索命中应分别标注。文档未承诺每种媒体都有解析文本。不引入本地文档解析、语音识别或总结引擎。

## 5. 权限、传输与写入证据

### 应保留的边界

- `src/cli.ts` 无参数使用 stdio，`--version`、`--help`、`doctor` 独立运行，错误参数退出码 2。doctor 只显示版本、Node、配置是否存在、只读状态、白名单数量和离线标记。它不能证明连接、身份或账号权限。
- `src/config.ts` 只接受 IMA_OPENAPI_CLIENTID、IMA_OPENAPI_APIKEY 两项环境凭证，去空白后检查可打印 ASCII、1–4096 长度和常见占位符。仅 IMA_READ_ONLY 精确等于小写 `false` 时开写。IMA_ALLOWED_BASE_IDS 按英文逗号拆分、修剪、去空及去重。空集合禁止挂库，仍允许显式开写后的新建与追加，读取也不受此集合限制。客户端确认共享范围属于独立控制。
- `src/server.ts:51–80` 隐藏未启用写工具，`src/fields.ts:79–96` 在执行前再拒写，`src/http.ts:130–171` 按端点第三次检查。工具不能传入凭证、开关或任意端点。白名单与目标核验在挂库业务函数内，新写流程须显式复用，不能只依赖 HTTP 层。
- HTTP 只向固定 ima 主机发送两个凭证头、JSON 和版本上下文，凭证模式 omit，重定向 manual。先限制响应字节数、严格 UTF-8 解码，再校验对象、code/retcode 安全整数及 data 对象。存在非零业务码即拒绝。401 或 20004/200002 归鉴权，429 或 110021/200001/20002 归限频，403 或 110030/220030/210005/210011/210034 归权限，408、5xx 优先判暂不可用。110010/210003 也归暂不可用。未分类业务错误保留数值，不透传原始消息。
- 单请求 8 秒、单工具 30 秒、每个 service 实例最多 4 个并发，超额 BUSY。取消信号传到网络及退避。只读遇网络中断、超时、限频或暂不可用，等待 400 ms 后最多再试一次。完整坏 JSON、非法编码、超限及主动取消不会作为正常断流重试。写请求不自动重发。

### 写入证据及风险

| 动作 | 写前及写后判定（src/writes.ts） | 不应过度推断 |
| --- | --- | --- |
| 新建 | import_doc 回执 note_id → 纯文本核验 → 若指定笔记本则在该笔记本分页找同一 ID，显式归属必须一致 | 可接受限定列表命中但未回显归属。正文仅容许换行、首尾空白和有限 ATX 标题转换，代码围栏或缩进会限制标题转换 |
| 追加 | 先读原文，再 append_doc，核对回执 ID、旧正文前缀和净增段落 | 旧内容变化即冲突。没有版本锁、事务、回滚或跨请求幂等键。相同调用再次发起会重复追加 |
| 挂库 | 本地白名单 → 可添加列表 → 详情 → 目录路径 → add_knowledge → 媒体关联笔记 → 目录中同一媒体的标题、父目录、类型和路径 | 根请求省略目录，根 ID 用库 ID 核对。路径节点缺父 ID 可由顺序补证，**命中条目**缺父 ID 仍会判证据不足。旧兼容说明对此表述过宽 |

`verified` 需取得必要证据。`accepted_unverified` 用于已受理但缺有效回执 ID、回读失败、标题可能截短、格式难比对或索引未见。`partial_success` 表示已受理且发现明确对象、位置、标题或原文冲突。以上三种都可能是 `isError=false`，调用者必须检查 status。提交阶段明确失败为 `error.status=failed`，断流、超时、在途取消、响应无效或超限、上游暂不可用为 `unknown` 和 WRITE_OUTCOME_UNKNOWN。提交前拦截可能只有错误码。保留已知 ID 与 recovery，只读核对后再决定下一步。对 210009/100009 单篇规模错误应明确停止同篇追加，不自动拆篇。批量接口还须识别逐项失败，不能将总业务码映射为每项成功。

### 新增能力前应优先处理

1. **隔离授权信息。** `src/server.ts:33–49` 按键名跳过所有名为 content 的字符串，当前两类正文已提前脱敏。新增嵌套 JSON 或批量结果若直接沿用，会漏检同名子字段。序列化替换也不处理对象键，不能将以 URL 为键的 results 或原始响应直接返回。先按业务结构筛选并逐值脱敏，再分页。对疑似敏感的游标或 ID 发出明确不可续读提示，避免把替换后的字符串当有效令牌发送。
2. **分开网络和文件权限。** 旧版没有用户文件系统边界。新增时默认关闭本地读、写目录及远程抓取，限制到明确根目录，检查真实路径、符号链接、Windows 联接、盘符、UNC、备用数据流和换链竞争。只处理普通文件，临时文件独立、输出排他创建，拒绝覆盖。校验 URL 协议、端口、解析地址和实际连接，拒绝本机、内网、元数据地址和不安全跳转。OpenAPI、COS、媒体授权、公共资源分用请求头与目的地策略。不能让原始错误、命令行、诊断或日志泄漏临时授权。
3. **限制资源。** HTTP JSON 仍完整累积到内存，正文还按码点建数组。解码中途失败时原代码释放 reader 锁，只有超限路径主动取消流。大文件另设流式预算、总体和空闲超时、取消传播、异常清理、并发及批量上限。上传或写出后断流要保留分阶段状态，禁止盲目重传或补写。

## 6. 协议及合成验证

`src/stdio.ts` 与 `serveStdio(legacy: "serve")` 共同支持 2025-11-25 的 initialize 和 2026-07-28 的 server/discover。现代连接逐条检查显式版本，错误日期版本返回 -32022，参数错误和未知方法清理回显。SDK 校验错误在适用时转为 INVALID_INPUT。每个工具都有描述和严格输入对象，标注 readOnlyHint、idempotentHint 与读写属性一致，destructiveHint 为 false，openWorldHint 为 true。保留旧名、参数默认值、返回类型和错误恢复方式。新增本地落盘、远程访问应独立决定权限与标注。

正文两工具的文本 JSON 始终包含完整当前页并与 structuredContent 一致。其他工具序列化结果超过 32000 个 UTF-16 码元时，文本只提供合法 JSON 截断提示。新结构化正文和批量结果需要可续读的文本退路，图片结果需专测不支持图片的客户端。

**完整基线来自任务方已通过的 npm run verify，共 154 项测试。** 下表按 HEAD 中实际注册的 node:test 用例计数，循环展开，单个测试内部多次断言只计一次。它不是代码行覆盖率或账号验收。

| 文件（test/） | 项数 | 已覆盖的主要行为 |
| --- | ---: | --- |
| http.test.mjs | 42 | 配置、双业务码、状态优先级、断流、超时、坏数据、脱敏、取消和并发恢复 |
| read.test.mjs | 22 | 两种正文与五类分页样本、列表、无分页命中、字段别名、稳定 ID、目录及参数拒绝 |
| redaction.test.mjs | 17 | 中英文链接边界、括号、Markdown、凭证、长文本、分页前后双输出一致性 |
| write.test.mjs | 42 | 三种写入路径、三类目标证据、冲突、循环、异常回执、提交次数和恢复 |
| protocol.test.mjs | 9 | scripts/smoke.mjs 中两代协议各四组及一组版本拒写，真实子进程、SDK 和独立 JSON-RPC，模拟 HTTP |
| release.test.mjs | 22 | 仓库和标签、运行时、归档、许可、渠道、来源证明、OIDC 环境与只读轮询 |

**本次独立复核。** Node 24.15.0 在内存中通过模块加载钩子从 git show HEAD 取得源码、包元数据和测试，转换 TypeScript，禁用真实 fetch，未写 dist。上表前四组 123/123 通过，另有 8/8 个临时审计检查通过，合计 131 项，失败、取消、跳过均为 0。临时检查未加入测试仓库，也不计入 154。未重跑会写入共享目录的打包、发布夹具或协议子进程。8 个检查确认了以下基线行为。

1. 读取前后 HEAD 未变化。
2. list_note 有记录、is_end=false 但无 next_cursor 时整页报错。
3. 排序、格式 2、folder_name、256001 字符追加均在请求前拒绝。
4. 列表移除创建时间、封面和未知扩展，保留修改时间及笔记本 ID。
5. 类型 15 即使合成响应带原件访问字段，仍仅输出元数据且拒绝库内笔记读取。
6. 两次独立的同内容追加各自 verified，结果保留两份。
7. 形似 token 赋值的合成游标在输出时被改变。
8. 即使路径完整，目标媒体未回显父目录时仍为 accepted_unverified。

`test/fixture.mjs` 的 contract 在读写测试中逐一断言了 13/13 条已接入路径的请求形状。真实 stdio 子进程的合成网络夹具只承接 list_notebook、get_doc_content、get_media_info、import_doc 四条，即 4/13。其余路径有服务层测试，缺少逐个成功的协议调用证据。旧客户端文档记录的是历史 Windows 本地构建的配置与工具发现。没有真实账号、原件、手机界面、图文内容、全格式上传下载、真实 npm OIDC 发布或所有客户端显示边界的新验收证据。

## 7. 发布与验证层建议

| 环节 | HEAD 已有保障 | 升级时的具体检查 |
| --- | --- | --- |
| 文档 | scripts/check-docs.mjs 核对两份 README、CHANGELOG、SECURITY 和 docs 根层共 11 份文档，验证三处工具表、两套客户端模板、示例、命令和 CLI | 当前固定 14 个工具，且脚本不递归检查子目录。保留原 14 项的独立契约断言，另按权限组合精确比较新增清单，覆盖嵌套文档与链接。更新版本头时同步 test/fixture.mjs |
| 构建 | verify 依次运行 Biome、严格类型、构建及入口 chmod、合成测试、文档和制品检查 | 先在干净检出运行 `npm ci --ignore-scripts --no-audit --no-fund`、`npm run build`、`npm run verify` 和 `git diff --check`。避免旧 dist 残留。新增 live 测试独立于默认通配符，默认不继承用户凭证 |
| 安装制品 | scripts/pack.mjs 与 verify-artifact.mjs 隔离 HOME 和 npm 配置，从 src 推导文件，检查 SHA256SUMS、SHA512、普通文件、shebang、0755、清单与 README/许可字节。Windows 仅在生成时修正入口权限 | 当前应有 13 个文件，即 9 个 dist JS、package.json、双语 README、LICENSE。压缩包上限 8 MiB，解包上限 32 MiB。运行依赖名称被精确锁定为两项。不得放宽为任意依赖。路径白名单无法检测允许文件中的秘密，另对打包字节做脱敏检查 |
| 仓库外验证 | 离线 publish dry-run、仓库外安装 tgz 及生产依赖、检查开发依赖缺席、bin 版本、离线 npm exec doctor 和安装入口双协议冒烟。生产依赖安装可能联网 | 在含中文及空格的新目录重复安装原始 tgz，验证模块开关、图片、长 JSON、批量部分成功、在途取消、EOF 和资源释放。自定义 HTTP 客户端须另加离线拦截，不能只替换 fetch |
| CI | ci.yml 在 main、feature/** 推送、PR 和复用工作流运行。Ubuntu 24.04 / Node 22.14.0、Windows Server 2025 / Node 26.x 先验，Ubuntu 24.04 / Node 24.x 构建候选并上传 14 天 | 保持现有矩阵，不恢复已移除作业。Windows 11、Ubuntu 22.04、macOS 及桌面客户端分别记录本地实测。不能用 CI 配置代替实际通过记录 |
| 正式发布 | publish.yml 限定目标公共仓库的新标签，复用 CI，验标签解引用和 origin/main 祖先、完整 64 位提交、制品 ID、同一 tgz 摘要、许可及 SemVer。仅 npm 环境的 publish 作业获 OIDC，Node 24.x、npm ≥11.12.1 | 保留工作流固定提交、禁生命周期、无长期令牌、无重建、同版本摘要冲突拒绝、next/latest 分渠道防降级。发布策略脚本依赖所选 npm 自带模块，升级 Node/npm 后复测。祖先检查不保证等于 main 最新提交 |
| 发布后 | scripts/release.mjs 最多提交一次，累计等待 0、30、90、180、300 秒只读复查。无发布权作业安装精确版本，核对 registry、来源证明、签名、bin 及 doctor | 对照同次运行原始制品的 SHA256 和 SHA512，区分 Git 提交、tgz 和上传归档摘要。真实发布、标签和渠道变更另需授权。无凭证检查不能替代账号业务测试 |

**建议的验收顺序**　先冻结旧工具的请求、权限、分页和回读断言，再补字段差异与错误分支，最后在隔离授权范围内逐格式核对原件、检索、正文和摘要。手机速记单独对照原始证据。合成测试、真实协议、安装制品、真实账号和发布状态分别记账。
