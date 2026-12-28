import {
  type JSONRPCMessage,
  isJSONRPCErrorResponse,
  isJSONRPCResultResponse,
  isJSONRPCRequest,
  isJSONRPCNotification,
  PROTOCOL_VERSION_META_KEY,
  ProtocolErrorCode,
  UnsupportedProtocolVersionError,
} from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

const modern = "2026-07-28";

// serveStdio negotiates the opening exchange. Once pinned, SDK 2.6 may
// dispatch a new, unsupported explicit version on the same connection.
export class LocalStdio extends StdioServerTransport {
  override start() {
    const dispatch = this.onmessage;
    this.onmessage = (message) => {
      if (isJSONRPCRequest(message) || isJSONRPCNotification(message)) {
        const meta = message.params?._meta;
        if (meta && typeof meta === "object" && PROTOCOL_VERSION_META_KEY in meta) {
          const version = meta[PROTOCOL_VERSION_META_KEY];
          if (version !== modern) {
            if (isJSONRPCRequest(message)) {
              const error =
                typeof version === "string" && /^\d{4}-\d{2}-\d{2}$/.test(version)
                  ? new UnsupportedProtocolVersionError({ supported: [modern], requested: version })
                  : { code: ProtocolErrorCode.InvalidParams, message: "协议版本格式无效", data: undefined };
              void this.send({
                jsonrpc: "2.0",
                id: message.id,
                error: {
                  code: error.code,
                  message: error.message,
                  data: error.data,
                },
              }).catch(() => this.onerror?.(new Error("协议响应失败")));
            }
            return;
          }
        }
      }
      dispatch?.(message);
    };
    return super.start();
  }

  override send(message: JSONRPCMessage) {
    // SDK validation errors can quote untrusted tool names and argument keys.
    if (isJSONRPCResultResponse(message) && message.result.isError && !message.result.structuredContent) {
      const error = { code: "INVALID_INPUT", message: "参数无效，请按工具说明检查字段、类型和范围。" };
      return super.send({
        ...message,
        result: {
          ...message.result,
          content: [{ type: "text", text: error.message }],
          structuredContent: { error },
        },
      });
    }
    if (isJSONRPCErrorResponse(message)) {
      const { code } = message.error;
      if (code === ProtocolErrorCode.InvalidParams || code === ProtocolErrorCode.MethodNotFound) {
        return super.send({
          ...message,
          error: { code, message: "工具、参数或协议元数据无效，请检查可用工具及参数说明。" },
        });
      }
    }
    return super.send(message);
  }
}
