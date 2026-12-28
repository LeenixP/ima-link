#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { config } from "./config.js";
import { createServer, version } from "./server.js";
import { LocalStdio } from "./stdio.js";

const cfg = config(process.env);
const args = process.argv.slice(2);
if (!args.length) {
  const handle = serveStdio(() => createServer(cfg), {
    transport: new LocalStdio(),
    legacy: "serve",
    onerror: () => console.error("ima-link 协议传输异常"),
  });
  const stop = () => {
    void handle.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} else if (args.length === 1 && args[0] === "--version") {
  console.log(version);
} else if (args.length === 1 && args[0] === "doctor") {
  console.log(
    JSON.stringify({
      version,
      node: process.version,
      configured: cfg.configured,
      readOnly: !cfg.writable,
      allowedBaseCount: cfg.allowed.size,
      offline: true,
    }),
  );
} else {
  console.log("ima-link [--help | --version | doctor]  无参数启动 MCP stdio。doctor 仅离线检查环境。");
  if (args.length !== 1 || args[0] !== "--help") process.exitCode = 2;
}
