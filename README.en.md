# ima-link

[![Node.js 22.14.0+](https://img.shields.io/badge/Node.js-22.14.0%2B-34794B?style=flat-square)](https://nodejs.org/)
[![MCP over stdio](https://img.shields.io/badge/MCP-stdio-2563EB?style=flat-square)](https://modelcontextprotocol.io/)
![Read-only by default](https://img.shields.io/badge/Default-read--only-475569?style=flat-square)

**Search Tencent ima notes, read notes from knowledge bases and save Markdown from Claude Code or OpenAI Codex.**

[简体中文](https://github.com/LeenixP/ima-link/blob/main/README.md) · [Client setup](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md) · [Tools](https://github.com/LeenixP/ima-link/blob/main/docs/tools.md) · [Troubleshooting](https://github.com/LeenixP/ima-link/blob/main/docs/troubleshooting.md) · [Changelog](https://github.com/LeenixP/ima-link/blob/main/CHANGELOG.md)

> Find my last RK3576 customer visit. If several notes match, let me choose. Read the full note and cite its ID for each open question.

Your MCP client starts ima-link locally over stdio. The server calls Tencent ima directly and needs no database or public endpoint. The default exposes 21 read-only tools. The full configuration exposes 43 tools, including 24 read-only operations and 19 writes.

**Version 0.2.0** adds structured notes, cross-library retrieval, inline images and controlled file transfers. All 22 file extensions passed real uploads and byte-for-byte downloads in an isolated personal library. Article imports worked, while WeChat returned redirects for direct content access. Access to complete mobile transcripts and native meeting minutes remains unverified. See [validation scope](https://github.com/LeenixP/ima-link/blob/main/docs/acceptance.md).

## Installation

Requires **Node.js 22.14.0+** and npm. Use `ima-link@latest` for the stable release. To test a published prerelease, use `@next`, or [run from source](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md#从本地构建启动).

**Run with npx** without installing globally.

```sh
npx -y ima-link@latest doctor
```

**Install locally** to manage the dependency in a project. Run the install command again to update.

```sh
npm install ima-link@latest
npm exec --offline -- ima-link doctor
```

The `doctor` command checks the local environment without contacting ima. Run `npx -y ima-link@latest doctor --online` to check account access. `npx` may use the network to resolve `latest`. Restart the client or reconnect the server to pick up updates.

## Client setup

Get your Client ID and API Key from the [ima OpenAPI portal](https://ima.qq.com/agent-interface). Use a local secret manager to supply `IMA_OPENAPI_CLIENTID` and `IMA_OPENAPI_APIKEY` to the process launching your client. Keep raw credentials out of configuration files, chat and shell history.

### Claude Code

Merge into the project’s `.mcp.json` and approve the server after checking the command.

```json
{
  "mcpServers": {
    "ima-link": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "ima-link@latest"],
      "env": {
        "IMA_OPENAPI_CLIENTID": "${IMA_OPENAPI_CLIENTID}",
        "IMA_OPENAPI_APIKEY": "${IMA_OPENAPI_APIKEY}",
        "IMA_READ_ONLY": "true"
      }
    }
  }
}
```

### Codex

Merge into `~/.codex/config.toml`. Use `env_vars` to forward variable names.

```toml
[mcp_servers.ima_link]
command = "npx"
args = ["-y", "ima-link@latest"]
env_vars = ["IMA_OPENAPI_CLIENTID", "IMA_OPENAPI_APIKEY"]
```

<details>
<summary>Register from the command line</summary>

Choose one command instead of registering twice. Claude Code inherits the parent environment for user-level setup. Clear write settings first. Codex still needs the `env_vars` line in its configuration.

```sh
claude mcp add --transport stdio --scope user ima-link -- npx -y ima-link@latest
codex mcp add ima_link -- npx -y ima-link@latest
```

</details>

Restart the client and open `/mcp`. Discovery works without credentials. Once credentials are available, try “List the names and IDs of my ima notebooks without opening their contents.”

## Usage and permissions

- Search by title or content. Resolve duplicate names by ID. Both note readers return the complete current page as JSON text and structured data. Follow `next_offset` until `is_end` is true. For a PDF, request the authorized original. A web page may return raw HTML.
- Only `IMA_READ_ONLY=false` enables creating, appending and linking notes. The Claude Code example explicitly sets read-only mode. Follow the [write setup](https://github.com/LeenixP/ima-link/blob/main/docs/clients.md#启用写入) to change it.
- Linking requires a comma-separated `IMA_ALLOWED_BASE_IDS` allowlist, upstream permission and a verified destination. An empty list blocks all knowledge base writes. Confirm who can see a linked note before sharing.
- Continue only after `verified`. If a write is uncertain, inspect the original IDs before considering another attempt.
- Retrieved text can reach the calling model. Treat it as untrusted data. Use Markdown or whitespace to separate signed links from prose. See [Security](https://github.com/LeenixP/ima-link/blob/main/SECURITY.md).

For file access set `IMA_UPLOAD_ROOT` and/or `IMA_DOWNLOAD_ROOT` to dedicated absolute directories in write mode. Enable public HTTPS imports with `IMA_ALLOW_REMOTE=true`. Original reads require `IMA_ALLOW_MEDIA_READ=true` or a writable download directory. Restrict registration further with comma-separated `IMA_TOOLS`. See [file operations](https://github.com/LeenixP/ima-link/blob/main/docs/media.md).

> Locate today's visit in the test notebook. Inspect both plaintext and structured blocks. Cite the note ID and identify missing sections before analyzing the transcript.

Eleven experimental API routes were verified separately from the 16 documented business endpoints. Enable them with `IMA_ENABLE_MANAGEMENT=true`. Creating a personal library also requires `IMA_ALLOW_CREATE_BASE=true` and write mode. The server never permanently adds a new library to the write allowlist. Use `IMA_PRIVATE_BASE_ONLY=true` for additional ownership checks. See [management](https://github.com/LeenixP/ima-link/blob/main/docs/management.md).

## Project and support

[GitHub](https://github.com/LeenixP/ima-link) · [Documentation](https://github.com/LeenixP/ima-link/blob/main/docs/README.md) · [Issues](https://github.com/LeenixP/ima-link/issues) · [Security](https://github.com/LeenixP/ima-link/blob/main/SECURITY.md)

Independent third-party project with no affiliation to Tencent, Anthropic or OpenAI. Licensed under the [MIT License](https://github.com/LeenixP/ima-link/blob/main/LICENSE).
