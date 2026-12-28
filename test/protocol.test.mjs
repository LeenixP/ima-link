import test from "node:test";
import { fileURLToPath } from "node:url";
import { protocolChecks } from "../scripts/smoke.mjs";

const bin = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
for (const [name, check] of protocolChecks(bin)) {
  test(name, check);
}
