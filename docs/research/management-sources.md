# 知识库、笔记本和组织管理接口的证据与边界

**2026-12-29 · ima-link 0.2.0 第二轮验收**。从 `203dfb3` 继续，本轮普通 OpenAPI 账号在专用测试范围内通过 **11 条独立扩展路径**（2 读、9 写）和 **2 个现有路径的扩展参数**。实现对应 9 个新 MCP 工具和 2 个已有工具。官方 ima-skills 1.1.11 的统计仍为 16 条公开业务路径，另计版本检查。管理扩展默认关闭，启用和恢复步骤见[管理指南](../management.md)。

本页把三类证据分开记录。**本轮实测**来自项目提供的脱敏验收结果，表示这个账号在所述条件下调用成功。**实现**说明当前源码发送什么、怎样回读。**社区**链接用于追踪参数来源及版本差异，不能替代本轮实测或腾讯的公开承诺。合成回归只验证代码行为。未记录真实 ID、凭证、原始回执或私人内容。

| 本轮资源 | 实际创建 | 回读和权限证据 |
| --- | --- | --- |
| 独立笔记本 | 1 个 | `add_notebook` 后由同一账号的 `list_notebook` 核对笔记本名称与 `folder_id` |
| 私人测试知识库 | 1 个，固定 `KBT_MINE_KB` | 同一 ID 的搜索结果为个人知识库、创建者、成员数 1。可添加列表和详情中的身份一致 |
| 一级目录 | 7 个 | 根目录列表和子目录路径均核实，包含 `nested` |
| 二级目录 | 1 个 | `nested/level-2` 的父目录 ID、名称和完整路径已核实 |

这里的私人属性以腾讯对个人库的说明和上述同一对象的多项回读为依据。未用第二账号做访问测试，没有取得完整访问控制名单。此结果不覆盖其他账号、共享库、订阅库或其他建库枚举。

## 腾讯公开资料与授权边界

