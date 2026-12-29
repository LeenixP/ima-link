# 腾讯 ima 社区实现与普通 OpenAPI 的边界

核查日期为 2026-12-29。比较基线为 ima-link v0.1.1（`9f8e8b8`）。下文的“实测”均指所链接项目的作者报告。此次只查阅公开文档、源码和发布包，未运行第三方代码，未连接个人账号或读取用户资料。**社区测试不能替代 ima-link 的真实账号验收。**

## 结论与核查口径

- [腾讯接入页](https://ima.qq.com/agent-interface)的[公开下载说明](https://fe-static.ima.myqcloud.com/ima/assets/agent-interface/assets/index-BcXRDubZ.js)指向 [ima-skills 1.1.11](https://app-dl.ima.qq.com/skills/ima-skills-1.1.11.zip)。本次下载的 ZIP SHA-256 为 `08de03960dd2ab69fd50de68c8403cab492e171e7fdea48ff322aedb8ecaeb20`。[SkillHub 的 @tencent-adm/ima-skills](https://skillhub.cn/skills/tencent-adm/ima-skills)仍显示 [1.1.10](https://app-dl.ima.qq.com/skills/ima-skills-1.1.10.zip)。下文以接入页版本为准，包内路径相对 `ima-skill/`。
- 两版 `notes/references/api.md` 和 `knowledge-base/references/api.md` 的业务路径集合相同。共 **16 个 POST**，按方法和完整路径去重。旧版 ima-link 已对接其中 **13 个**，共 14 个 MCP 工具。未接的 3 个是 `create_media`、`check_repeated_names` 和 `import_urls`。已对接也可能只覆盖部分分支，例如只读纯文本、只将已有笔记挂库、过滤媒体授权字段。统计不含技能更新、临时文件辅助方法和 COS 数据传输。
- **原件下载有公开契约，速记逐字稿仍缺少对照证据。** 电子表格和音频能否取得原件、是否有可直接返回的官方正文、是否有原生会议纪要，需要分别验证。未找到可把手机 AI 速记逐字稿及纪要与普通 OpenAPI 响应逐项对齐的公开样本。
- 学习社区实现时优先借鉴回读、分页兼容和资源隔离。模型不应自行指定任意 OpenAPI 路径、接管上传凭证或拿到签名下载链接。

| 官方业务路径前缀 | 1.1.11 公开方法 | 基线和可补能力 |
|---|---|---|
| `/openapi/note/v1/` | `list_notebook`、`list_note`、`search_note`、`get_doc_content`、`import_doc`、`append_doc` | 基线覆盖 6 个。增加排序、结构化内容、图文分批写入，区分上游正文和本地分段 |
| `/openapi/wiki/v1/` | `search_knowledge_base`、`get_knowledge_base`、`get_addable_knowledge_base_list`、`get_knowledge_list`、`search_knowledge`、`get_media_info`、`add_knowledge`、`create_media`、`check_repeated_names`、`import_urls` | 基线覆盖 7 个。补全上传、URL 导入、下载与会话关联。已有 `add_knowledge` 不等于文件已经上传 |

## 七个指定仓库

链接固定到本次读取的提交。表中“未见许可”仅描述对应快照和组件，不推定可复制、修改或再分发。

| 项目与证据 | 实际覆盖及工程价值 | 与 1.1.11 的差异、风险和代码许可 |
|---|---|---|
| [Learnima/ima-skills](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/README.md) · [实测修订](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L99-L114) · [导入回读](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-kb-ops/lib/url-import.cjs#L121-L143) | 基于 1.1.10 的笔记、图片与知识库操作。补充目录、标签、角色和 ID 变化。导入按 URL 匹配结果，随后按 `media_id` 检查目录与检索结果 | 对缺少 `ret_code` 但已有 ID 的结果也会暂记受理。建议单列回执不全。额外接口来源见下文。未见覆盖 ima 模块的根许可，另一技能下的 LICENSE 不能外推 |
| [hust-open-atom-club/dsh-plugin-ima-skills](https://github.com/hust-open-atom-club/dsh-plugin-ima-skills/blob/f0c70f425557e247bcafd6414ca87a8631827f07/README.md) · [调用层](https://github.com/hust-open-atom-club/dsh-plugin-ima-skills/blob/f0c70f425557e247bcafd6414ca87a8631827f07/core.js#L330-L389) · [来源及改造](https://github.com/hust-open-atom-club/dsh-plugin-ima-skills/blob/f0c70f425557e247bcafd6414ca87a8631827f07/assets/ima-skill/SOURCE.md#L3-L28) | 固定 1.1.10，DSH 统一调度笔记与知识库，包含图片、预检和 COS 脚本。用标准输入传大图请求体，避免操作系统命令行长度限制 | 路径前缀校验不等于逐工具授权。脚本与宿主凭证来源有差别。插件 [MIT](https://github.com/hust-open-atom-club/dsh-plugin-ima-skills/blob/f0c70f425557e247bcafd6414ca87a8631827f07/LICENSE)，腾讯技能资产单列，不能沿用插件许可 |
| [frontbots/ima-kb-mcp](https://github.com/frontbots/ima-kb-mcp/blob/f96e58f11a4dbed25716b5e8e1c8309279fa89b9/src/ima_kb_mcp/__init__.py#L179-L340) · [笔记与通用调用](https://github.com/frontbots/ima-kb-mcp/blob/f96e58f11a4dbed25716b5e8e1c8309279fa89b9/src/ima_kb_mcp/__init__.py#L346-L397) | 源码含知识库 10 路、笔记搜索和按格式读正文。预检重名、创建媒体、挂库与网页导入分别暴露。可作为 Python 调用形状的对照 | 创建媒体会把临时凭证交给调用方，未封装完整 COS 事务。`raw_call` 可指定路径。仓库 [1.1.0](https://github.com/frontbots/ima-kb-mcp/blob/f96e58f11a4dbed25716b5e8e1c8309279fa89b9/pyproject.toml) 与 [PyPI 1.0.0](https://pypi.org/project/ima-kb-mcp/1.0.0/) 有差异，未见明确许可 |
| [ikevss/dsh-ima](https://github.com/ikevss/dsh-ima/blob/6053fe7af9449f35b40682faf80ee5d45b022f27/lib/ima-client.js#L324-L359) · [正文分支](https://github.com/ikevss/dsh-ima/blob/6053fe7af9449f35b40682faf80ee5d45b022f27/lib/ima-client.js#L677-L774) · [SkillHub 条目](https://skillhub.cn/plugins/ikevss/dsh-ima) | 跨库查询、预览、文件上传、URL 导入。上传表含 23 个后缀，额外的是 `htm`。笔记会从内部链接提取文档标识，再请求正文 | 读取路径只取 URL，未携带 `url_info.headers`，文本路径先缓冲再截断。预览标签和上传枚举不一致，不能用其界面推断录音类型。[MIT](https://github.com/ikevss/dsh-ima/blob/6053fe7af9449f35b40682faf80ee5d45b022f27/LICENSE) |
| [zhuobichen/zhaowen-mcp](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L385-L565) · [笔记格式](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L728-L736) | 包含六个笔记和十个知识库业务方法。串联创建媒体、COS PUT 与挂库。笔记按关联 ID 读文本，其他 URL 带响应指定的头请求 | 查重工具独立，上传路径不强制查重。媒体详情暴露头及链接，非笔记统一按文本解码会损坏二进制语义。[格式表](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/index.ts#L179-L211)的 EPUB MIME 与官方不同。子包 [MIT](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/package.json) |
| [kms9/learn-pace](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L23-L91) · [移动端读取实现](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/repo/learn-pace-mobile/packages/app-host/src/extensions/knowledge/ima-provider.ts#L125-L167) | 最有用的独立账号对照。记录了多角色权限、英文与中文正文词、签名头、原始字节、移动端取消和拒绝跳转。实现按类型和 MIME 选择文本路径 | 笔记只请求格式 0，提供给应用的内容限制为 12,000 字符。只读验证与未来上传计划分开。未见覆盖该应用的根许可 |
| [guohuiyuan/ima-skill](https://github.com/guohuiyuan/ima-skill/blob/8828fca35a95e3e74da4944539c50a32c436dc95/notes/references/api.md#L26-L31) · [知识库契约](https://github.com/guohuiyuan/ima-skill/blob/8828fca35a95e3e74da4944539c50a32c436dc95/knowledge-base/references/api.md#L155-L189) · [预检](https://github.com/guohuiyuan/ima-skill/blob/8828fca35a95e3e74da4944539c50a32c436dc95/knowledge-base/scripts/preflight-check.cjs#L65-L85) | 早期快照含 6 个笔记、9 个知识库方法，以及 [COS 上传](https://github.com/guohuiyuan/ima-skill/blob/8828fca35a95e3e74da4944539c50a32c436dc95/knowledge-base/scripts/cos-upload.cjs)。已写明正文格式 0、2 | 笔记仍列 `search_note_book`、`list_note_folder_by_cursor`、`list_note_by_folder_id`。知识库文档缺 `get_media_info`，预检表只有 20 个后缀，缺 HTML、EPUB。未见明确许可 |

## 手机 AI 速记与原件下载

### 证据能回答什么

| 线索 | 可以确认 | 尚不能确认 |
|---|---|---|
| [dsh-ima 的会议文字排版](https://github.com/ikevss/dsh-ima/blob/6053fe7af9449f35b40682faf80ee5d45b022f27/build/client.src.js#L848-L859)及[笔记读取](https://github.com/ikevss/dsh-ima/blob/6053fe7af9449f35b40682faf80ee5d45b022f27/lib/ima-client.js#L761-L774) | 作者记录某份展平文本含大量发言人编号和时间文本，前端按正则插入换行。请求使用 `noteId`，未显式比较两种格式 | 手机原生速记与该样本是否同源、说话人身份、时间单位及段落边界均未证实。正则匹配次数不能证明逐字稿完整 |
| [Meeting-Tracker 工作流](https://github.com/Bbbeenn13/Meeting-Tracker/blob/505560609badd05d08ddef6070ceccb2be9bbc61/backup/SKILL.md#L37-L60)与 [WorkBuddy 工具说明](https://github.com/tjxj/z-skills/blob/9d5c1c88de2fd01be6a71d56ca5668e670042ab7/z-year-trajectory/references/ima.md#L1-L14) | 前者用 `media_state`、`can_fetch_content` 筛选上传的录音，再调用宿主的 `fetch_media_content`。后者也列出 `search_knowledge_chunk_pro` | 宿主连接器与普通 OpenAPI 的授权、返回格式和使用场景不同。[后续由模型整理的纪要](https://github.com/Bbbeenn13/Meeting-Tracker/blob/505560609badd05d08ddef6070ceccb2be9bbc61/README.md#L3-L12)无法证明腾讯原生纪要可读 |
| [Obsidian 插件修订记录](https://github.com/b2544603518-netizen/obsidian-ima-plugin/blob/c46458dd6d56fc26ab98f8859cd5e0b9b23b128c/README.md#L177-L191) | 作者纠正了把 `fetch_media_content` 作为 REST 路径的做法，改经 `get_media_info` 分流 | 公开技能包中未见同名业务方法。不能从宿主工具名称推导 HTTP 路径，也不能推断所有账号都无权访问所有录音 |
| [1.1.11](https://app-dl.ima.qq.com/skills/ima-skills-1.1.11.zip) 的 `notes/references/api.md` 第 143–149 行与 `knowledge-base/references/api.md` 第 400–481 行 | 笔记正文 `target_content_format=0` 为纯文本，`2` 为 JSON，`1` 暂不支持读取。`content` 按字符串返回。知识库 `11` 为笔记，`15` 为录音 | 未规定逐字稿、纪要、速览、原音、续录、备注、图片与说话人分段的通用字段。`summary` 只能当简介。普通账号手机样本对照状态为**缺少必要测试样本** |

建议先用 `list_note` 的时间字段和 `search_note` 的标题、正文命中定位候选。以同一 `note_id` 对照两种格式，保留内容顺序、未知块、分页范围与截断标记。已挂库样本另走 `get_knowledge_list` → `get_media_info`，对比挂库前后的关联笔记和直接上传的音频。只有实际发现对应字段或原文，才能标示其来源。验证时在手机端分别记录全文首尾、仅转写中出现的语句、纪要独有内容和续录接缝。任一侧缺失都应保留“未确认”。

### 下载契约与访问差异

1. `get_media_info` 使用 `media_id`。`media_type=11` 且有 `notebook_ext_info.notebook_id` 时，优先以此作为 `note_id` 调用 `get_doc_content`。据 [Learn Pace 的四样本对照](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L55-L70)，目录行没有文档 ID 或 URL，笔记详情却可能**同时有 ID 和 URL**。不跟随客户端内部协议，不把媒体 ID 当笔记 ID。
2. 文件详情若给出 `url_info.url` 和 `url_info.headers`，用独立 HTTPS GET 客户端取原件。[腾讯 WeKnora 的下载实现](https://github.com/Tencent/WeKnora/blob/b93d9e90055a7c7ba68c79d7acd98e3a6c6807de/internal/datasource/connector/ima/client.go#L343-L409)也转发媒体头，且[区别处理无头网页和带头资源](https://github.com/Tencent/WeKnora/blob/b93d9e90055a7c7ba68c79d7acd98e3a6c6807de/internal/datasource/connector/ima/connector.go#L521-L567)。官方示例使用 `Authorization`，Learn Pace 实测主机为 `skb.ima.myqcloud.com`，使用 `X-IMA-Create-URL-Time`、`X-IMA-Platform`、`X-IMA-Resource-Category`、`X-IMA-Sign`、`X-IMA-Trace-ID`、`X-IMA-UID-SHA256`。这是观察值，不能硬编码为每次必有的六个头。
3. 媒体授权只用于经校验的对应资源主机。禁止携带 OpenAPI 密钥、客户端登录信息和 COS 上传凭证。不信任任意云存储子域，拒绝内网、跨域转发授权、控制连接的头和危险重定向。签名 URL 保持原样，文件名由受控本地路径决定。仅返回脱敏元数据和完整性结果。[Android 对照](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L78-L91)还表明，仅检查最终响应的 `redirected` 标志不足以防止转发。
4. `code=0` 也可能没有可访问的 URL。媒体授权缺失、下载 HTTP 错误、格式不适合文本解码、缺少官方解析正文应分别报告。授权失效时可以重新获取详情，不应重复上传。

| [Learn Pace 作者的实测样本](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L35-L74) | 观察 | 对 ima-link 的意义 |
|---|---|---|
| 共享库创建者、普通成员 | 测试文件可取得签名资源，PDF GET 200 | 仅证明该样本能获取文件，不证明已解析 PDF 或所有共享库均可下载 |
| 订阅库普通成员、个人库 AI 会话 | 列表可见，部分详情返回 `220030` | 需区分库权限和特定媒体限制。`12` 会话关联与会话原文读取分开验收 |
| 微信公众号 | 详情给出原网页，GET 遇到 302 | URL、可读网页和 ima 已解析正文分别确认 |
| Markdown、CSV、XLSX | 前两种与本地原始字节一致。XLSX 返回 ZIP 容器，不能按 UTF-8 解码 | CSV 与 XLSX 同为 `5`，仍需结合文件名、MIME 和签名选择文本或二进制路径 |
| 本人笔记 | 格式 0 取得正文，标题词可定位，测试正文独有词两轮均未命中 | 无法由此保证知识库全文检索覆盖率。笔记正文搜索、知识库命中与实际读取分开展示 |

## 媒体、图片与写入差异

[官方 1.1.11](https://app-dl.ima.qq.com/skills/ima-skills-1.1.11.zip) 的 `knowledge-base/scripts/preflight-check.cjs` 第 91–146 行列出 11 类、22 个扩展名。下表按脚本的 1 MiB = 1,048,576 字节换算。此处统计的是预检映射，未逐个验证服务端接收、下载或解析能力。

| media_type | 扩展名 | 文件大小上限 |
|---|---|---|
| 1 / 3 / 4 | pdf、doc、docx、ppt、pptx | 200 MiB |
| 5 / 7 / 13 / 14 / 20 | xls、xlsx、csv、md、markdown、txt、xmind、html | 10 MiB |
| 9 | png、jpg、jpeg、webp | 30 MiB |
| 15 | mp3、m4a、wav、aac | 200 MiB，文档另限 2 小时 |
| 21 | epub | 50 MiB，`application/epub+zip` |

- **枚举与写入权限。** `2` 网页与 `6` 公众号走 `import_urls`。`11` 笔记和 `12` AI 会话分别由 `note_info.content_id`、`session_info.content_id` 关联。`16` 视频解析明确不支持用技能添加。[Learnima 的类型表](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L278-L292)还列出对话 17、视频 18、播客 19 和目录 99，前三项来源于沙箱文档，99 有目录实测。保留未知枚举值，不能由此开放相应上传操作。
- **上传。** 先校验文件、目标库和子目录，再对每个文件查重。`create_media` 要求 `file_name`、`file_size`、`content_type`、`knowledge_base_id` 和无点后缀 `file_ext`。仅在 COS 上传核验通过后发 `add_knowledge`，最终标题与文件名一致。重名默认停止或按明确选择保留副本。区分已上传未关联、回执未知、已关联待索引，不盲重发。1.1.11 相比 1.1.10 移除了知识库预检脚本的图片签名检查，桥接层应继续校验实际签名。脚本提示中的 `add_url_knowledge` 没有配套业务契约。
- **图文。** `notes/SKILL.md` 第 71–88 行要求 PNG、JPEG、WebP 每张原图严格小于 3 MiB。先完整预检，再按连续文本、单图 Data URL 的原顺序写入，保留失败前已确认的批次。避免把 Base64 塞进命令行。`210009` 或内部码 `100009` 表示单篇超限，新版要求停止在同一篇追加。另建笔记会改变用户目标，不能悄悄切换。
- **网页。** `import_urls` 每批 1–10 条，按 `results` 中每个 URL 的 `ret_code` 和 `media_id` 处理。文件型 URL 经安全下载后按文件上传。`knowledge-base/SKILL.md` 第 160、226–227 行明确根目录省略 `folder_id`，同包 `references/api.md` 第 387、492 行仍要求传库 ID。[xuewolai](https://github.com/xuewolai/ima-mcp-server/blob/2eb49e017a5158fc4b6521005e9917d61250b503/server.mjs#L366-L372)也在未指定时省略。建议以新版示例为首选，保留冲突供隔离账号验证，禁止因回执不明自动切换参数重发。

## 社区扩展、授权及稳定性

[腾讯 ima.copilot 软件许可及服务协议](https://rule.tencent.com/rule/202410140002)（本次读取版本 2026-07-24 生效）第 8.2.2–8.2.6、8.2.10 条对逆向、复制、非授权工具接入及其他未经授权行为设有限制。工程上只采纳腾讯接入页明确提供的普通凭证业务流程，并尊重账号对具体资源的权限。未找到把沙箱、宿主连接器或未文档化接口一并授权给普通凭证的公开说明。代码许可与服务授权各自独立，本次未复制第三方实现，也未尝试这些扩展接口。

按产品矩阵口径，下表均为 **D 类社区线索**。Learnima 的 15 项按 5 + 6 + 3 + 1 统计，均称来自 `ima-knowledge` 沙箱技能。方法名相对于 `POST /openapi/wiki/v1/`，其他来源单列。即使开发者报告调用成功，普通账号授权范围与长期兼容性仍未确认。

| 来源 | 扩展名称 | 证据及处理 |
|---|---|---|
| [标签 5 项](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L1-L28) | `tag_add`、`tag_remove`、`tag_list`、`tag_rename`、`tag_delete` | 作者称 2026-12-04 做过一轮真实操作。部分长度与必填参数有错误码记录。同名合并和成员权限限制缺少完整复现。尚未实现，避免把改名、删除当作可逆操作 |
| [知识库及资料管理 6 项](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/manage.md) | `create_knowledge_base`、`update_knowledge_base_basic_info`、`create_folder`、`rename_knowledge`、`set_knowledge_top`、`move_knowledge` | Learnima 明示未实测。另一个实现报告了移动回执与实际位置不一致，不能仅凭成功码认定生效。尚未实现 |
| [权限管理 3 项](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/permission.md) | `update_knowledge_base_permission`、`join_knowledge`、`update_knowledge_access_status` | 仅有参数说明，作者未实测。可能改变共享范围，尚未实现 |
| [广场 1 项](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L636-L666) | `search_knowledge_base_in_square` | 作者称实测返回 `items` 和 `next_cursor`。现有 `search_knowledge_base` 的范围不能自动扩展至公开广场。尚未实现 |
| [ZhaoWen 的另外 5 项报告](https://github.com/zhuobichen/zhaowen-mcp/blob/6f77fdc4d990659ba0de8970e2197b536ec34c16/ima-mcp/README.md#L83-L103) | 建库、建目录、重命名、移动与上表重叠。另有笔记域 `update_note` | 作者说明来源为未公开路径的推断。移动返回 `code=0` 但位置未变，笔记修改出现 `200001`。不能推断配额或其他账号权限。尚未实现 |
| [沙箱导出](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L678-L688)与[图片临时链接](https://github.com/hust-open-atom-club/dsh-plugin-ima-skills/blob/f0c70f425557e247bcafd6414ca87a8631827f07/assets/ima-skill/notes/scripts/note-images.cjs#L252-L265) | `export_media_for_ima_sandbox`，以及 `openapi/mcp_cloud_agent/` 下的 `upload_temp_file`、`get_access_url` | 前者据报普通凭证返回 `220030`，后两者虽在官方 `note-images.cjs` 的 `--url` 分支出现，HUST 记录缺少应用会话。当前权限不足仅指社区所测条件。下载与图文写入分别走公开流程 |
| [WorkBuddy 连接器](https://github.com/tjxj/z-skills/blob/9d5c1c88de2fd01be6a71d56ca5668e670042ab7/z-year-trajectory/references/ima.md#L1-L14) | `fetch_media_content`、`search_knowledge_chunk_pro` | 未见对应的普通凭证 HTTP 契约。不能据此添加专用转录、全文或问答工具 |

未在本次核对的 16 个业务方法中发现创建笔记本、移动或恢复笔记、复制或删除资料、枚举全部成员、调用原生问答或导出 AI 速记的独立方法。此结论限于当前公开资料，不对其他产品入口或未来版本下定论。

## 字段、错误码与回归建议

依据 [Learnima 字段对照](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L99-L114)、[目录参数](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/api.md#L374-L394)、[标签实测](https://github.com/Learnima/ima-skills/blob/cd331db650267bc8d8acdec57cb380be344c75f7/skills/nbder-ima-skill/knowledge-base/references/tag.md#L76-L92)和 [Learn Pace 的权限报告](https://github.com/kms9/learn-pace/blob/41cfdb8e35832963e8f363b7442e373ed4c09b91/docs/evaluation/ima-openapi-poc-report-v0.5.md#L23-L45)整理。下列合成用例适合离线回归，不能用它们证明上游真实行为。

| 社区观察 | 建议合成用例及预期 |
|---|---|
| 搜库可能给 `kb_id/kb_name`，批量详情或可添加库仍给 `id/name`，附加角色、库类型、成员数或内容数 | 同时覆盖两种命名和数字字符串，冲突时拒绝静默改写。`220004` 曾与过期 ID 关联，重新发现后再校验白名单，不按库名迁移权限 |
| `media_type=99` 可能仅给 `media_id`，根条目的 `parent_folder_id` 可能等于库 ID。计数可能为字符串 0，长标题可能被截断 | 使用合成父子目录和同前缀长标题，按 ID 与所属目录回读，不凭标题或路径计数判成功。根条目的返回字段与根请求参数分开处理 |
| 目录可返回 `tags`。社区另报请求 `tags` 时会跨目录，`knowledge_base_name`、`folder_name` 可触发名称核对 | 只在获授权的目录结果中按标签筛选。勿将未公开参数当作目录隔离手段。缺少标签字段时明确未知 |
| `search_knowledge` 可能只有 `info_list`，无 `is_end/next_cursor`，且 `highlight_content` 为空 | 测试空高亮、重复游标、无分页字段。区分本页条数、未知总量、未证实全文命中。不能用搜索未命中独自判定 URL 入库失败 |
| `51`、`220001` 可见于校验失败，`220030` 可见于订阅库拒读、单项拒读或接口受限 | 区分参数和权限错误，不轮换凭证或盲重试。对照官方 `110001` 参数非法、`110021` 频控、`110030` 无权限、`210005` 非笔记作者，保留脱敏业务码 |
| `ret_code=0`、目录出现、可检索与可下载可能不同步 | 同一批构造一条已受理、一条被拒和一条缺回执。仅对可识别对象做只读核验，按条报告已确认步骤与未知项 |

## 更多平台及实现

除指定仓库外，还核对了下列公开版本。npm 与 PyPI 采用注册表版本元数据并静态读取发布包里的 JS 或 Python 文件。路径出现只说明代码中有相应调用或字符串，不能证明后端仍可用。未见清楚许可的组件仅作行为对照。

| 平台与版本 | 比较结果 |
|---|---|
| GitHub · [Tencent/WeKnora](https://github.com/Tencent/WeKnora/blob/b93d9e90055a7c7ba68c79d7acd98e3a6c6807de/website-docs/03-features/10-datasource.md#L168-L171) | 可按库递归同步，实际下载代码见上文。[MIT 及第三方例外](https://github.com/Tencent/WeKnora/blob/b93d9e90055a7c7ba68c79d7acd98e3a6c6807de/LICENSE)。这是腾讯另一个项目的实现证据，不扩大 ima 公开业务契约 |
| GitHub · [steamwo/ima-mcp-server](https://github.com/steamwo/ima-mcp-server/blob/a414bfa5cad2fa16543a78cf58eedbd7a65ed7d4/README.md#L98-L121) · [安全策略](https://github.com/steamwo/ima-mcp-server/blob/a414bfa5cad2fa16543a78cf58eedbd7a65ed7d4/README.md#L145-L165) | Go 单文件服务，声明提供有序混排、预检、按网页与文件分流、逐跳网络检查。将 COS 流程封装在服务器端有助于控制权限。[Apache-2.0](https://github.com/steamwo/ima-mcp-server/blob/a414bfa5cad2fa16543a78cf58eedbd7a65ed7d4/LICENSE) |
| GitHub · [imohuan/ima-mcp](https://github.com/imohuan/ima-mcp/blob/d4cf19d3f5c5e1d344023904621ac804db5022aa/README.md#L46-L76)、[yann0917/ima-go](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/README.md#L40-L66) | 前者支持 Base64 或 URL 入库，适合比较远程来源处理，未确认其许可。后者是 [MIT](https://github.com/yann0917/ima-go/blob/9d7be39c5a1e4d01cde2aff231d689624d5c3c17/LICENSE) 的 Go 客户端，区分 Markdown 文件上传和创建笔记 |
| npm · [ima-mcp 1.0.0](https://www.npmjs.com/package/ima-mcp/v/1.0.0)、[xhai-ima-kb-mcp 0.1.1](https://www.npmjs.com/package/xhai-ima-kb-mcp/v/0.1.1) | 两包均能找到本表 16 个业务方法名。前者许可元数据缺失。后者 MIT，[项目声明](https://github.com/chengshx/xhai-ima-kb-mcp#readme)默认只读但可开启任意相对路径调用。代码示例出现的 `get_user_space` 不足以认定为公开接口 |
| npm · [zcode-ima-mcp 1.0.0](https://www.npmjs.com/package/zcode-ima-mcp/v/1.0.0)、[ima-openapi-cli 0.1.3](https://www.npmjs.com/package/ima-openapi-cli/v/0.1.3) | 两者标注 MIT，仍可见旧版笔记搜索、笔记本及笔记列表路径。不能按工具数量估算现行接口覆盖 |
| npm · [ik-dsh-ima 1.15.0](https://www.npmjs.com/package/ik-dsh-ima/v/1.15.0)、[dsh-tc-ima 0.5.0](https://www.npmjs.com/package/dsh-tc-ima/v/0.5.0) | 均标注 MIT。[后者说明](https://github.com/HughPython/dsh-tc-ima/blob/1d2f19c7f3a9f771ee87a1adec1c8355755e2b36/README.md#L3-L37)继承前者的笔记排版逻辑，不能算两份独立速记实测。网页阅读视图是插件自行获取的结果 |
| npm · [dsh-ima-copilot 0.2.4](https://www.npmjs.com/package/dsh-ima-copilot/v/0.2.4)、[dsh-plugin-ima-sync 0.8.4](https://www.npmjs.com/package/dsh-plugin-ima-sync/v/0.8.4) | 均标注 MIT。前者的问答依赖会话凭据，排除。后者组合笔记创建、追加和挂库实现同步，未提供新的原生问答或转录接口 |
| PyPI · [ima-mcp 1.0.1](https://pypi.org/project/ima-mcp/1.0.1/)、[ima-python-sdk 0.1.0](https://pypi.org/project/ima-python-sdk/0.1.0/) | 均标注 MIT，仍见旧搜索路径。前者可用 stdio 或 HTTP，后者提供[上传与 CLI 示例](https://github.com/elxy/ima-python-sdk#readme)。与 npm 同名包分开核查 |
| PyPI · [ima-kb-mcp 1.0.0 的版本记录](https://pypi.org/pypi/ima-kb-mcp/1.0.0/json) | wheel 中能确认搜库、库详情、目录、库内搜索、媒体详情、笔记搜索和正文读取。不能把 GitHub 新增的媒体创建和导入工具算作这个发行版的能力 |

后续更新先比对腾讯接入页版本、压缩包摘要、两个 API 参考文件及实际脚本，再复核社区观察。对新出现的接口，需分别补齐公开来源、普通凭证适用范围和隔离账号回读记录。对于手机速记，最关键的补证仍是同一测试笔记在手机、纯文本、JSON、媒体详情和 MCP 输出中的对应关系。
