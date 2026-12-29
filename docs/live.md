# 真实账号分层验收

这组命令会启动本地 MCP CLI 并访问腾讯 ima。只在本人明确授权的私人测试范围内运行。本文描述判定规则，**没有记录真实账号通过结论**。合成测试仅验证脚本能拒绝错误结果。

| 命令 | 需要的测试范围 | 实际动作 |
| --- | --- | --- |
| `npm run test:live` 或 `npm run test:live:read` | 已安全配置凭证 | 只读连接、工具权限、同名笔记本和库的数量。提供 ID 后再核对范围 |
| `npm run test:live:recording` | 测试笔记本、手机样本清单。关联和音频对照另需测试库 | 只读定位，分别比对纯文本、结构化内容和指定的媒体 |
| `npm run test:live:write` | 指定测试笔记本、库、目录和三张合成图片 | 新建长笔记、追加两次、新建图文笔记、关联图文笔记 |
| `npm run test:live:media` | 指定测试库、目录和合成样本 | 按格式单独上传、回读、下载校验、查重和检索 |
| `npm run test:live:urls` | 指定测试库、目录及 2–11 条公开 HTTPS 地址 | 首条单独导入，其余一次提交，逐个核对回执 |

## 自动建立和复用独立范围

先配置普通 OpenAPI 凭证。以下命令只在单独 PowerShell 会话中执行，默认测试及公共 CI 不运行。不要把真实值写进仓库。实际需要写入时临时设置开关，用完关闭。

```powershell
$env:IMA_LIVE_AUTO = 'true'
$env:IMA_LIVE_WRITE = 'true'
npm run test:live:setup
npm run test:live:read
npm run test:live:cloud
npm run test:live:write
```

- [管理指南](management.md)说明权限、资源名称、状态锁和恢复顺序。setup 写前保存意图，写后核对 ID，无法确认同名资源属于本轮时不接管。新建范围不会改变长期环境配置。明确拒绝且问题已修正时，`IMA_LIVE_RETRY_REJECTED=true` 仅对已记录的确定拒绝生效。
- `test:live:cloud` 使用独立样本目录，自动按类型定位 documents、images 和 audio。命令支持 `IMA_LIVE_EXTENSIONS=pdf,png`。仅复验云端存量时设置 `IMA_LIVE_READ_ONLY=true`，仍需云端验收配置中的 `IMA_LIVE_WRITE=true` 授予进程写本地暂存文件的权限。使用后清除该变量。每次按稳定 ID 核验并区分原上传证据和本次检查。详见[逐项记录](cloud-formats.md)。
- 自动模式在 notes 进行笔记关联，在 websites 验证公开网址。`test:live:urls` 的地址由专用测试进程设置。笔记与网址的写入意图保存在 `.tmp/live-intents`，未确认的步骤不会自动重放。已受理图文只核实了结构时单列端侧渲染未验证。
- 需要重新测试手机记录时，`npm run test:live:phone` 是独立命令，默认只读。它先排除测试笔记本，查找当天唯一、带完整测试标识的候选。仅在明确启用本轮写授权、目标身份和录音线索全部通过后才会尝试关联。它不能把字面线索认证为逐字稿。未取得证据时退出 2。当前手机真实测试已暂停。下文的参考文本模式仅适合另有独立对照的场景。
- Linux 可在临时子 shell 中使用 `export IMA_LIVE_AUTO=true IMA_LIVE_WRITE=true` 后执行相同 npm 命令。退出子 shell 撤权。

## 先隔离账号和数据

