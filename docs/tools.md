# 工具参考

[文档首页](README.md) / 工具参考

默认提供 11 个只读工具。[启用写入](clients.md#启用写入)后增加 3 个写工具。下列 JSON 均为合成示例，表示 MCP `tools/call` 的参数对象。客户端通常会根据自然语言请求生成这些参数。

| 任务 | 调用顺序 |
| --- | --- |
| 找到并读完一篇笔记 | [检索笔记](#笔记) → 按 ID 消歧 → [续读正文](#续读正文) |
| 在子目录查找资料 | [选择知识库](#知识库) → 浏览目录 → 核对媒体类型 → 读取笔记 |
| 创建并共享纪要 | [新建](#写入) → 回读确认 → 追加 → 回读确认 → 单独确认共享范围并关联 |

## 笔记

| 工具 | 必填参数 | 可选参数 | 结果 |
| --- | --- | --- | --- |
| `ima_list_notebooks` | 无 | `cursor`、`limit`、`version` | 笔记本名称、`folder_id` 和增量版本 |
| `ima_list_notes` | 无 | `folder_id`、`cursor`、`limit` | 全部或指定笔记本下的笔记 |
| `ima_search_notes` | `query` | `field`、`start`、`end` | 候选笔记、更新时间及可用高亮 |
| `ima_get_note` | `note_id` | `offset`、`max_chars` | 当前页纯文本及续读位置 |

标题检索是默认行为。改为正文检索时将 `field` 设为 `content`。`start` 从 0 开始，`end` 必须大于 `start`，跨度最多 20。未结束时使用返回的 `next_start`，同步更新 `end`。

```json
{
  "name": "ima_search_notes",
  "arguments": { "query": "RK3576", "field": "content", "start": 0, "end": 20 }
}
```

笔记重名时，根据所在笔记本、更新时间和 `note_id` 确认目标。名称不能代替 ID。

## 知识库

| 工具 | 必填参数 | 可选参数 | 结果 |
| --- | --- | --- | --- |
| `ima_search_knowledge_bases` | 无 | `query`、`cursor`、`limit` | 可见的库，省略关键词可列举 |
| `ima_get_knowledge_bases` | `ids` | 无 | 1–20 个不重复 ID 的详情和缺失项 |
| `ima_list_addable_bases` | 无 | `cursor`、`limit` | ima 允许添加内容的库 |
| `ima_list_knowledge` | `knowledge_base_id` | `folder_id`、`cursor`、`limit` | 文件、子目录和可用路径 |
| `ima_search_knowledge` | `knowledge_base_id`、`query` | `cursor` | 库内命中和可用的 `highlight_content` |
| `ima_get_media_info` | `media_id` | 无 | 媒体类型及可用的笔记 ID |
| `ima_read_knowledge_note` | `media_id` | `offset`、`max_chars` | 知识库笔记纯文本及来源 ID |

从根目录开始时省略 `folder_id`。进入子目录时使用上一次返回的 `kind: "folder"` 条目的 `folder_id`。下面的请求只浏览指定目录。

```json
{
  "name": "ima_list_knowledge",
  "arguments": { "knowledge_base_id": "kb-project", "folder_id": "dir-camera", "limit": 20 }
}
```

- 全库搜索不能代替目录浏览。如需限定二级目录，逐级进入后核对 `current_path` 和 `parent_folder_id`。
- 仅 `media_type=11` 支持转为笔记读取。PDF、网页等可查类型，检索片段不能代表全文。
- 全部 ID 和游标都用原始字符串传递，包括 `"0"` 和带前导零的长 ID。笔记本与知识库目录都使用字段名 `folder_id`，必须从对应工具获取。

### 列表分页

首次调用省略 `cursor`，服务会为不同接口选择正确的初始值。收到 `is_end=false` 时原样传回 `next_cursor`，保留其他检索条件。收到 `is_end=true` 时停止。

笔记本、笔记和可见库每页最多 20 条。可添加库与目录每页最多 50 条。库内搜索不接受 `limit`。若它返回 `pagination: "not_provided"`，保留当前命中并停止翻页，不能推断结果已完整。

## 续读正文

两个读取工具都按脱敏后的 Unicode 码点计算长度。默认每页 4000 个码点，`max_chars` 范围为 1–32000。正文是纯文本。

```json
{
  "name": "ima_get_note",
  "arguments": { "note_id": "00042", "offset": 0, "max_chars": 4 }
}
```

假设合成笔记为“接口😀已确认”，第一页的 `structuredContent` 如下。

```json
{
  "note_id": "00042",
  "format": "text",
  "content": "接口😀已",
  "offset": 0,
  "next_offset": 4,
  "is_end": false,
  "total_chars": 6
}
```

下一页使用 `offset: 4`，得到“确认”。读取到 `is_end=true` 后停止。只消费文本的客户端可以解析 `content[0].text` 获取同一页 JSON。每次续读会重新获取正文，期间若有编辑，请从头读取。

## 写入

| 工具 | 必填参数 | 可选参数 | 行为 |
| --- | --- | --- | --- |
| `ima_create_note` | `content` | 笔记本 `folder_id` | 新建一篇 Markdown 笔记 |
| `ima_append_note` | `note_id`、`content` | 无 | 只向指定笔记末尾追加 Markdown |
| `ima_add_note_to_knowledge` | `note_id`、`title`、`knowledge_base_id` | 库内 `folder_id` | 关联已有笔记，省略目录时关联到根目录 |

三个动作相互独立。仅要求新建时，调用一次新建工具即可。创建或追加的正文不能为空。关联前请先确认有权共享原笔记，并确认库与目录 ID。

```json
{
  "name": "ima_add_note_to_knowledge",
  "arguments": {
    "note_id": "00042",
    "title": "客户拜访纪要",
    "knowledge_base_id": "kb-project",
    "folder_id": "dir-meetings"
  }
}
```

## 处理写入结果

| 状态 | 含义 | 下一步 |
| --- | --- | --- |
| `verified` | 回执和必要回读证据一致 | 可以执行用户已授权的下一步 |
| `accepted_unverified` | 已受理，证据不足 | 保留 ID，检查格式转换、目录和访问权限 |
| `partial_success` | 已受理，但标题、位置、对象或正文有明确冲突 | 停止后续写入，人工核对 |
| `failed` | 已明确拒绝 | 按错误提示修正原因 |
| `unknown` / `WRITE_OUTCOME_UNKNOWN` | 请求可能已生效 | 先查正文或目录，禁止盲目重发 |

遇到 `isError=true` 时读取 `structuredContent.error`。新建后查原笔记和笔记本，追加后比对新增段落，挂库后按媒体 ID 查目录及关联的笔记 ID。优先使用返回的 `recovery` 提示。详见[排错指南](troubleshooting.md)。
