import { appendFileSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { run } from "./main.ts";

process.exitCode = await run({
  vars: process.env,
  readFile: (p) => readFileSync(p, "utf8"),
  appendFile: (p, t) => appendFileSync(p, t),
  writeFile: (p, t) => writeFileSync(p, t),
  readDir: (d) => readdirSync(d),
  realPath: (p) => realpathSync(p),
  cwd: process.cwd(),
  fetch: globalThis.fetch,
  log: (line) => process.stdout.write(`${line}\n`),
});
