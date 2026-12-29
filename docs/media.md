# 文件、图文和原件

[文档首页](README.md) · [工具清单](tools.md) · [真实验收](acceptance.md)

## 按需授权

在服务启动环境设置变量，转发给客户端后重启。服务不自动加载 dotenv 文件。[配置示意](../examples/media.env.example)默认只读。先用 `node dist/cli.js doctor` 核对工具，再用 `doctor --online` 检查账号。只要启用写入，个人笔记的新建与追加即可能生效。仅做下载时建议额外限定 `IMA_TOOLS`。

| 变量 | 含义 |
| --- | --- |
| `IMA_READ_ONLY=false` | 精确小写，开启写工具。默认关闭 |
| `IMA_ALLOWED_BASE_IDS` | 英文逗号分隔，限制文件、会话、网页和笔记的写库目标 |
| `IMA_UPLOAD_ROOT` | 允许读取的独立绝对目录，需开写，禁止根目录、家目录、符号链接、隐藏和敏感文件 |
| `IMA_DOWNLOAD_ROOT` | 允许保存的独立绝对目录，需开写，同时启用授权原件读取 |
| `IMA_ALLOW_MEDIA_READ=true` | 无需开启写入即可读取远端媒体文本和图片，不落地到用户输出目录 |
| `IMA_ALLOW_REMOTE=true` | 启用图文中的公网 HTTPS 图片、网页和远程文件导入 |
| `IMA_FILE_PASSWORD` | 可选，在隔离进程向上游提供文件密码，仅在适用的文件关联中使用。勿写入对话或项目配置 |
| `IMA_TOOLS` | 英文逗号分隔的工具名白名单，设置后只注册交集。未设置时按权限注册 |

**Windows PowerShell**。请将 ID 换成你确认的独立目标。已有 Windows 用户变量可在新进程中生效。

```powershell
$env:IMA_READ_ONLY = 'false'
$env:IMA_ALLOWED_BASE_IDS = 'kb-test'
$env:IMA_UPLOAD_ROOT = Join-Path $HOME 'ima-link 输入'
$env:IMA_DOWNLOAD_ROOT = Join-Path $HOME 'ima-link 输出'
New-Item -ItemType Directory -Force -Path $env:IMA_UPLOAD_ROOT,$env:IMA_DOWNLOAD_ROOT | Out-Null
$env:IMA_ALLOW_REMOTE = 'true'
node dist/cli.js doctor
```

**Linux 或 macOS**。只为当前进程树设置变量，示例不会把密钥写入历史记录。

```sh
export IMA_READ_ONLY=false IMA_ALLOWED_BASE_IDS=kb-test
export IMA_UPLOAD_ROOT="$HOME/ima-link-in" IMA_DOWNLOAD_ROOT="$HOME/ima-link-out"
mkdir -p -m 700 "$IMA_UPLOAD_ROOT" "$IMA_DOWNLOAD_ROOT"
export IMA_ALLOW_REMOTE=true
node dist/cli.js doctor
```

Codex 需把对应变量名加到 `env_vars`。Claude Code 项目配置需替换原有的只读常量，并通过变量引用传入目录与开关。详见[客户端配置](clients.md)。用完后恢复只读，清除这些授权并重启。

## 上传和重名

先用 `ima_list_addable_bases` 和 `ima_list_knowledge` 定位稳定 ID。子目录 ID 和笔记本 ID 不互换。下列参数均为示例。

```json
{"name":"ima_validate_file","arguments":{"path":"项目说明.pdf"}}
```

```json
{"name":"ima_upload_files","arguments":{"knowledge_base_id":"kb-test","folder_id":"folder-test","files":["项目说明.pdf","设备清单.xlsx","访谈.wav"],"on_duplicate":"skip"}}
```

`ima_import_directory` 可传 `directory:"."` 导入输入目录直属文件，单批最多 100 个。默认跳过重名，明确选择 `keep_both` 时添加时间戳并重新查重。查重以名称为依据。上传前查询上游可添加权限、详情和目录，再获取临时凭证并流式 PUT，成功后调用关联并核对媒体和目录。只有 `verified` 表示提交与核验一致。目录索引可能延迟，断网或回执不明时只按 ID 核对，禁止重放写入。

知识库图片上限 30 MiB。Excel/CSV、TXT、XMind、Markdown、HTML 上限 10 MiB，EPUB 50 MiB，其余 200 MiB。音频再限制为两小时，无法可靠确认时长的容器可能被拒绝。22 种扩展名的逐项状态见[验收报告](acceptance.md)。文件预检不替代病毒扫描。

## 图文混排

