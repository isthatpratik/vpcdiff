import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "@vpcdiff/engine";
import { describe, expect, it } from "vitest";
import { network, plan, sgRule } from "../../engine/src/testkit.ts";
import { exitCode, failingPaths, renderMarkdown, shouldFail } from "./render.ts";

// One port-22 rule that changes its source: both sides allow the path, so the path is "changed".
const widen = (from: string, to: string) =>
  analyze(plan(network({ sg: { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: [sgRule(22, 22, [from])] }, after: { id: "sg-1", ingress: [sgRule(22, 22, [to])] } } })));

describe("the default gate and a widened exposure", () => {
  it("fails on added when a rule goes from one host to the whole internet", () => {
    const r = widen("203.0.113.5/32", "0.0.0.0/0");
    expect(r.summary).toMatchObject({ added: 0, changed: 1 });
    expect(shouldFail(r, "added")).toBe(true);
  });

  it("fails on added when the allowed range moves to addresses that were closed", () => {
    expect(shouldFail(widen("203.0.113.5/32", "198.51.100.0/24"), "added")).toBe(true);
  });

  it("does not fail on added when the exposure narrows", () => {
    expect(shouldFail(widen("0.0.0.0/0", "203.0.113.5/32"), "added")).toBe(false);
    expect(shouldFail(widen("203.0.113.0/24", "203.0.113.5/32"), "added")).toBe(false);
    // A narrowing is still a change for the stricter levels.
    expect(shouldFail(widen("0.0.0.0/0", "203.0.113.5/32"), "changed")).toBe(true);
  });

  it("fails on added when the plan adds sources that no hop could decide", () => {
    // The sources are the same, but the after side has new undecided sources (for example a
    // prefix list that cannot be expanded): that may be a widening, so the gate fails closed.
    const narrowing = widen("0.0.0.0/0", "203.0.113.5/32");
    const path = narrowing.paths[0];
    if (!path) throw new Error("expected one path");
    expect(shouldFail(narrowing, "added")).toBe(false);
    path.after.reason = "sources in aws_security_group.app: prefix list pl-1 is not in this plan";
    expect(shouldFail(narrowing, "added")).toBe(true);
    // The same undecided sources before and after are not new.
    path.before.reason = path.after.reason;
    expect(shouldFail(narrowing, "added")).toBe(false);
  });

  // A rule whose source is a value Terraform learns only at apply time (an unknown element in cidr_blocks).
  const unknownRule = { ...sgRule(22, 22, []), cidr_blocks: [null] };
  const unknownSource = { ingress: [{ cidr_blocks: [true] }] };

  it("fails on added when an open path becomes unknown, because it may have widened", () => {
    const r = analyze(plan(network({ sg: { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: [sgRule(22, 22, ["203.0.113.5/32"])] }, after: { id: "sg-1", ingress: [unknownRule] }, unknown: unknownSource } })));
    expect(r.paths.some((p) => p.change === "unknown" && p.before.verdict === "allowed" && p.after.verdict === "unknown")).toBe(true);
    expect(shouldFail(r, "added")).toBe(true);
    expect(shouldFail(r, "never")).toBe(false);
  });

  it("does not fail on added for a new resource whose paths are unknown", () => {
    const r = analyze(plan(network({ sg: { type: "aws_security_group", name: "app", after: { id: "sg-1", ingress: [unknownRule] }, unknown: unknownSource } })));
    expect(r.paths.length).toBeGreaterThan(0);
    expect(r.paths.every((p) => p.change === "unknown" && p.before.verdict !== "allowed")).toBe(true);
    expect(shouldFail(r, "added")).toBe(false);
    expect(shouldFail(r, "unknown")).toBe(true);
  });

  it("counts a widened path once at changed", () => {
    expect(shouldFail(widen("203.0.113.5/32", "0.0.0.0/0"), "changed")).toBe(true);
  });
});


describe("paths inside the VPC", () => {
  const load = (n: string) => analyze(JSON.parse(readFileSync(join(import.meta.dirname, "../../../fixtures", n, "plan.json"), "utf8")) as unknown);

  it("fails on added only for a new exposure to the internet", () => {
    expect(shouldFail(load("sg-ref-opened"), "added")).toBe(false);
    expect(shouldFail(load("sg-ref-opened"), "changed")).toBe(true);
    expect(shouldFail(load("sg-ref-cut"), "added")).toBe(false);
    expect(shouldFail(load("sg-ref-cut"), "changed")).toBe(true);
    expect(shouldFail(load("sg-5432-opened"), "added")).toBe(true);
  });

  it("names the source in the Markdown table", () => {
    expect(renderMarkdown(load("sg-ref-cut"), { all: false })).toContain("| 🟢 removed | `aws_instance.app` → `aws_instance.db` | tcp/5432 |");
  });
});

describe("exit codes for decided and undecided failures", () => {
  const unknownRule = { ...sgRule(22, 22, []), cidr_blocks: [null] };
  const unknownSource = { ingress: [{ cidr_blocks: [true] }] };

  it("is 1 when a decided path fails the gate", () => {
    expect(exitCode(widen("203.0.113.5/32", "0.0.0.0/0"), "added")).toBe(1);
  });

  it("is 3 when only paths the engine cannot decide fail the gate", () => {
    const opened = analyze(plan(network({ sg: { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: [sgRule(22, 22, ["203.0.113.5/32"])] }, after: { id: "sg-1", ingress: [unknownRule] }, unknown: unknownSource } })));
    expect(exitCode(opened, "added")).toBe(3);
    const fresh = analyze(plan(network({ sg: { type: "aws_security_group", name: "app", after: { id: "sg-1", ingress: [unknownRule] }, unknown: unknownSource } })));
    expect(exitCode(fresh, "added")).toBe(0);
    expect(exitCode(fresh, "unknown")).toBe(3);
  });

  it("is 0 when nothing fails, and never with --fail-on never", () => {
    expect(exitCode(widen("0.0.0.0/0", "203.0.113.5/32"), "added")).toBe(0);
    expect(exitCode(widen("203.0.113.5/32", "0.0.0.0/0"), "never")).toBe(0);
  });

  it("lists the failing paths that shouldFail counts", () => {
    const r = widen("203.0.113.5/32", "0.0.0.0/0");
    expect(failingPaths(r, "added").map((p) => p.id)).toEqual(r.paths.map((p) => p.id));
    expect(failingPaths(r, "never")).toEqual([]);
  });
});
