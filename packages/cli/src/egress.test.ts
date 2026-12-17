import { analyze, ENGINE_VERSION } from "@vpcdiff/engine";
import { planVerdict } from "@vpcdiff/engine/explain";
import { describe, expect, it } from "vitest";
import { network, plan, sgRule } from "../../engine/src/testkit.ts";
import { failingPaths, renderMarkdown, renderText } from "./render.ts";
import { renderSarif } from "./sarif.ts";

// The plan adds an egress rule to 0.0.0.0/0 on 443 (docs/semantics/egress.md).
const sg = { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: [], egress: [] }, after: { id: "sg-1", ingress: [], egress: [sgRule(443, 443, ["0.0.0.0/0"])] } };
const result = () => analyze(plan(network({ sg })), { egress: true });

describe("outbound paths in reports", () => {
  it("say where the source can go, not where traffic comes from", () => {
    const text = renderText(result(), { all: false });
    expect(text).toContain("ADDED     aws_instance.app -> internet  tcp/443");
    expect(text).toContain("after:  allowed to internet");
    expect(renderMarkdown(result(), { all: false })).toContain("allowed to internet");
    expect(planVerdict(result())).toMatchObject({ title: "Review before merge", detail: "1 way out to the internet opens or changes" });
  });

  it("fail only the changed level of the gate", () => {
    expect(failingPaths(result(), "added")).toEqual([]);
    expect(failingPaths(result(), "changed")).toHaveLength(1);
  });

  it("are VPCD009 in SARIF", () => {
    const sarif = JSON.parse(renderSarif(result(), { version: ENGINE_VERSION, planUri: "plan.json" })) as { runs: { results: { ruleId: string; level: string }[] }[] };
    expect(sarif.runs[0]?.results.map((r) => [r.ruleId, r.level])).toEqual([["VPCD009", "warning"]]);
  });
});