1. 在仓库根目录按开发说明安装依赖并运行 `npm run build`。默认入口是 `dist/cli.js`。验收外部制品时可用 `IMA_LIVE_CLI` 指向**已核对来源**的安装包内 `dist/cli.js`。该进程会得到真实凭证，不能指向不可信代码。
2. 仅在本机安全配置 `IMA_OPENAPI_CLIENTID`、`IMA_OPENAPI_APIKEY`。Windows 用户变量修改后重开终端。不要输出变量值、把密钥写进命令或提交对照清单。普通 `npm test` 不启动真实联调。设置了 `CI`、`GITHUB_ACTIONS` 或 `NODE_TEST_CONTEXT` 的环境会拒绝真实入口。
3. 在 ima 客户端建立专用私人知识库、笔记本和库内一级子目录，默认均名为 `ima-link-test`。用受信任的只读客户端在本机核对 ID、名称和成员权限。只读发现命令只报计数，不输出 ID。权限元数据缺失时脚本无法证明库是私人的。已标记共享的目标会被拒绝。
4. 每次使用新的终端会话。以下均为占位示例，把 ID 替换为本人的**测试**范围，禁止填写工作库。默认不需要更改日常 MCP 配置。

```powershell
npm run test:live:read
$env:IMA_LIVE_NAME = 'ima-link-test'
$env:IMA_LIVE_NOTEBOOK_ID = 'TEST_NOTEBOOK_ID'
$env:IMA_LIVE_BASE_ID = 'TEST_BASE_ID'
$env:IMA_LIVE_FOLDER_NAME = 'ima-link-test'
$env:IMA_LIVE_FOLDER_ID = 'TEST_SUBFOLDER_ID'
npm run test:live:read
```

`IMA_LIVE_NAME` 同时指定笔记本和知识库的准确名称，`IMA_LIVE_FOLDER_NAME` 默认跟随它。只查手机笔记时可省略库及目录。提供笔记本 ID 后，读检查会按测试编号搜索标题和正文。上游搜索可能覆盖本人其他笔记，MCP 按笔记本筛选，脚本只报计数，不读取搜索结果指向的其他正文。列表最多 10 页，游标循环、缺页和超限都会停止。

## 手机对照

只在手机上录制虚构内容。让普通 Markdown、独立音频、手机速记、已挂库速记、可选多段或续录样本的标题都包含 `IMALINK-3576`。普通笔记正文也加编号。选一段确实出现在逐字稿、未出现在纪要中的独特话语。等待手机显示生成完成，分别从**手机原文页**和**手机纪要页**取得完整内容。保留换行和标点。不要拿搜索摘要、模型生成内容或本次 MCP 输出反向填充预期值。

在仓库外使用仅本人可读的 UTF-8 JSON 文件。沿用 `IMA_LIVE_REFERENCE` 和按 ID 组织的对象。显式增加 `kind` 防止误认普通笔记，历史文件只要补齐相应类别及缺失的对照字段即可。下例为虚构数据，请替换为实际测试样本，删除没有准备的条目。

```json
{
  "PHONE_NOTE_ID": {
    "kind": "phone",
    "transcript": "实验开始。\n仅原文出现的橙色盒子。\n实验结束。",
    "minutes": "本次核对了测试板。\n下一步复测。",
    "unique": "仅原文出现的橙色盒子"
  },
  "LINKED_NOTE_ID": {
    "kind": "linked",
    "media_id": "LINKED_MEDIA_ID",
    "transcript": "记录开始。\n独有代号小雨。\n记录结束。",
    "minutes": "记录已完成，待复查。",
    "unique": "独有代号小雨"
  },
  "MULTI_NOTE_ID": {
    "kind": "multi",
    "transcript": "首段独有代号三号。\n续录独有代号八号。",
    "minutes": "会议分两段完成。",
    "unique": "首段独有代号三号",
    "second_recording": "续录独有代号八号"
  },
  "MARKDOWN_NOTE_ID": { "kind": "markdown" },
  "AUDIO_MEDIA_ID": { "kind": "audio" }
}
```

```powershell
$env:IMA_LIVE_REFERENCE = 'D:\ima-private\phone-reference.json'
npm run test:live:recording
$LASTEXITCODE
```

