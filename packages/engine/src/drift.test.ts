// Paths changed outside Terraform (issue #194, ADR 0014, docs/semantics/drift.md).
// `resource_drift` holds each resource as Terraform saved it (`before`) and as refresh
// found it (`after`). A path gets `drift` when the saved state decides it differently.
import { describe, expect, it } from "vitest";
import { analyze, toJson } from "./index.js";
import { network, plan, sgRule, type Res } from "./testkit.js";

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const open = (...ports: number[]) => ports.map((p) => sgRule(p, p, ["0.0.0.0/0"]));
const sg = (before: number[], after: number[]): Res => ({ type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: open(...before) }, after: { id: "sg-1", ingress: open(...after) } });
const drifted = (resources: Res[], drift: Obj[]): Obj => ({ ...(plan(resources) as Obj), resource_drift: drift });
const sgDrift = (saved: number[] | null, refreshed: number[] | null): Obj => ({ address: "aws_security_group.app", mode: "managed", type: "aws_security_group", name: "app", change: { actions: ["update"], before: saved && { id: "sg-1", ingress: open(...saved) }, after: refreshed && { id: "sg-1", ingress: open(...refreshed) } } });
const path = (p: Obj, ports: string) => analyze(p).paths.find((x) => x.protocol === "tcp" && x.ports === ports);

describe("paths changed outside Terraform", () => {
  it("marks a path that was opened outside Terraform and that the plan closes", () => {
    // Saved: 443. Someone opened 22 in the console. The plan goes back to 443 only.
    const p = drifted(network({ sg: sg([443, 22], [443]) }), [sgDrift([443], [443, 22])]);
    const ssh = path(p, "22");
    expect(ssh?.change).toBe("removed");
    expect(ssh?.drift).toEqual({ verdict: "blocked", sources: [] });
    expect(path(p, "443")?.drift).toBeUndefined();
  });

  it("marks a path that was closed outside Terraform and that the plan opens again", () => {
    const p = drifted(network({ sg: sg([], [443]) }), [sgDrift([443], [])]);
    const https = path(p, "443");
    expect(https?.change).toBe("added");
    expect(https?.drift).toEqual({ verdict: "allowed", sources: ["internet"] });
  });

  it("marks a path to a resource that was deleted outside Terraform and that the plan creates again", () => {
    const base = network({ instance: { type: "aws_instance", name: "app", before: null, after: { id: null, subnet_id: "subnet-1", vpc_security_group_ids: ["sg-1"], associate_public_ip_address: true, network_interface: [] }, unknown: { id: true } } });
    const saved = { id: "i-1", subnet_id: "subnet-1", vpc_security_group_ids: ["sg-1"], associate_public_ip_address: true, network_interface: [] };
    const p = drifted(base, [{ address: "aws_instance.app", mode: "managed", type: "aws_instance", name: "app", change: { actions: ["delete"], before: saved, after: null } }]);
    const https = path(p, "443");
    expect(https?.change).toBe("added");
    expect(https?.before.verdict).toBe("absent");
    expect(https?.drift?.verdict).toBe("allowed");
  });

  it("adds nothing for drift that does not change a path", () => {
    const resources = network({ sg: sg([443], [443]) });
    const tags = { address: "aws_security_group.app", mode: "managed", type: "aws_security_group", name: "app", change: { actions: ["update"], before: { id: "sg-1", ingress: open(443), tags: { a: "1" } }, after: { id: "sg-1", ingress: open(443), tags: { a: "2" } } } };
    expect(toJson(analyze(drifted(resources, [tags])))).toBe(toJson(analyze(plan(resources))));
  });

  it("gives the same bytes for a plan without resource_drift or with an empty list", () => {
    const resources = network({ sg: sg([443, 22], [443]) });
    expect(toJson(analyze(drifted(resources, [])))).toBe(toJson(analyze(plan(resources))));
  });

  it("splits ports where only the saved state differs", () => {
    // Saved: 8000-8100. Refreshed and planned: 8000-8200. Only 8101-8200 was opened outside Terraform.
    const range = (lo: number, hi: number) => [sgRule(lo, hi, ["0.0.0.0/0"])];
    const g: Res = { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: range(8000, 8200) }, after: { id: "sg-1", ingress: range(8000, 8200) } };
    const d = { address: "aws_security_group.app", mode: "managed", type: "aws_security_group", name: "app", change: { actions: ["update"], before: { id: "sg-1", ingress: range(8000, 8100) }, after: { id: "sg-1", ingress: range(8000, 8200) } } };
    const paths = analyze(drifted(network({ sg: g }), [d])).paths.filter((x) => x.protocol === "tcp");
    expect(paths.map((x) => `${x.ports}:${x.change}:${x.drift?.verdict ?? "-"}`)).toEqual(["8000-8100:unchanged:-", "8101-8200:unchanged:blocked"]);
  });
});

// Inputs from the review of #196.
describe("drift that changes no path", () => {
  it("keeps the same bytes when the saved state has an extra rule that decides nothing differently", () => {
    const range = [sgRule(8000, 8200, ["0.0.0.0/0"])];
    const resources = network({ sg: { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: range }, after: { id: "sg-1", ingress: [] } } });
    const d = { address: "aws_security_group.app", mode: "managed", type: "aws_security_group", name: "app", change: { actions: ["update"], before: { id: "sg-1", ingress: [...range, sgRule(8150, 8150, ["10.0.0.0/8"])] }, after: { id: "sg-1", ingress: range } } };
    expect(toJson(analyze(drifted(resources, [d])))).toBe(toJson(analyze(plan(resources))));
  });

  it("keeps a deposed object at the same address in the saved model", () => {
    const p = plan(network()) as Obj;
    p.resource_changes.push({ address: "aws_security_group.app", mode: "managed", type: "aws_security_group", name: "app", deposed: "00000001", change: { actions: ["delete"], before: { id: "sg-old", ingress: open(22) }, after: null, after_unknown: {} } });
    const tags = { address: "aws_vpc.main", mode: "managed", type: "aws_vpc", name: "main", change: { actions: ["update"], before: { id: "vpc-1", cidr_block: "10.0.0.0/16", default_network_acl_id: "acl-1", tags: { a: "1" } }, after: { id: "vpc-1", cidr_block: "10.0.0.0/16", default_network_acl_id: "acl-1" } } };
    expect(toJson(analyze({ ...p, resource_drift: [tags] }))).toBe(toJson(analyze(p)));
  });
});

describe("drift and the port-check budget", () => {
  it("needs no more port checks for drift that changes nothing", () => {
    const resources = network({ sg: { type: "aws_security_group", name: "app", before: { id: "sg-1", ingress: open(22, 80, 443) }, after: { id: "sg-1", ingress: open(22, 80, 443) } } });
    const tags = { address: "aws_vpc.main", mode: "managed", type: "aws_vpc", name: "main", change: { actions: ["update"], before: { id: "vpc-1", cidr_block: "10.0.0.0/16", default_network_acl_id: "acl-1", tags: { a: "1" } }, after: { id: "vpc-1", cidr_block: "10.0.0.0/16", default_network_acl_id: "acl-1" } } };
    const least = (p: unknown) => [1, 2, 3, 4, 5, 6, 7, 8].find((k) => { try { analyze(p, { maxSegments: k }); return true; } catch { return false; } });
    expect(least(drifted(resources, [tags]))).toBe(least(plan(resources)));
  });
});
