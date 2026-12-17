import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { analyze, ENGINE_VERSION } from "@vpcdiff/engine";
import { describe, expect, it } from "vitest";
import { network, plan, sgRule } from "../../engine/src/testkit.ts";
import { RULES, renderSarif, uriOf } from "./sarif.ts";
import { sourceLocator } from "./source.ts";

const ROOT = join(import.meta.dirname, "../../..");
// Minimal SARIF shape for the checks below.
interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: string;
  message: { text: string };
  locations: { physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } } }[];
  partialFingerprints: Record<string, string>;
}
interface Sarif {
  version: string;
  runs: { tool: { driver: { rules: { id: string }[] } }; results: SarifResult[] }[];
}
const runOf = (text: string) => {
  const run = (JSON.parse(text) as Sarif).runs[0];
  if (!run) throw new Error("no run");
  return run;
};
const first = <T>(list: T[]): T => {
  const item = list[0];
  if (item === undefined) throw new Error("empty list");
  return item;
};

// One port-22 rule that changes its source, so the result has one changed path.
const widen = (from: string, to: string) =>
  analyze(plan(network({ sg: { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: [sgRule(22, 22, [from])] }, after: { id: "sg-1", ingress: [sgRule(22, 22, [to])] } } })));

const fs = { readFile: (p: string) => readFileSync(p, "utf8"), readDir: (d: string) => readdirSync(d), realPath: (p: string) => realpathSync(p) };

function sarifFor(name: string) {
  const planJson = JSON.parse(readFileSync(join(ROOT, "fixtures", name, "plan.json"), "utf8")) as unknown;
  const locate = sourceLocator(planJson, { root: ROOT, dir: join(ROOT, "fixtures", name, "after") }, fs);
  const text = renderSarif(analyze(planJson), { version: ENGINE_VERSION, planUri: `fixtures/${name}/plan.json`, locate });
  return { text, sarif: JSON.parse(text) as Sarif, run: runOf(text) };
}

describe("SARIF output", () => {
  it("percent-encodes each path segment of a location", () => {
    expect(uriOf("infra/my plan#1.json")).toBe("infra/my%20plan%231.json");
    const r = widen("203.0.113.5/32", "0.0.0.0/0");
    expect(first(first(runOf(renderSarif(r, { version: "x", planUri: "a b/p%.json" })).results).locations).physicalLocation.artifactLocation.uri).toBe("a%20b/p%25.json");
  });

  it("reports a new internet exposure as an error at the rule that opens it", () => {
    const { sarif, run } = sarifFor("sg-5432-opened");
    expect(sarif.version).toBe("2.1.0");
    expect(run.tool.driver.rules.map((r) => r.id)).toEqual(RULES.map((r) => r.id));
    expect(run.results).toHaveLength(1);
    const r = run.results[0];
    if (!r) throw new Error("no result");
    expect(r).toMatchObject({ ruleId: "VPCD001", ruleIndex: 0, level: "error" });
    expect(r.message.text).toContain("aws_instance.db tcp/5432");
    const loc = first(r.locations).physicalLocation;
    // The security group rule decides the change; it is in the fixture's after/main.tf.
    expect(loc.artifactLocation.uri).toMatch(/^fixtures\/sg-5432-opened\/after\/[a-z]+\.tf$/);
    const line = readFileSync(join(ROOT, loc.artifactLocation.uri), "utf8").split("\n")[loc.region.startLine - 1];
    expect(line).toMatch(/^resource "aws_security_group/);
    expect(r.partialFingerprints["vpcdiffPath/v1"]).toMatch(/^VPCD001:/);
  });

  it("reports an outage risk on a replaced resource", () => {
    const ids = sarifFor("sg-replaced").run.results.map((r) => r.ruleId);
    expect(ids).toContain("VPCD006");
  });

  it("reports a widened exposure as VPCD002 and a narrowed one as VPCD004", () => {
    const ids = (r: ReturnType<typeof widen>) => runOf(renderSarif(r, { version: "x", planUri: "plan.json" })).results.map((x) => x.ruleId);
    expect(ids(widen("203.0.113.5/32", "0.0.0.0/0"))).toEqual(["VPCD002"]);
    expect(ids(widen("0.0.0.0/0", "203.0.113.5/32"))).toEqual(["VPCD004"]);
  });

  it("points at the plan file when there is no source file", () => {
    const results = runOf(renderSarif(widen("203.0.113.5/32", "0.0.0.0/0"), { version: "x", planUri: "plan.json" })).results;
    expect(results).toHaveLength(1);
    for (const res of results) expect(first(res.locations).physicalLocation).toEqual({ artifactLocation: { uri: "plan.json" }, region: { startLine: 1 } });
  });

  it("gives the same bytes for the same input, and has no results when nothing changes", () => {
    expect(sarifFor("modules-local").text).toBe(sarifFor("modules-local").text);
    const none = analyze(plan(network({})));
    expect(runOf(renderSarif(none, { version: "x", planUri: "p" })).results).toEqual([]);
  });
});