- 至少一项 `phone`、`linked` 或 `multi`，最多 20 项，文件上限 16 MiB。除 `audio` 的键为媒体 ID 外，键都是笔记 ID。每项 ID 只出现一次。没有列出的笔记即使标题相同也不会读取。缺少清单、类别、完整对照、独有短语或必需样本不会通过。
- 按笔记本 ID、笔记 ID、标题编号和创建时间定位。默认按列表创建时间所在 UTC 日检验标题检索。若要独立核对手机日期，在对应条目同时填写手机时区换算出的 Unix 毫秒整数 `from_ms`（含）和 `before_ms`（不含）。窗口外不读正文。一次检索未命中只能说明本次未找到，不能推出索引延迟时长。
- `ima_get_recording_evidence` 的字面命中仅供定位。用 `ima_get_note` 与 `ima_get_note_structure` 读到末页，核对各自的版本、笔记 ID、码点偏移、总长度、SHA-256 和 JSON 有效性。分段校验只覆盖 MCP 返回的脱敏内容。
- 分别比较完整 `transcript`、`minutes` 和原文独有的 `unique`。仅统一换行和去除两端空白，全文需连续出现在同一来源的正文或 JSON 字符串值中。键名、简介、标题、高亮和预览不参与 JSON 比对。相同或互相包含的两个对照不具区分力。首中尾片段 `anchors` 即使全中也不能代替全文。两个全文可分别在不同格式命中，同一全文不能由两种格式拼凑。
- 若原文或纪要确实跨多个 JSON 字符串，可分别填写按手机顺序排列的 `transcript_paths`、`minutes_paths`，例如 `["/blocks/0/text","/blocks/1/text"]`。每条均为脱敏 JSON 的实际 JSON Pointer。脚本只对指定值按换行拼接后做相等比较，不猜测字段结构。参阅[速记读取边界](research/ima-ai-recording.md)。
- `multi` 另需唯一的 `second_recording`。可另填 `speaker`、`timestamp`、`remark`、`ai_summary`、`overview` 做逐项字面核对，给出却未命中会影响结果。没有对照的字段不计入通过。字面命中无法证明说话人与每段时间的对应、图片显示、续录顺序或原始音频完整性，这些仍需手机端人工核对。
- `linked` 需指定目录内类型 11 的媒体 ID，核对媒体详情指向原笔记，再比对 `ima_read_knowledge_note` 的全文摘要值。独立 `audio` 只核对指定类型 15 的目录和媒体元数据。两者均不推断所有手机速记的媒体类型。脚本不会下载私人录音。

## 显式执行写验收

使用[样本生成和校验指南](../scripts/live-fixtures/README.md)准备独立目录，默认 `.tmp/full-api/samples`，文件名为 `IMALINK-3576.<扩展名>`。不得把真实客户资料放入此目录。写入前在客户端确认完整路径。根目录测试需移除 `IMA_LIVE_FOLDER_ID` 并显式设置 `IMA_LIVE_ROOT=true`，不能与子目录同时指定。

**每次只选要执行的一条命令。** 以下示例单独执行两种格式。取消 `IMA_LIVE_EXTENSIONS` 后才是 22 种。写入不会自动回滚，请使用空测试目录并在客户端核对留存内容。

```powershell
$env:IMA_LIVE_SAMPLES = '.tmp\full-api\samples'
$env:IMA_LIVE_EXTENSIONS = 'pdf,txt'
$env:IMA_LIVE_WRITE = 'true'
try {
  npm run test:live:media
  $result = $LASTEXITCODE
} finally {
  Remove-Item Env:IMA_LIVE_WRITE -ErrorAction SilentlyContinue
}
$result
```

