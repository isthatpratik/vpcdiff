import { analyze, ENGINE_VERSION } from "@vpcdiff/engine";
import { planMarkdown, planVerdict } from "@vpcdiff/engine/explain";
import { describe, expect, it } from "vitest";
import { network, plan, sgRule } from "../../engine/src/testkit.ts";
import { failingPaths, renderMarkdown, renderText } from "./render.ts";
import { renderSarif } from "./sarif.ts";

// Port 22 was opened in the console; the plan removes it (docs/semantics/drift.md, ADR 0014).
const open = (...ports: number[]) => ports.map((p) => sgRule(p, p, ["0.0.0.0/0"]));
const sg = { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: open(443, 22) }, after: { id: "sg-1", ingress: open(443) } };
const drift = { address: "aws_security_group.app", mode: "managed", type: "aws_security_group", name: "app", change: { actions: ["update"], before: { id: "sg-1", ingress: open(443) }, after: { id: "sg-1", ingress: open(443, 22) } } };
const result = () => analyze({ ...(plan(network({ sg })) as object), resource_drift: [drift] });

describe("paths changed outside Terraform in reports", () => {
  it("warn that the plan closes a path opened outside Terraform", () => {
    const text = renderText(result(), { all: false });
    expect(text).toContain("REMOVED   internet -> aws_instance.app  tcp/22");
    expect(text).toContain("changed outside Terraform: This path was opened outside Terraform");
    expect(text).toContain("1 opened outside Terraform and closed by this plan");
    expect(renderMarkdown(result(), { all: false })).toContain("> ⚠️ `aws_instance.app` tcp/22: This path was opened outside Terraform");
    expect(planVerdict(result())).toMatchObject({ title: "Review before merge", detail: "1 path opened outside Terraform closes" });
    expect(planMarkdown("plan.json", result())).toContain("**Changed outside Terraform:**");
  });

  it("do not change the gate", () => {
    expect(failingPaths(result(), "added")).toEqual([]);
  });

  it("are VPCD010 in SARIF, beside the closed path", () => {
    const sarif = JSON.parse(renderSarif(result(), { version: ENGINE_VERSION, planUri: "plan.json" })) as { runs: { results: { ruleId: string; level: string }[] }[] };
    expect(sarif.runs[0]?.results.map((r) => [r.ruleId, r.level])).toEqual([["VPCD005", "note"], ["VPCD010", "warning"]]);
  });
});
