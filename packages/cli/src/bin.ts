#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { ENGINE_VERSION } from "@vpcdiff/engine";
import pc from "picocolors";
import { init } from "./init.ts";
import { interactive } from "./interactive.ts";
import { run } from "./main.ts";
import { createServer } from "./mcp.ts";

// Set by the release build (publish-npm.yml) to the commit the package is built from.
declare const __VPCDIFF_COMMIT__: string | undefined;
const COMMIT = typeof __VPCDIFF_COMMIT__ === "string" ? __VPCDIFF_COMMIT__ : undefined;

const argv = process.argv.slice(2);
const terminal = Boolean(process.stdout.isTTY) && !process.env["CI"];

if (argv[0] === "mcp" && argv.length === 1) {
  // MCP over stdio: stdout carries only JSON-RPC messages, one per line.
  const server = createServer({ root: process.cwd(), readFile: (p) => readFileSync(p, "utf8"), realPath: (p) => realpathSync(p), version: ENGINE_VERSION });
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const out = server.handle(line);
    if (out !== undefined) process.stdout.write(`${out}\n`);
  }
} else if (argv[0] === "init") {
  process.exitCode = init(argv.slice(1), { exists: (p) => existsSync(p), mkdir: (p) => mkdirSync(p, { recursive: true }), write: (p, t) => writeFileSync(p, t) }, { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }, ENGINE_VERSION, COMMIT);
} else if (argv.length === 0 && terminal && process.stdin.isTTY) {
  process.exitCode = await interactive();
} else {
  process.exitCode = run(argv, {
    stdin: () => readFileSync(0, "utf8"),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    ...(terminal ? { pretty: pc } : {}),
  });
}
