import { describe, expect, it } from "vitest";
import { analyze, transportWeakened } from "./index.js";
import { network, only, plan, sgRule, type Res, type Values } from "./testkit.js";

// A public Application Load Balancer in two public subnets, with a security group open on 443.
const res = (type: string, name: string, after: Values | null, extra: Partial<Res> = {}): Res => ({ type, name, after, ...extra });
const subnet2 = res("aws_subnet", "b", { id: "subnet-2", vpc_id: "vpc-1", cidr_block: "10.0.2.0/24", map_public_ip_on_launch: false });
const assoc2 = res("aws_route_table_association", "b", { id: "rtbassoc-2", subnet_id: "subnet-2", route_table_id: "rtb-1" });
const lb = res("aws_lb", "web", { id: "arn:lb", arn: "arn:lb", internal: false, load_balancer_type: "application", subnets: ["subnet-1", "subnet-2"], subnet_mapping: [], security_groups: ["sg-1"] });
const sg = res("aws_security_group", "app", { id: "sg-1", ingress: [sgRule(443, 443, ["0.0.0.0/0"])] });
const listener = (over: Values = {}, extra: Partial<Res> = {}) => res("aws_lb_listener", "https", { id: "arn:l", load_balancer_arn: "arn:lb", port: 443, protocol: "HTTPS", ssl_policy: "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09", ...over }, extra);
const pathWith = (...extra: Res[]) => only(analyze(plan(network({ instance: null, sg }, [subnet2, assoc2, lb, ...extra]))).paths);

describe("transport on load balancer paths", () => {
  it("reports hybrid post-quantum key exchange for a policy with PQ in its name", () => {
    const p = pathWith(listener());
    expect(p.after.verdict).toBe("allowed");
    expect(p.transport?.after).toMatchObject({ listener: "aws_lb_listener.https", protocol: "HTTPS", policy: "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09", keyExchange: "hybrid-pq" });
    expect(p.transport?.after?.doc).toMatch(/^https:\/\/docs\.aws\.amazon\.com\/elasticloadbalancing\/latest\/application\//);
  });

  it("reports classical key exchange for other policies, and for no policy (the API default)", () => {
    expect(pathWith(listener({ ssl_policy: "ELBSecurityPolicy-TLS13-1-2-Res-2021-06" })).transport?.after?.keyExchange).toBe("classical");
    const unset = pathWith(listener({ ssl_policy: null }, { unknown: { ssl_policy: true } })).transport?.after;
    expect(unset).toMatchObject({ keyExchange: "classical", policy: "ELBSecurityPolicy-2016-08" });
    expect(unset?.reason).toContain("sets no ssl_policy");
  });

  it("is unknown when a configured policy is known only after apply", () => {
    const t = pathWith(listener({ ssl_policy: null }, { unknown: { ssl_policy: true }, config: { ssl_policy: ["var.policy"] } })).transport?.after;
    expect(t?.keyExchange).toBe("unknown");
  });

  it("says HTTP is not encrypted and TCP is not terminated", () => {
    const http = res("aws_security_group", "app", { id: "sg-1", ingress: [sgRule(80, 80, ["0.0.0.0/0"])] });
    const p = only(analyze(plan(network({ instance: null, sg: http }, [subnet2, assoc2, lb, listener({ port: 80, protocol: "HTTP", ssl_policy: "" })]))).paths);
    expect(p.transport?.after?.keyExchange).toBe("none");
    expect(pathWith(listener({ protocol: "TCP", ssl_policy: "" })).transport?.after?.keyExchange).toBe("not-terminated");
  });

  it("has no transport when no listener serves the port, or for other targets", () => {
    expect(pathWith(listener({ port: 8443 })).transport).toBeUndefined();
    expect(pathWith().transport).toBeUndefined();
    expect(only(analyze(plan(network())).paths).transport).toBeUndefined();
  });

  it("shows a weakening when the plan moves from a PQ policy to a classical one, without changing the verdict", () => {
    const p = pathWith(res("aws_lb_listener", "https", { id: "arn:l", load_balancer_arn: "arn:lb", port: 443, protocol: "HTTPS", ssl_policy: "ELBSecurityPolicy-2016-08" }, { before: { id: "arn:l", load_balancer_arn: "arn:lb", port: 443, protocol: "HTTPS", ssl_policy: "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09" } }));
    expect(p.change).toBe("unchanged");
    expect(p.transport?.before?.keyExchange).toBe("hybrid-pq");
    expect(p.transport?.after?.keyExchange).toBe("classical");
    expect(transportWeakened(p)).toBe(true);
    expect(transportWeakened({ transport: { before: p.transport?.after, after: p.transport?.before } as never })).toBe(false);
  });

  it("links a listener by reference when the ARN is unknown", () => {
    const lbUnknown = res("aws_lb", "web", { internal: false, load_balancer_type: "application", subnets: ["subnet-1", "subnet-2"], subnet_mapping: [], security_groups: ["sg-1"] }, { unknown: { arn: true, id: true } });
    const l = listener({ load_balancer_arn: null }, { unknown: { load_balancer_arn: true }, config: { load_balancer_arn: ["aws_lb.web"] } });
    const p = only(analyze(plan(network({ instance: null, sg }, [subnet2, assoc2, lbUnknown, l]))).paths);
    expect(p.transport?.after?.keyExchange).toBe("hybrid-pq");
  });

  it("links a listener to a load balancer inside a keyed module by reference", () => {
    const mod: [string, string] = ["net", '["a"]'];
    const lbMod = res("aws_lb", "web", { internal: false, load_balancer_type: "application", subnets: ["subnet-1", "subnet-2"], subnet_mapping: [], security_groups: ["sg-1"] }, { unknown: { arn: true, id: true }, module: mod });
    const l = listener({ load_balancer_arn: null }, { unknown: { load_balancer_arn: true }, config: { load_balancer_arn: ["aws_lb.web"] }, module: mod });
    const p = only(analyze(plan(network({ instance: null, sg }, [subnet2, assoc2, lbMod, l]))).paths);
    expect(p.to).toBe('module.net["a"].aws_lb.web');
    expect(p.transport?.after).toMatchObject({ listener: 'module.net["a"].aws_lb_listener.https', keyExchange: "hybrid-pq" });
  });

  it("is unknown, not absent, when a listener's load balancer or port is unknown", () => {
    const unlinked = listener({ load_balancer_arn: null }, { unknown: { load_balancer_arn: true }, config: { load_balancer_arn: ["var.lb"] } });
    const a = pathWith(unlinked).transport?.after;
    expect(a?.keyExchange).toBe("unknown");
    expect(a?.reason).toContain("load balancer of this listener is unknown");
    const port = pathWith(listener({ port: null }, { unknown: { port: true }, config: { port: ["var.port"] } })).transport?.after;
    expect(port?.keyExchange).toBe("unknown");
  });
});
