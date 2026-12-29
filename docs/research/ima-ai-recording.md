# 手机 AI 速记与录音纪要的读取边界

**结论**　可以按日期和关键词查找候选笔记，对比同一笔记的纯文本与结构化 JSON，并按路径读取其中实际存在的内容。上述桥接能力的状态为**已实现，自动化测试通过，等待真实账号验证**。手机速记各字段的状态为**缺少必要测试样本**。尚不能断定普通 OpenAPI 能否返回完整逐字稿或腾讯原生纪要，也不能把未发现专用接口当作无法读取的证据。

## 核查依据

- 腾讯在 [App Store 的产品说明](https://apps.apple.com/cn/app/id6737188438) 中将录音原文与纪要列为手机端产物。该说明没有定义 OpenAPI 如何表达它们。
- 从 [ima 接入页](https://ima.qq.com/agent-interface) 对应的 [官方技能包 1.1.11](https://app-dl.ima.qq.com/skills/ima-skills-1.1.11.zip) 复核。2026-12-29 直接下载的压缩包 SHA-256 为 `08de03960dd2ab69fd50de68c8403cab492e171e7fdea48ff322aedb8ecaeb20`，与本地核查包一致。仅静态阅读，未执行包中脚本。
- `notes/references/api.md` 在 [1.1.10](https://app-dl.ima.qq.com/skills/ima-skills-1.1.10.zip) 和 1.1.11 中逐字节一致。对照 `notes/SKILL.md`、`knowledge-base/SKILL.md` 和 `knowledge-base/references/api.md`，本次未找到专门列出手机速记、获取转写、获取纪要或解析速记块的公开契约。两版知识库接口参考的变化集中于上传预检说明。

| POST 路径 | 可核对的输入与返回 | 证据边界 |
| --- | --- | --- |
| `/openapi/note/v1/list_notebook` | 首次 `cursor="0"`，`limit` 1–20，可带 `version`。查看 `note_folder_infos`、`next_version` 和 `need_update` | 识别测试笔记本，笔记本创建时间不能用于判定录音时间 |
| `/openapi/note/v1/list_note` | 首次 `cursor=""`，可给 `folder_id`、`sort_type`，每页 1–20。查看 `note_book_list` 的 ID、标题、时间、简介、封面与扩展信息 | `summary` 是笔记简介。公开扩展字段说明了所属笔记本，没有保证存在录音标记 |
| `/openapi/note/v1/search_note` | `search_type` 为 0 标题或 1 正文，`query_info` 传对应字段，`start/end` 差 1–20。查看 `search_note_infos`、`highlightInfo`、`total_hit_num` | 正文命中与标题命中分开记录，高亮不能代表完整正文 |
| `/openapi/note/v1/get_doc_content` | 本人笔记 `note_id`，`target_content_format` 为 0 纯文本或 2 JSON，读取响应 `content` 字符串。读取不支持 1 Markdown | 没有公开的速记内部 JSON 模型，也没有上游分段参数。两种格式应分别取证 |
| `/openapi/wiki/v1/get_knowledge_list` | 按测试库和目标目录翻页，记录条目 `media_id`、`media_type`、上级目录 | 可核实目录归属，单凭标题无法认定对应同一条手机记录 |
| `/openapi/wiki/v1/get_media_info` | 按 `media_id` 查详情。类型 11 可由 `notebook_ext_info.notebook_id` 得到笔记 ID，类型 15 表示录音。非笔记媒体可能有服务端专用的 `url_info` | 不能预设手机速记的媒体类型。独立上传的音频不能代替手机速记对照。不得把签名链接和请求头交给模型 |

项目联调反馈中，部分顶层自建笔记本的 `parent_folder_id` 为空字符串。仅在 `folder_type=0`、ID 与名称有效且创建时间、修改时间、笔记数均为非负安全整数或相应十进制串时，将空父 ID 视为省略。其余情况仍按原规则校验。搜索总数 `total_hit_num` 可为十进制串，正文高亮可见于 `highlightInfo.format_content`。这些兼容分支使用合成数据回归，与手机速记验收分开记录。

## 日常查找和读取

可以这样要求客户端执行。

> 在我指定的测试笔记本里找今天下午创建的客户拜访笔记，先列出标题、创建时间和笔记 ID。对确认的笔记分别检查纯文本与 JSON 中的原文和纪要线索。只引用确实读到的内容，附上来源格式、笔记 ID 和路径。缺失、截断或身份未确认的部分单独说明。

1. 用 `ima_list_notebooks` 确认笔记本，再调 `ima_list_notes`。按用户时区将日期转换为 Unix 毫秒，`from_ms` 含起点，`before_ms` 不含终点。`time_field` 默认 `create_time`，续录时也按 `modify_time` 补查。两个时间均是笔记时间。列表排序可选 0 修改、1 创建、2 标题。官方技能说明将 3 大小标为仅搜索使用，参考文档的列表例子只明确了 0，实际排序效果待测。
2. 可用 `ima_search_notes` 分别按 `field=title` 和 `field=content` 检索，支持 `sort_type` 0–3。搜索的笔记本筛选及两工具的时间筛选在本地按已读页执行。列表的 `folder_id` 由上游处理。`max_pages` 默认 1，上限 10。筛选或合并多页时看 `scope.scanned`、`matched` 和 `missing_metadata`。搜索的 `total_hit_num` 是筛选前上游总数。即使当前页无匹配，只要 `is_end=false` 就继续列表的 `next_cursor` 或搜索的 `next_start`，搜索需同步增加 `end`。
3. 只对获准的候选 ID 调 `ima_get_recording_evidence`。默认 `source=both` 分别请求 0、2，可用 `markers` 给出 1–10 个手机端对照短语。工具在脱敏文本、JSON 键和字符串值中查找字面子串，每个键或字符串只报每个词的首次命中。默认词仅供探索。命中和未命中均不能证明是否为速记。
4. 分别查看 `sources.text` 和 `sources.json`。若 `partial=true`，记录该格式的错误。每种格式独立返回 `hits`、`is_end` 和可选的 `next_start`，后续指定单一 `source` 和 `start`。线索页翻完仅表示已扫描该次响应。对比各页 `revision`，如有变化，从头重新取证。
5. 纯文本用 `ima_get_note` 读取。JSON 用 `ima_get_note_structure`，其 `pointer` 为脱敏树的 [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901)，留空即根。用 `view=blocks` 逐层浏览直接子项并查看预览，`offset` 按子项数计算。路径太长时从可寻址父节点导出。用 `view=text` 读取字符串节点。命中的 `location=value` 时才可以把线索的 `offset` 用于对应文本，`location=key` 的偏移只指键名。
6. 完整核对时从 `offset=0` 开始，用 `next_offset` 和原格式的 `revision` 一直续读到 `is_end=true`。文本和 JSON 字符串按脱敏后的 Unicode 码点计数，默认每页 4,000，最多 32,000。默认 `view=json` 以紧凑 JSON 返回，只有整段装入一页时才有 `value`。若 `fragment=true`，将全部 `content` 按顺序拼接后再解析。超出 JavaScript 安全整数范围的整数以字符串保留。若客户端只显示截断提示，查看 `structuredContent` 或缩小页长。
7. 多笔记可用 `ima_get_notes`，`note_ids` 限 1–10 个不同 ID，`format` 为 `text` 或 `json`。逐项检查错误和续读位置。查看知识库中的样本时从 `ima_list_knowledge` 和 `ima_get_media_info` 核对 ID，再按实际类型读取。

每次续读都重新请求同一篇笔记。校验值只比较该格式脱敏后的内容，不能保证两种格式来自同一时刻。HTTP 响应超限、结构超限、游标循环、偏移越界和版本变化均需单独处理。无上游总长度或手机对照时，不能据本地页尾判断转写是否完整。客户端后续的分析、总结或对知识库的检索应与腾讯原生内容分开标注。

## 手机实测记录

本专项仅使用合成响应验证桥接，不读取个人账号。下表中“待测”统一表示**缺少必要测试样本**。不能从测试中推断腾讯已开放或未开放某个速记字段。

| 能力 | 实际可读 | 待核对来源 | 内容完整性判据 |
| --- | --- | --- | --- |
| 速记标题与 ID | 待测 | 列表与两种搜索 | 手机标题、同名消歧、稳定 ID 一致 |
| 创建与修改时间 | 待测 | 笔记元数据 | 按相同时区与手机对照，另记录起录时间 |
| 完整逐字稿 | 待测 | 格式 0、2 分别核对 | 原文独有短语、首中尾段及完整逐段文本一致 |
| 腾讯会议纪要 | 待测 | 格式 0、2 与手机纪要页 | 全部章节逐项一致，不能用简介代替 |
| AI 总结与速览 | 待测 | 手机对应视图、两种格式 | 每个视图独立核对来源和缺段 |
| 说话人 | 待测 | 逐段对比两种格式 | 姓名与实际发言顺序对应 |
| 发言时间戳 | 待测 | 逐段对比两种格式 | 核对单位、相对起点与每段位置 |
| 原始音频与时长 | 待测 | 真实速记引用、获准的媒体详情与下载 | 核实来源、时长、起止及完整文件，不以直接上传件代替 |
| 图片 | 待测 | JSON 实际子项、手机插图 | 区分图片引用、可读图片和笔记封面，核对顺序和数量 |
| 手动备注 | 待测 | 格式 0、2 与手机备注 | 逐条核对独有文字及相对位置 |
| 多段录音与续录 | 待测 | 续录前后、各段独有短语、两种格式 | 每段首尾、段数、顺序、笔记 ID 和修改时间 |
| 与知识库的关联 | 待测 | 测试目录、媒体详情和原笔记 ID | 比较挂库前后两种格式的差异及权限 |

在独立授权范围内准备普通 Markdown 笔记、直接上传音频、手机速记、已挂测试库的速记，以及客户端支持时的多段或续录样本。建议使用合成编号 `IMALINK-3576`，安排原文独有的短语、图片和手动备注，手机上另选纪要独有短语。记录手机生成完成时间与首次可检索时间。用相同账号在测试范围内比较手机、官方两种响应、媒体详情和 MCP 输出，仅保留脱敏的字段路径、计数、匹配状态与错误类别。

排查顺序为身份与 ID、搜索范围与分页、本人权限及索引延迟、两种格式的上游返回、脱敏与结构解析、MCP 分页和客户端显示。业务码 210005、210011、210034 涉及作者或共享权限。单个样本未出现原文时，只能记录该样本和这次调用的结果。不要调用客户端私有接口，也不要重做转写或重写摘要来填补缺项。