- `npm run test:live:write` 需要 PNG、JPG、WebP 三张合成图。先预检，再核对新 ID、所属笔记本、两次追加、纯文本和 JSON 长分页、标题和正文命中、图文批次、表格与代码内容、图注顺序和挂库身份。图片渲染是人工项，即使其他项通过也会给出 `image_rendering=unverified` 并退出 2。用客户端检查图片数量、位置、渲染、表格和代码样式，切勿为消除退出码重复写入。
- `npm run test:live:media` 逐项检查预检、上传、目录和媒体详情、授权下载、源文件与下载文件 SHA-256、检索和同名检查。只读取预期文件名，在系统临时目录创建本次专用下载目录并于结束时清理。发生转换或哈希不一致时本轮不能证明原件一致。重名跳过不会计为上传成功。
- `npm run test:live:urls` 需在同一会话配置 `IMA_LIVE_URLS`，值为真实公开 HTTPS 地址的 JSON 数组。只用可公开导入的网页、微信文章和小文件。禁止携带密钥、登录态、签名或内网地址。最少两条只能测两次单条调用，测试批量时至少三条。下例仅示意参数形式，需换为可测试地址后再用上面相同的临时写授权方式运行。

```powershell
$env:IMA_LIVE_URLS = ConvertTo-Json -Compress -InputObject @(
  'https://example.org/first',
  'https://mp.weixin.qq.com/s/ARTICLE_ID',
  'https://example.org/test.pdf'
)
```

Linux 和 macOS 可在独立终端用 `export` 设置相同测试范围。下面的写开关仅对单次命令生效。

```sh
export IMA_LIVE_NAME=ima-link-test
export IMA_LIVE_BASE_ID=TEST_BASE_ID
export IMA_LIVE_NOTEBOOK_ID=TEST_NOTEBOOK_ID
export IMA_LIVE_FOLDER_ID=TEST_SUBFOLDER_ID
npm run test:live:read
IMA_LIVE_REFERENCE="$HOME/ima-private/phone-reference.json" npm run test:live:recording
IMA_LIVE_WRITE=true IMA_LIVE_EXTENSIONS=pdf,txt npm run test:live:media
```

## 结果和恢复

每个脚本向标准输出写逐行 JSON。自动化读取可用 `npm run --silent test:live:recording`。最后一行为 `summary`，检查进程退出码及其 `exit_code`。缺少汇总也须视为运行中断。计数单位是检查项，包括公共的 MCP、连接和范围检查。各格式、链接、手机样本按对应事件和零起始索引单独核对，不能只看通过数。

| 退出码 | 汇总状态 | 处理 |
| --- | --- | --- |
| 0 | `passed` | 本次所选范围的必检项通过。只读发现、部分扩展名或单个手机样本均不代表全量验收 |
| 1 | `failed` | 有明确失败、对照不符、异常回执、结果未知、权限冲突或清理异常。先核对已完成步骤 |
| 2 | `missing` 或 `unverified` | 缺凭证、样本、必要对照，或有尚未验证的必检项。已有写入可能成功 |

- 优先级依次为失败、缺失、未验证、通过。观察事件 `observations` 单列。`phone_comparison.reference_provided` 表示同时提供两个全文，`reference_matched` 和兼容字段 `matched_reference` 表示本格式实际命中两个全文。`phone_sample` 汇总两个来源。任一来源不可用会单列，不能据此宣布腾讯未开放。
- `summary`、`parsed`、`original` 是逐项媒体结果里的来源字段。分别记录可读格式、`empty`、`unavailable` 或 `download_only`。未提供可选字段不等于业务失败。URL 的通过仅证明导入和身份核验，`has_processing_status` 仅表示存在状态字段，无法证明解析完成。内容可读也不自动证明与源网页逐字相同。
- 错误只输出受控类别。脚本不打印凭证、ID、URL、目录、文件摘要值、原始响应或正文，不写验收日志。对照清单由操作者在本地保管，不会作为工具参数发送。子进程只接收本模式所需的 ima 配置，不沿用日常写入白名单、文件密码和权限开关。
- 未知写入、身份冲突或 `RECONCILE_BEFORE_CONTINUING` 应先在客户端按测试编号和执行时间核对，不能直接重跑。确认测试目录、追加次数、已有图片、已上传条目及索引状态。清理失败不撤销远端写入。只重查时使用只读命令。
- 开发回归使用 `node --test test/live-checks.test.mjs`。测试显式注入合成配置与响应，验证脚本拒绝假阳性，不使用真实凭证，也不作为任何真实业务通过证据。
