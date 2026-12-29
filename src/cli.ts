#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { config } from "./config.js";
import { capabilities, connection, createServer, version } from "./server.js";
import { Api, Failure } from "./http.js";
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
} else if (args.length === 2 && args[0] === "doctor" && args[1] === "--online") {
  try {
    const result = await connection(new Api(cfg, AbortSignal.timeout(30000)));
    console.log(JSON.stringify({ ...capabilities(cfg), ...result, offline: false }));
  } catch (error) {
    console.log(
      JSON.stringify({
        offline: false,
        configured: cfg.configured,
        error: error instanceof Failure ? error.code : "CHECK_FAILED",
      }),
    );
    process.exitCode = 1;
  }
} else if (args.length === 1 && args[0] === "doctor") {
  console.log(
    JSON.stringify({
      ...capabilities(cfg),
      node: process.version,
      offline: true,
    }),
  );
} else {
  console.log(
    "ima-link [--help | --version | doctor [--online]]  无参数启动 MCP stdio。doctor 默认离线检查环境。",
  );
  if (args.length !== 1 || args[0] !== "--help") process.exitCode = 2;
}