- [腾讯 ima 接入页](https://ima.qq.com/agent-interface)的[公开安装说明](https://fe-static.ima.myqcloud.com/ima/assets/agent-interface/assets/index-BcXRDubZ.js)列出笔记读取、检索、新建与追加，以及知识库检索、导入和资料获取。本轮调研归档的 [ima-skills 1.1.11](https://app-dl.ima.qq.com/skills/ima-skills-1.1.11.zip) 的 SHA-256 为 `08de03960dd2ab69fd50de68c8403cab492e171e7fdea48ff322aedb8ecaeb20`。[SkillHub 官方条目](https://skillhub.cn/skills/tencent-adm/ima-skills)在核查时显示 1.1.10。[同名管理技能](https://skillhub.cn/skills/indiv-weishui/ima-knowledge)的发布者是第三方。
- 包内 `ima-skill/notes/references/api.md` 和 `ima-skill/knowledge-base/references/api.md` 分别列出 6 和 10 条业务路径。未见下表的独立管理扩展。笔记参考第 160、357 行分别说明关联笔记本名称和同名错误码。知识库参考第 43–87 行列出详情、可添加库及搜索结果的字段，未承诺返回仅本人可见的标志或完整访问名单。参见[原始清单](ima-openapi-inventory.md)、[产品调研](ima-product-capabilities.md)、[能力矩阵](capability-matrix.md)和[社区记录](community-comparison.md)。
- [腾讯 PC 端隐私保护指引](https://privacy.qq.com/document/preview/aca5ed13893d47cfa31697704c2dd366)（2026-12-18 生效）第 1.3 节第 2、3 项区分个人库和共享库。共享库允许创建多个，加入与查看权限另设，亦可设为私密。由此无法推出个人库的数量限制，也不能根据库名、仅一名成员或没有主动分享来认定个人库。[移动端指引](https://privacy.qq.com/document/preview/ba87dc22a84f413583dc19b3285f792e)同节表述一致，核查时公开预览版标注 2026-12-28 更新、2027-01-04 生效，仅作对照。
- [腾讯软件许可及服务协议](https://rule.tencent.com/rule/202410140002)（2026-07-24 生效）第 7.2.2 条提示特定服务可能另有约定，第 7.2.4–7.2.6 条说明公开发布及第三方技能的责任，第 8.2 节对逆向、未经授权的工具接入等行为有限制，并列有法律允许或书面许可的例外。未找到腾讯公开将这些管理扩展授予普通 OpenAPI 凭证的明确说明。账号持有人同意、社区请求得到成功码、第三方代码开源，均不能单独证明平台允许接入或分发。此处仅评估工程依据，未认定所有未列接口都被禁止或一定无权。

## 社区实现的差异

本节只比较第三方资料。项目本轮采用的参数和实际回读结果见后文证据表。

| 证据 | 能够支持的判断 | 证据缺口或风险 |
| --- | --- | --- |
| [Learnima 管理表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md#L1-L51) | 作者转述沙箱技能，建库用 `name, type`，可带 `description, cover_url, recommended_questions`。表中 `1001` 表示个人，`1002` 表示共享，`1004` 表示订阅 | 该表的六项操作为社区转述，建库预期回执仅列 `id, name`。同仓[发布模块](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-publisher/references/kb-configuration.md#L5-L15)另用 `1003` 和 `3` 盘点订阅类，来源与场景不同，不能移植为建库枚举 |
| [ZhaoWen 建库实现](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L572-L600) | 默认将 `mine/personal` 转成 `KBT_MINE_KB`，共享和订阅分别转为 `KBT_SHARED_KB` 和 `KBT_SUBSCRIBED_CREATE_KB` | 第 599 行的 `type` 直接取自本地请求，名称也能回退到输入。没有按 ID 核实服务端类型及可见范围。此封装不能证明整数与字符串等价 |
| [wat2012 建库记录](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/bin/ima.sh#L222-L230)与[校验差异](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/references/official-endpoint-coverage.md#L115-L120) | 作者报告 2026-06-04 使用 `KBT_MINE_KB` 后列表出现新名称，当时校验提示列出个人与共享两种字符串 | 未展示可见性回读、普通凭证对整数 `1001` 的等价处理或订阅参数成功。不能用其他类型试错 |
| [Learnima 目录表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md#L84-L104)、[wat2012 目录记录](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/bin/ima.sh#L205-L221)、[ZhaoWen 目录实现](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L602-L619) | 根目录用 `knowledge_base_id, name`，新目录取 `data.media_id`。前两者描述父目录用 `folder_id`，Learnima 还列可选 `kb_name, folder_name` | ZhaoWen 只确认根目录创建，向子目录传 `parent_folder_id` 的效果未核验，返回的父 ID 取自输入。目录列表的同名响应字段不能直接当作请求字段 |
| [目录 ID 对照](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/references/api-quirks.md#L210-L217)和[目录回读](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L99-L110) | 有作者报告去掉目录 ID 前缀引发 `222001`。目录行可见 `media_type=99`，根条目的父 ID 可能等于库 ID | 原样保留 ID。不要拼前缀、转数值、混用笔记本 ID，或把根条目的父 ID 当作建目录时的必传值 |

## 接口逐项分类

所有已知路径均使用 `https://ima.qq.com` 的 JSON POST。下表按方法和路径去重，额外请求字段单列。完整固定路径和权限判断见 [http.ts](../../src/http.ts)，工具注册见 [server.ts](../../src/server.ts)。

| 类别 | 判定标准 | 本轮处理 |
| --- | --- | --- |
| ① 官方技能包 | 1.1.11 业务参考文件明确列出 | 依照[官方接口清单](ima-openapi-inventory.md)接入，另标未收录的参数 |
| ② 腾讯其他公开材料 | 腾讯发布的产品规则或独立契约 | 个人库可见性有产品依据，未发现新增管理 HTTP 契约 |
| ③ 本轮普通账号实测成功 | 有社区依据且本轮获得普通凭证的成功结果 | 仅封装已验证的操作范围，仍标为实验性 |
| ④ 特定权限 | 有普通凭证被拒或特定身份限制记录 | 标明证据来源，不代入本账号 |
| ⑤ 调用失败或未生效 | 有明确的失败或回读不符记录 | 按具体参数和测试者区分 |
| ⑥ 本轮缺少依据 | 仅有社区报告、参数表或尚无可靠路径 | 不作为可用工具提供 |

### 官方路径与回读依据

下表的请求依据来自 [1.1.11 笔记与知识库参考文件](ima-openapi-inventory.md)。已有路径上的两个扩展字段须单独开启管理扩展。其他基础请求保留原有权限。

| ① 方法与路径 | 核对所用字段 | 本轮用途和限制 |
| --- | --- | --- |
| `POST /openapi/note/v1/list_notebook` | `cursor, limit` → `note_folder_infos` | 按名称、`folder_id` 和自建类型核对。笔记本 ID 与知识库目录 ID 不通用 |
| `POST /openapi/note/v1/import_doc` | `content_format, content, folder_id?, folder_name?` → `note_id` | 官方新建笔记入口，仅作区分。不能从接受名称推断能自动建本 |
| `POST /openapi/wiki/v1/search_knowledge_base` | `query, cursor, limit` → `info_list` | 搜索可见库，实测角色、类型和成员数可用于交叉核对。仅有名称不能确认身份 |
| `POST /openapi/wiki/v1/get_knowledge_base` | `ids` → `infos` | 核对库 ID、名称与简介。详情本身不证明可写或私有 |
| `POST /openapi/wiki/v1/get_addable_knowledge_base_list` | `cursor, limit` → `addable_knowledge_base_list` | 本轮确认同一库允许添加。管理操作还需要身份和本地授权 |
| `POST /openapi/wiki/v1/get_knowledge_list` | `knowledge_base_id, folder_id?, cursor, limit` → `knowledge_list, current_path` | 核实父链、标题、目录及资料位置。根路径可能返回空父 ID，不向子节点放宽 |
| `POST /openapi/wiki/v1/get_media_info` | `media_id` → `media_type` 等 | 文件操作核对类型和可用的身份字段。目录通过路径复核，禁止对笔记改名或移动 |

### 11 条独立扩展路径

以下各行均为 **③ 本轮普通账号实测成功，官方 1.1.11 未收录独立路径**。请求列描述当前实现的上游字段，MCP 参数和权限见[使用指南](../management.md)。回读判据见[创建](../../src/manage.ts)、[标签](../../src/tags.ts)、[改名与移动](../../src/organize.ts)、[广场与简介](../../src/library.ts)。

| 方法与路径 · MCP 工具 | 上游请求字段 | 本轮实测结果 | 社区来源与兼容性风险 |
| --- | --- | --- | --- |
| `POST /openapi/note/v1/add_notebook` · `ima_create_notebook` | `folder_name` | 新建并通过列表确认 `folder_id` 与名称 | [ima-go](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/note.go#L62-L85)、[wat2012](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/references/official-endpoint-coverage.md#L43-L49)。同名码 `210030` 的处理有社区和合成依据，本轮不宣称实际触发 |
| `POST /openapi/wiki/v1/create_knowledge_base` · `ima_create_knowledge_base` | `name, type="KBT_MINE_KB", description?` | 新建后按返回的 `id` 核对个人库、创建者、1 名成员、可添加和详情一致 | [ZhaoWen](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L572-L600)、[wat2012](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/bin/ima.sh#L222-L230)。整数建库未试，不允许回退到其他类型 |
| `POST /openapi/wiki/v1/create_folder` · `ima_create_folder` | `knowledge_base_id, kb_name, name`，子目录加 `folder_id, folder_name` | 一级 7 个、二级 1 个。回执 `media_id` 对应目录 ID，父链及落点通过 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md#L84-L104)。根目录省略父参数，未验证用 `parent_folder_id` 建子目录 |
| `POST /openapi/wiki/v1/tag_list` · `ima_list_tags` | `knowledge_base_id, kb_name, limit=50, keyword?, cursor?` | 读取 `items[].tag_name` 成功 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L76-L105)。漏传页长有报错记录，关键词检索不能证明标签不存在 |
| `POST /openapi/wiki/v1/tag_add` · `ima_manage_tags` 的 `add` | `knowledge_base_id, kb_name, item_id, item_name, tag_name` | 合成资料关联标签成功 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L30-L57)。条目 ID 取自 `media_id`。只能随关联建标签，不能单独建空标签 |
| `POST /openapi/wiki/v1/tag_rename` · `ima_manage_tags` 的 `rename` | `knowledge_base_id, kb_name, old_tag_name, new_tag_name` | 测试标签改名成功 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L106-L124)。作用于全库，拒绝同名和近似名称合并 |
| `POST /openapi/wiki/v1/tag_remove` · `ima_manage_tags` 的 `remove` | `knowledge_base_id, kb_name, item_id, item_name, tag_name` | 成功解除测试条目的关联 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L58-L75)。仅解除单项关联，未调用标签删除 |
| `POST /openapi/wiki/v1/search_knowledge_base_in_square` · `ima_search_square` | `question, cursor, limit` | 公开广场查询成功，读取 `items, next_cursor` | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L636-L674)。末页看空游标。没有命中不能证明私密，不加入或订阅 |
| `POST /openapi/wiki/v1/rename_knowledge` · `ima_rename_knowledge` | `knowledge_base_id, kb_name, media_id, name` | 文件与 `media_type=99` 目录分别改名并恢复，按原 ID 复核 | [ZhaoWen](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L621-L634)。不能改用 `knowledge_id`，目录使用该目录自己的 ID |
| `POST /openapi/wiki/v1/move_knowledge` · `ima_move_knowledge` | `src_knowledge_base_id, dst_knowledge_base_id, src_knowledge_base_name, dst_knowledge_base_name, dst_folder_id, dst_folder_name, infos:[{media_id}]` | 同库移动实际生效，再通过 MCP 移回。实现核查 `move_results[media_id].ret_code` 和两端目录 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md#L140-L172)。每次只移一个文件，未试跨库、移目录或批量移动 |
| `POST /openapi/wiki/v1/update_knowledge_base_basic_info` · `ima_update_base_description` | `id, current_name, description, update_fields:[3]` | 更新简介并回读，再恢复原简介 | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md#L52-L80)。限定简介覆盖，未试库名、封面或推荐问题 |

**移动参数的差别会改变结果。** [ZhaoWen](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L636-L657) 的 `media_ids[]` 和 [wat2012](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/references/official-endpoint-coverage.md#L43-L49) 的单项 `media_id` 曾出现成功码但位置未变的记录（⑤，社区）。本次仅确认 `infos:[{media_id}]` 这一种请求。顶层成功码不足以确认移动，必须确认原位置不再列出该 ID，目标位置列出同一 ID、标题及类型。

### 2 个已有路径的扩展参数

| ① 路径 · ③ 参数 | 本轮实测和实现 | 社区来源与风险 |
| --- | --- | --- |
| `POST /openapi/wiki/v1/search_knowledge_base` 增加 `knowledge_base_id` | `ima_search_knowledge_bases` 留空 `query`，已按库 ID 查到当前角色。响应可含 `role_type, base_type, member_count` | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L442-L465)。返回另一库时拒绝使用。单次查角色无法代替可添加列表和详情核对 |
| `POST /openapi/wiki/v1/get_knowledge_list` 增加 `tags[]` | `ima_list_knowledge` 已按标签筛选成功，保留条目上的 `tags` | [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L370-L396)。不能假定仍限定父目录或多个标签的匹配方式。写前另做不带筛选的目录核对 |

这两个参数由 [knowledge.ts](../../src/knowledge.ts) 控制，未重复计入独立扩展路径或官方字段分母。

### 其他线索

以下操作本轮**均未调用，未封装**。表内失败、权限和成功描述只来自所引社区资料，不能断定当前普通账号一定有权或无权。

| 方法与路径 | 分类、证据和风险 |
| --- | --- |
| `POST /openapi/note/v1/rename_notebook` | ⑤ [wat2012](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/references/official-endpoint-coverage.md#L43-L49) 报成功后列表未变，新名称又被占用。结果不明 |
| `POST /openapi/note/v1/rename_note` | ⑥ [wat2012](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/CHANGELOG.md#L3-L12) 报 `note_id, title` 可修改标题。不能用文件改名结果推断笔记行为 |
| `POST /openapi/note/v1/update_note` | ⑤ [ZhaoWen](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/README.md#L83-L103) 报 `200001`。未确认按块覆盖的语义或配额 |
| `POST /openapi/wiki/v1/set_knowledge_top` | ⑥ [管理表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md) 排除个人库。读取 `is_top` 不足以证明能修改 |
| `POST /openapi/wiki/v1/tag_delete` | ⑥ [标签记录](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L125-L142) 报可用，但会影响全库关联，超出授权 |
| `POST /openapi/wiki/v1/update_knowledge_base_permission` | ⑥ [权限表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/permission.md#L23-L49) 涉及访问和加入条件，禁止借此改变可见范围 |
| `POST /openapi/wiki/v1/join_knowledge` | ⑥ [权限表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/permission.md#L50-L64) 涉及成员关系，不能由广场搜索推定可加入 |
| `POST /openapi/wiki/v1/update_knowledge_access_status` | ⑥ [权限表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/permission.md#L65-L78) 涉及资料访问和导出，不能用于验证库级私密属性 |
| `export_media_for_ima_sandbox`，方法和完整路径未确认 | ④ [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L676-L688) 报普通凭证返回 `220030`。不推测路径，不尝试内部身份 |
| 复制资料、列出全部成员或完整访问范围，方法和路径未确认 | ⑥ [官方清单](ima-openapi-inventory.md)及[社区对照](community-comparison.md)不足以确认普通凭证路径。重新上传无法保留原条目身份和权限 |

## 代码许可与证据强度

- [ima-go 许可](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/LICENSE)为 MIT。[README](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/README.md#L87-L91)将建本标为实测，[客户端](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/client.go#L120-L137)使用普通请求头。[测试](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/ima_test.go#L207-L246)为合成响应，不能当作第二份云端证据。
- [ZhaoWen 子包](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/package.json)及[根许可](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/LICENSE)为 MIT。[调用层](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L85-L101)使用普通凭证，作者说明部分路径来自未公开行为的推断。
- [wat2012](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/README.md#L91-L100)自述 MIT-0，[凭证说明](https://github.com/wat2012/tencent-ima-skill/blob/b87c77d47f6c3359e01e7a3e36d4930c94999e21/SKILL.md#L32-L40)为普通 OpenAPI。报告基于旧版技能，不能证明新版本行为。未复现其探测过程。
- [Learnima](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/README.md)核查快照未见覆盖上述模块的根许可证。[其他子目录许可](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-skill-creator/LICENSE.txt)不能外推。其沙箱转述和使用普通凭证的回读报告分开计。腾讯 ZIP 未见独立 LICENSE 文件。本次没有复制或执行第三方实现。

## 回归与复核

- [建本、建库和建目录](../../test/manage.test.mjs)与[自动准备](../../test/setup.test.mjs)覆盖同名、回执中断、账号和父路径变化。持久化恢复仅适用于准备脚本跟踪的资源。流程与状态见[管理指南](../management.md)。
- [标签](../../test/tags.test.mjs)、[文件与目录](../../test/organize.test.mjs)、[广场、角色、筛选和简介](../../test/library.test.mjs)使用合成数据验证参数、回读、拒绝与异常分支。这些断言不增加云端实测范围。
- 升级技能包或更换账号后应重新核查路径、字段和私有属性。遇到角色变化、结果矛盾、重名歧义、翻页不完整或结果未知时停止依赖写入，先按稳定 ID 只读复核。不得切换到共享库、已有业务库或其他建库枚举重试。
