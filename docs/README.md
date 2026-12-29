# ima-link 文档

[项目首页](../README.md) · [English](../README.en.md) · [更新日志](../CHANGELOG.md)

## 使用 ima-link

| 我想做什么 | 从这里开始 |
| --- | --- |
| 首次接入 Claude Code 或 Codex | [选择启动方式，配置凭证并验证连接](clients.md) |
| 在 Windows 上处理含空格的路径 | [从本地构建启动](clients.md#从本地构建启动) |
| 搜索同名笔记、读取长文或浏览多级目录 | [工具参考与请求示例](tools.md) |
| 允许写入或撤销共享权限 | [启用写入](clients.md#启用写入) · [撤销权限](clients.md#撤销权限) |
| 判断操作是否成功，避免重复写入 | [处理写入结果](tools.md#处理写入结果) |
| 排查启动失败、鉴权和限频 | [常见问题](troubleshooting.md) |
| 了解数据流向、报告敏感问题 | [安全说明](../SECURITY.md) |

## 文件、速记和验收

- [实验性管理指南](management.md) · [扩展接口证据](research/management-sources.md) · [真实云端格式验收](cloud-formats.md) · [Node 26 排查](research/node26.md)

- [媒体与图文操作](media.md) · [手机速记对照](research/ima-ai-recording.md)
- [真实测试指南](live.md) · [业务验收报告](acceptance.md) · [升级进度](upgrade-progress.md)
- [原版审计](audit/current-project-audit.md) · [官方产品](research/ima-product-capabilities.md) · [接口清单](research/ima-openapi-inventory.md)
- [能力矩阵](research/capability-matrix.md) · [社区实现](research/community-comparison.md)

## 开发和维护

- [开发指南](development.md) 介绍本地环境、源码结构、测试及制品检查。
- [接口兼容说明](api-compatibility.md) 记录工具与上游接口的映射、证据来源和兼容边界。
- [发行手册](releasing.md) 供维护者执行首次引导、标签发布及故障恢复。
