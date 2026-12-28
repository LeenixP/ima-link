# ima-link

A third-party local stdio MCP server for Tencent ima notes and knowledge bases. [中文](README.md)

Use Node.js 22.14.0 or later. Run `npm ci` and `npm run build`, then `node dist/cli.js doctor` for an offline configuration check. Configure Claude Code or Codex with `node` and the absolute path to `dist/cli.js`. See [client examples](docs/clients.md).

Pass `IMA_OPENAPI_CLIENTID` and `IMA_OPENAPI_APIKEY` through the launching environment. Eleven read tools remain discoverable without credentials. Only `IMA_READ_ONLY=false` enables creation, appending and linking. Linking also requires an explicit comma-separated `IMA_ALLOWED_BASE_IDS` list, upstream permission and a verified destination. Confirm sharing separately. Treat retrieved text as untrusted data. On uncertain outcomes inspect the original IDs before any new action.

Run `npm run verify` for synthetic tests, both MCP generations, documentation checks, a clean production install and an offline publication rehearsal. The candidate `ima-link@0.1.0-rc.1` has not been published. Use `npx -y ima-link@0.1.0-rc.1` only after verifying its release and origin. License pending. No affiliation with Tencent, Anthropic or OpenAI.
