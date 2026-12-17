import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createServer, PROTOCOL_VERSION } from "./mcp.ts";

const ROOT = join(import.meta.dirname, "../../..");
const fixture = (name: string) => `fixtures/${name}/plan.json`;

function server() {
  // fixtures/linked.json stands for a symlink that resolves outside the root.
  return createServer({ root: ROOT, readFile: (p) => readFileSync(p, "utf8"), realPath: (p) => (p.endsWith("linked.json") ? "/etc/secret.json" : p), version: "9.9.9" });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form JSON-RPC results in tests
type Rpc = { id?: unknown; result?: any; error?: { code: number; message: string } };
const call = (s: ReturnType<typeof server>, msg: object) => {
  const out = s.handle(JSON.stringify(msg));
  return out === undefined ? undefined : (JSON.parse(out) as Rpc);
};
const tool = (s: ReturnType<typeof server>, args: object) => call(s, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "vpcdiff_analyze_plan", arguments: args } })?.result;

describe("vpcdiff mcp", () => {
  it("initializes with the client's protocol version when it is supported", () => {
    const s = server();
    const r = call(s, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(r?.result).toMatchObject({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "vpcdiff", version: "9.9.9" } });
    const old = call(s, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect(old?.result.protocolVersion).toBe(PROTOCOL_VERSION);
  });

  it("does not answer notifications, and answers ping", () => {
    const s = server();
    expect(s.handle(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toBeUndefined();
    expect(call(s, { jsonrpc: "2.0", id: "p", method: "ping" })).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
  });

  it("lists one read-only tool with an input schema", () => {
    const tools = call(server(), { jsonrpc: "2.0", id: 1, method: "tools/list" })?.result.tools as { name: string; inputSchema: object; annotations: object }[];
    expect(tools.map((t) => t.name)).toEqual(["vpcdiff_analyze_plan"]);
    expect(tools[0]?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
  });

  it("analyzes a plan file and returns the verdict, exit code, and failing paths", () => {
    const r = tool(server(), { plan_path: fixture("sg-5432-opened") });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ exit_code: 1, failing: ["internet->aws_instance.db:tcp:5432"], summary: { added: 1 } });
    expect(r.content[0].text).toContain("### vpcdiff: reachability");
    expect(r.content[0].text).toContain("aws_instance.db");
  });

  it("accepts the plan as inline JSON and honors fail_on", () => {
    const text = readFileSync(join(ROOT, fixture("sg-5432-opened")), "utf8");
    expect(tool(server(), { plan_json: text, fail_on: "never" }).structuredContent.exit_code).toBe(0);
  });

  it("refuses paths outside the root and non-JSON files, as a tool error", () => {
    for (const plan_path of ["../../etc/passwd.json", "/etc/hosts", "README.md", "fixtures/../../outside.json", "fixtures/linked.json"]) {
      const r = tool(server(), { plan_path });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/inside|\.json/);
    }
  });

  it("reports bad plans and bad arguments as tool errors, not crashes", () => {
    expect(tool(server(), { plan_json: "{" }).isError).toBe(true);
    expect(tool(server(), { plan_json: "{}" }).isError).toBe(true);
    expect(tool(server(), {}).isError).toBe(true);
    expect(tool(server(), { plan_json: "{}", fail_on: "sometimes" }).isError).toBe(true);
  });

  it("answers JSON-RPC errors for bad input", () => {
    const s = server();
    expect(JSON.parse(s.handle("not json") ?? "{}").error.code).toBe(-32700);
    expect(call(s, { jsonrpc: "2.0", id: 1, method: "nope" })?.error?.code).toBe(-32601);
    expect(call(s, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "other" } })?.error?.code).toBe(-32602);
    expect(call(s, { id: 1, method: "ping" })?.error?.code).toBe(-32600);
  });
});