图文笔记走笔记接口，独立图片资料走知识库上传。可用 Markdown 行内图片或结构化数组二选一。来源可为输入目录内的路径、合法 PNG/JPEG/WebP Data URL 或授权的公网 HTTPS 地址。原图必须小于 3 MiB。单篇最多 16 张，原图合计最多 12 MiB，连续文字上限 256000 个 UTF-16 码元。表格、引用、列表和代码块按 Markdown 提交，渲染以 ima 客户端为准。

```json
{
  "name":"ima_create_rich_note",
  "arguments":{
    "folder_id":"book-test",
    "blocks":[
      {"type":"text","text":"# RK3568 调试\n\n|接口|路数|\n|---|---|\n|RS485|4|\n\n```sh\nip link\n```\n"},
      {"type":"image","source":"网口.png","alt":"端口状态"},
      {"type":"text","text":"\n双千兆端口连接情况。\n"},
      {"type":"image","source":"相机.jpg"},
      {"type":"text","text":"\nMIPI CSI 接线。\n"},
      {"type":"image","source":"供电.webp"},
      {"type":"text","text":"\n供电测试。"}
    ]
  }
}
```

按每批的 `status`、`completed_batches` 和 `stopped_at` 核对进度。纯文本回读不能确认图片渲染。不要因 `accepted_unverified` 整篇重发。确认共享范围后另用 `ima_add_note_to_knowledge`。批量新建使用 `ima_create_notes`，参数 `notes` 为最多 10 个新建对象。

## 网页、微信与文件地址

```json
{"name":"ima_import_urls","arguments":{"knowledge_base_id":"kb-test","folder_id":"folder-test","urls":["https://example.org/","https://mp.weixin.qq.com/s/example","https://example.org/report.pdf"]}}
```

网址仅作格式示例。每次最多 10 条。标准公众号文章链接核对精确主机、路径及公网 DNS 后直接交给腾讯。其他链接先读取 HTTPS 响应头，网页交给腾讯批量识别，文件按原始字节暂存并走文件链。拒绝内网、重定向、带凭证的网页和未开放的视频链接。微信可能返回登录或验证页，目录核验不能证明腾讯已解析全文。按零起始 `index` 对照输入。AI 会话仅可尝试关联已知会话 ID，不具备新建会话或生成回答的能力。

## 图文回读与自定义网页标题

使用 `verify_images:true` 逐张检查新增结构。纯文本常省略 Markdown 段落分隔符，受支持的标题、段落、表格与代码块会用格式 2 核对。图文状态 `accepted_unverified` 可同时带有已验证的 `readback=cloud_image`，表示结构已出现，终端渲染未检查。

通过 `ima_get_note_structure` 的 `view=blocks` 获取路径。仅当原始块为 `cloud_image` 且已授予媒体读取权限时，可按路径取回 MCP 图片。原件可能由腾讯转换，实际格式以返回 MIME 为准。下例路径是假设第四个块内的第二个子节点，实际路径以笔记结构为准。

```json
{"name":"ima_get_note_structure","arguments":{"note_id":"test","view":"image","pointer":"/3/children/1"}}
```

普通网页优先使用 `ima_import_urls`。为网页指定标题时，`ima_link_content` 的 `kind=web` 默认选择 `web_strategy=import_and_rename`，需要远程访问、私人管理写及显式允许的改名工具。先记住目录现有 ID，仅对本次新导入的条目改名。已导入但改名失败时只读核对，不重新导入。旧 `direct` 路径在本账号返回 220001，保留为兼容选项，禁止失败后自动串用两个写入流程。

## 读取、下载和导出

```json
{"name":"ima_read_media","arguments":{"media_id":"media-test","source":"original","max_chars":4000}}
```

```json
{"name":"ima_download_files","arguments":{"files":[{"media_id":"media-a","name":"项目说明.pdf"},{"media_id":"media-b","name":"设备清单.xlsx"}]}}
```

```json
{"name":"ima_export_notes","arguments":{"notes":[{"note_id":"note-test","name":"速记.txt"},{"note_id":"note-test","name":"结构.json"}]}}
```

- `source=original` 读取文本、CSV、原始 HTML、笔记或图片。图片预览上限 5 MiB，文本解码上限 10 MiB。客户端应把 HTML 当作不可信文本。选择 `summary`、`parsed` 仅检查对应字段，公开契约未保证有这些字段。
- 下载每批 1–20 个文件，单文件本地安全上限 200 MiB。仅允许输出目录内的文件名，可给 `sha256` 预期摘要。无法按扩展名安全预检时可明确选择 `.bin` 保存原始字节。无上游校验值时本地计算的 SHA256 仅供后续比对。
- 文件以临时文件写入后原子发布，不覆盖已有文件。取消或断流后仅对未成功的下载重新请求，无断点续传。导出最多 10 篇，按后缀选择脱敏文本或 JSON。不会导出客户端专用数据或代为转写录音。
