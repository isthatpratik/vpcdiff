// `vpcdiff mcp`: a Model Context Protocol server on stdio, so a coding agent can check what a
// Terraform plan opens before it applies it. Hand-written JSON-RPC 2.0 over newline-delimited
// stdio, with no dependency. Spec: https://modelcontextprotocol.io/specification/2025-11-25
// Read-only: it reads plan files inside the root directory and never writes or connects.

import { isAbsolute, relative, resolve, sep } from "node:path";
import { analyze, MAX_PLAN_CHARS, PlanError } from "@vpcdiff/engine";
import { planVerdict, withoutControls } from "@vpcdiff/engine/explain";
import { exitCode, failingPaths, renderMarkdown, type FailOn } from "./render.ts";

/** The newest protocol version this server implements. */
export const PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED = new Set([PROTOCOL_VERSION, "2025-06-18", "2025-03-26"]);
const FAIL_ON: FailOn[] = ["added", "changed", "unknown", "never"];
const TOOL = "vpcdiff_analyze_plan";

const TOOLS = [
  {
    name: TOOL,
    title: "Check a Terraform plan's network reachability",
    description:
      "Shows which resources a Terraform or OpenTofu plan makes reachable from the internet or from each other (AWS, Google Cloud, Azure), with the deciding rule at each hop. Call it before `terraform apply`. exit_code 1 means the plan opens or widens a path that fails the check; 3 means some paths cannot be decided and a person must review them; 0 means nothing fails. Make the input with: terraform plan -out=tfplan && terraform show -json tfplan > plan.json",
    inputSchema: {
      type: "object",
      properties: {
        plan_path: { type: "string", description: "Path to the plan JSON, relative to the directory the server runs in. Must end in .json." },
        plan_json: { type: "string", description: "The plan JSON itself, as a string. Use instead of plan_path." },
        fail_on: { type: "string", enum: FAIL_ON, description: "Which changes fail the check (default: added)." },
        all: { type: "boolean", description: "Also list unchanged paths (default: false)." },
        egress: { type: "boolean", description: "Also check paths from instances and ECS services to the internet (default: false)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export interface ServerOptions {
  /** Directory the server runs in; plan files must be inside it. */
  root: string;
  readFile: (path: string) => string;
  /** The path with symlinks resolved. */
  realPath: (path: string) => string;
  version: string;
}

type Id = string | number | null;
interface Request {
  jsonrpc?: unknown;
  id?: Id;
  method?: unknown;
  params?: Record<string, unknown>;
}

class ToolError extends Error {}

function outside(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

export function createServer(opts: ServerOptions) {
  const reply = (id: Id, result: unknown) => JSON.stringify({ jsonrpc: "2.0", id, result });
  const fail = (id: Id, code: number, message: string) => JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });

  function readPlan(args: Record<string, unknown>): string {
    if (typeof args.plan_json === "string") return args.plan_json;
    if (typeof args.plan_path !== "string") throw new ToolError("give plan_path (a .json file) or plan_json");
    const file = resolve(opts.root, args.plan_path);
    // The agent chooses the path: read only JSON files inside the root directory, also after
    // symlinks are resolved.
    if (outside(opts.root, file)) throw new ToolError(`plan_path must be inside ${opts.root}`);
    if (!file.endsWith(".json")) throw new ToolError("plan_path must be a .json file (terraform show -json output)");
    try {
      if (outside(opts.realPath(opts.root), opts.realPath(file))) throw new ToolError(`plan_path must be inside ${opts.root}`);
      return opts.readFile(file);
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw new ToolError(`cannot read ${args.plan_path}: ${(e as Error).message}`);
    }
  }

  function analyzeTool(args: Record<string, unknown>) {
    const failOn = (args.fail_on ?? "added") as FailOn;
    if (!FAIL_ON.includes(failOn)) throw new ToolError(`fail_on must be one of ${FAIL_ON.join(", ")}`);
    const text = readPlan(args);
    if (text.length > MAX_PLAN_CHARS) throw new ToolError(`the plan is larger than ${MAX_PLAN_CHARS / 1024 / 1024} MB`);
    let plan: unknown;
    try {
      plan = JSON.parse(text);
    } catch {
      throw new ToolError("the plan is not valid JSON");
    }
    let result;
    try {
      result = withoutControls(analyze(plan, { egress: args.egress === true }));
    } catch (e) {
      throw new ToolError(e instanceof PlanError ? e.message : String(e));
    }
    const code = exitCode(result, failOn);
    const verdict = planVerdict(result);
    const failing = failingPaths(result, failOn).map((p) => p.id);
    const report = renderMarkdown(result, { all: args.all === true });
    const head = code === 1 ? `exit_code 1: this plan fails --fail-on ${failOn}. Do not apply it without a person's review.` : code === 3 ? `exit_code 3: vpcdiff cannot decide some paths that --fail-on ${failOn} checks. A person must review them.` : "exit_code 0: nothing fails the check.";
    return {
      content: [{ type: "text", text: `${head}\n\n${report}` }],
      structuredContent: { exit_code: code, verdict: verdict.title, summary: result.summary, failing, notes: result.notes.length },
    };
  }

  return {
    /** Handles one JSON-RPC message; returns the response line, or undefined for a notification. */
    handle(line: string): string | undefined {
      let msg: Request;
      try {
        msg = JSON.parse(line) as Request;
      } catch {
        return fail(null, -32700, "parse error");
      }
      if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return fail(null, -32600, "invalid request");
      const isNotification = !("id" in msg);
      const id: Id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
      if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return isNotification ? undefined : fail(id, -32600, "invalid request");
      if (isNotification) return undefined;
      const params = typeof msg.params === "object" && msg.params !== null ? msg.params : {};
      switch (msg.method) {
        case "initialize": {
          const asked = params.protocolVersion;
          return reply(id, {
            protocolVersion: typeof asked === "string" && SUPPORTED.has(asked) ? asked : PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "vpcdiff", title: "vpcdiff", version: opts.version },
            instructions: `Before you run terraform apply or tofu apply, run terraform show -json on the saved plan and call ${TOOL}. If exit_code is not 0, show the report to the user and do not apply without their review.`,
          });
        }
        case "ping":
          return reply(id, {});
        case "tools/list":
          return reply(id, { tools: TOOLS });
        case "tools/call": {
          if (params.name !== TOOL) return fail(id, -32602, `unknown tool: ${String(params.name)}`);
          const args = typeof params.arguments === "object" && params.arguments !== null ? (params.arguments as Record<string, unknown>) : {};
          try {
            return reply(id, analyzeTool(args));
          } catch (e) {
            if (!(e instanceof ToolError)) throw e;
            return reply(id, { content: [{ type: "text", text: `vpcdiff: ${e.message}` }], isError: true });
          }
        }
        default:
          return fail(id, -32601, `method not found: ${msg.method}`);
      }
    },
  };
}
