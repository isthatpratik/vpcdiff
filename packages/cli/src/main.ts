import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze, ENGINE_VERSION, MAX_PLAN_CHARS, PlanError, toJson } from "@vpcdiff/engine";
import { withoutControls } from "@vpcdiff/engine/explain";
import { renderPretty, type Colors } from "./pretty.ts";
import { exitCode, renderMarkdown, renderText, type FailOn } from "./render.ts";
import { renderSarif } from "./sarif.ts";
import { repoPath, sourceLocator } from "./source.ts";
import { parseWaivers, WaiverError, type Waivers } from "./waivers.ts";

const USAGE = `Usage: vpcdiff [options] <plan.json | ->
       vpcdiff            (in a terminal: find a plan here and walk through it)
       vpcdiff mcp        (MCP server on stdio, for coding agents)

Shows which resources a Terraform plan makes reachable from the internet or from
each other inside a VPC, or no longer reachable, with the deciding rule at each hop.

Make the input with:
  terraform plan -out=tfplan && terraform show -json tfplan > plan.json

Commands:
  vpcdiff init                            Write a GitHub workflow that runs vpcdiff
                                          on pull requests (vpcdiff init --help)
  vpcdiff mcp                             Run a read-only MCP server for coding agents

Options:
  -f, --format <text|json|markdown|sarif> Output format (default: text). sarif is
                                          for GitHub code scanning
      --waivers <file>                    Paths the team accepts (JSON, with reason,
                                          owner, and expiry): they are marked and do
                                          not fail the check
      --source-dir <dir>                  Where Terraform ran, to point SARIF
                                          results at resource blocks (default: .)
  -a, --all                               Also show unchanged paths
      --egress                            Also check paths from instances and ECS
                                          services to the internet (outbound)
      --fail-on <added|changed|unknown|never>
                                          Fail when the plan has paths of this
                                          kind or worse (default: added). added is
                                          a new exposure to the internet; changed
                                          also counts paths inside the VPC that
                                          the plan opens or cuts
  -v, --version                           Print the version
  -h, --help                              Print this help

In a terminal, text output is the readable report in color. In pipes and CI it
is stable plain text. Set NO_COLOR=1 to turn color off.

Exit codes: 0 no failing paths, 1 failing paths, 2 usage or input error,
3 the only failing paths are ones the engine cannot decide (review by hand).
`;

const FORMATS = ["text", "json", "markdown", "sarif"] as const;
const FAIL_ON: FailOn[] = ["added", "changed", "unknown", "never"];

export type Io = {
  stdin: () => string;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Set when stdout is a terminal: text output becomes the readable report. */
  pretty?: Colors;
};

export function run(argv: string[], io: Io): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: "string", short: "f", default: "text" },
        all: { type: "boolean", short: "a", default: false },
        egress: { type: "boolean", default: false },
        "fail-on": { type: "string", default: "added" },
        "source-dir": { type: "string", default: "." },
        waivers: { type: "string" },
        version: { type: "boolean", short: "v", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (e) {
    io.err(`vpcdiff: ${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(USAGE);
    return 0;
  }
  if (values.version) {
    io.out(`vpcdiff ${ENGINE_VERSION}\n`);
    return 0;
  }
  const format = values.format as (typeof FORMATS)[number];
  const failOn = values["fail-on"] as FailOn;
  if (!FORMATS.includes(format)) return usage(io, `unknown format "${values.format}"`);
  if (!FAIL_ON.includes(failOn)) return usage(io, `unknown --fail-on value "${values["fail-on"]}"`);
  if (positionals.length !== 1) return usage(io, "expected one plan file, or - for stdin");

  const source = positionals[0] as string;
  let text: string;
  try {
    text = source === "-" ? io.stdin() : readFileSync(source, "utf8");
    if (text.length > MAX_PLAN_CHARS) throw new Error(`the plan is larger than ${MAX_PLAN_CHARS / 1024 / 1024} MB`);
  } catch (e) {
    io.err(`vpcdiff: cannot read ${source}: ${(e as Error).message}\n`);
    return 2;
  }
  let result;
  let planJson: unknown;
  try {
    planJson = JSON.parse(text);
    result = analyze(planJson, { egress: values.egress });
  } catch (e) {
    const why = e instanceof SyntaxError ? "the file is not valid JSON" : e instanceof PlanError ? e.message : String(e);
    io.err(`vpcdiff: ${source}: ${why}\n`);
    return 2;
  }
  let waivers: Waivers | undefined;
  if (values.waivers) {
    try {
      // Expiry is a calendar date in UTC; the CLI (not the engine) reads the clock.
      waivers = parseWaivers(readFileSync(values.waivers, "utf8"), new Date().toISOString().slice(0, 10));
    } catch (e) {
      io.err(`vpcdiff: ${values.waivers}: ${e instanceof WaiverError ? e.message : (e as Error).message}\n`);
      return 2;
    }
    for (const w of waivers.expired) io.err(`vpcdiff: warning: waiver for ${w.path} (${w.owner}) expired on ${w.expires}; it no longer applies\n`);
  }
  const opts = { all: values.all, waivers };
  const name = source === "-" ? undefined : source;
  // Text and Markdown show plan strings; JSON escapes control characters by itself.
  const shown = withoutControls(result);
  if (format === "sarif") {
    // Code scanning resolves locations against the repository root, not the working directory.
    const root = repoRoot(process.cwd());
    const locate = sourceLocator(planJson, { root, dir: resolve(values["source-dir"]) }, { readFile: (p) => readFileSync(p, "utf8"), readDir: (d) => readdirSync(d), realPath: (p) => realpathSync(p) });
    const planUri = source === "-" ? "plan.json" : repoPath(root, resolve(source));
    io.out(renderSarif(shown, { version: ENGINE_VERSION, planUri, locate, waivers }));
    return exitCode(result, failOn, waivers);
  }
  io.out(format === "json" ? toJson(result) : format === "markdown" ? renderMarkdown(shown, opts) : io.pretty ? renderPretty(io.pretty, shown, { ...opts, name }) : renderText(shown, opts));
  return exitCode(result, failOn, waivers);
}

/** The nearest directory at or above `start` that holds `.git`, else `start`. */
function repoRoot(start: string): string {
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return start;
  }
}

function usage(io: { err: (s: string) => void }, message: string): number {
  io.err(`vpcdiff: ${message}\n\n${USAGE}`);
  return 2;
}
