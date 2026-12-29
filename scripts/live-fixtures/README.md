# 生成 22 种 ima-link 合成样本

在仓库根目录运行。脚本只准备和回读小文件，无需 ima 账号，不请求 OpenAPI，不上传文件。默认目录为 `.tmp/full-api/samples/`，文件统一命名为 `IMALINK-3576.<扩展名>`。样本和校验输出留在本地。不要将样本加入 Git 或 npm 包。

## 运行

需要独立 Python 环境和可用的 LibreOffice。实测使用 Windows、Python 3.13、LibreOffice 26.8.4。依赖版本固定在同目录的 `requirements.txt`，只用于生成和核对测试文件。无需修改生产依赖、环境变量或系统文件关联。可使用独立解包的 LibreOffice，传入其实际入口。脚本为每次运行创建临时用户配置，参阅 [LibreOffice 命令行参数](https://help.libreoffice.org/latest/ug/text/shared/guide/start_parameters.html)。

Windows PowerShell 示例

```powershell
$venv = Join-Path ([IO.Path]::GetTempPath()) ('ima-fixture-' + [guid]::NewGuid().ToString('N'))
py -3.13 -m venv $venv
$python = Join-Path $venv 'Scripts\python.exe'
$office = 'C:\Program Files\LibreOffice\program\soffice.com'
& $python -I -B -m pip --isolated install --only-binary=:all: --no-cache-dir -r scripts/live-fixtures/requirements.txt
& $python -I -B -X utf8 scripts/live-fixtures/generate.py --soffice $office
& $python -I -B -X utf8 scripts/live-fixtures/generate.py --soffice $office --check
```

Linux / macOS 示例（需将 `soffice` 放在 PATH 中或另传 `--soffice`）

```sh
venv="$(mktemp -d)/venv"
python3.13 -m venv "$venv"
"$venv/bin/python" -I -B -m pip --isolated install --only-binary=:all: --no-cache-dir -r scripts/live-fixtures/requirements.txt
"$venv/bin/python" -I -B -X utf8 scripts/live-fixtures/generate.py
"$venv/bin/python" -I -B -X utf8 scripts/live-fixtures/generate.py --check
```

- 首次生成需新目录或空目录。已有样本时用 `--check`，或用 `--output .tmp/full-api/another-run` 另建一套。只对可信合成样本执行检查，回读时会使用 LibreOffice 打开文件。
- 先在临时目录生成并验证，再逐个排他创建目标文件并逐字节核对。失败时退出非零，不会覆盖原文件。发生写盘中断时请检查目标目录，重新生成另选空目录。
- 每个样本输出 SHA-256、名称、字节数和回读证据。摘要以本轮输出为准。Office 和 PDF 中的时间等元数据可能变化，跨轮不要求字节相同。下载完整性应比对同轮实际上传文件的摘要。
- 默认测试和 CI 不调用此脚本。PyAV 及其编解码器、Pillow、olefile、pypdf 均只存在于独立测试环境。脚本无音乐、麦克风或私人录音输入。

## 格式与回读依据

| 样本 | 生成与检查 |
| --- | --- |
| doc、ppt、xls | 用极简 Flat OpenDocument 源分别导出 Word 97、PowerPoint 97、Excel 97。检查 OLE 中的 WordDocument、PowerPoint Document、Workbook 流 |
| docx、pptx、xlsx | 导出 Office Open XML，检查 ZIP CRC、内容类型、关系文件及对应 Word 文档、幻灯片、工作表 XML |
| 上述六个文件、pdf | 六个 Office 文件重新打开转成临时 PDF，连同独立 PDF 逐个验证一页及正文中的编号和扩展名 |
| csv、md、markdown、txt、html | 分别生成独立 UTF-8 内容并逐字节核对。CSV 解析为数据行，HTML 校验标签闭合，两个 Markdown 分别包含列表与表格 |
| png、jpg、jpeg、webp | 四张不同底色和标签的 320 × 96 测试图，完整解码核验格式和尺寸。jpg、jpeg 都使用 JPEG 编码 |
| mp3、m4a、wav、aac | 从零生成 2 秒单声道 44.1 kHz、1 kHz 测试音。分别编码为 MP3、MP4 容器 AAC、WAV PCM、裸 ADTS AAC，完整解码检查容器、编码、时长、声道、幅度与过零频率。允许编码延时与填充 |
| xmind | XMind JSON 压缩包，检查工作表、根主题、两个子主题、活动表和清单 |
| epub | EPUB 3，首项为未压缩 mimetype，另含容器、OPF、导航和章节，检查 ZIP CRC、XML 与章节标记 |

额外独立复核可用 EPUBCheck 5.3.0 校验电子书，用 `xmindparser==1.2.2` 的 `xmind_to_dict` 检查主题树。两者不属于生成依赖。本地回读只证明样本格式和内容可读。上游是否接受上传、建立索引、允许下载或提供解析正文仍需独立授权测试。
