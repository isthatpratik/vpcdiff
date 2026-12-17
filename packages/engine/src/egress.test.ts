// Paths to the internet (docs/semantics/egress.md, ADR 0013).
import { describe, expect, it } from "vitest";
import { analyze, type Path } from "./index.js";
import { ModelBuilder } from "./model.js";
import { parsePlan } from "./plan.js";
import { naclRule, network, plan, sgRule, type Res, type Values } from "./testkit.js";

const res = (type: string, name: string, after: Values | null, extra: Partial<Res> = {}): Res => ({ type, name, after, ...extra });
const sg = (egress: Values[], extra: Partial<Res> = {}) => res("aws_security_group", "app", { id: "sg-1", ingress: [], egress }, extra);
const out443 = [sgRule(443, 443, ["0.0.0.0/0"])];
const outbound = (resources: Res[]): Path[] => analyze(plan(resources), { egress: true }).paths.filter((p) => p.direction === "outbound");
const hops = (o: Path["after"]) => o.hops.map((h) => h.hop);
const one = (paths: Path[]): Path => {
  expect(paths).toHaveLength(1);
  return paths[0] as Path;
};

/** A private instance in subnet-2 (10.0.2.0/24) that routes 0.0.0.0/0 to a NAT gateway in the public subnet-1. */
function natNetwork(nat: Values = {}, extra: Res[] = []): Res[] {
  return network({ sg: sg(out443), instance: res("aws_instance", "app", { id: "i-1", subnet_id: "subnet-2", vpc_security_group_ids: ["sg-1"], associate_public_ip_address: false, network_interface: [] }) }, [
    res("aws_subnet", "b", { id: "subnet-2", vpc_id: "vpc-1", cidr_block: "10.0.2.0/24", map_public_ip_on_launch: false }),
    res("aws_eip", "nat", { id: "eipalloc-1", domain: "vpc" }),
    res("aws_nat_gateway", "main", { id: "nat-1", subnet_id: "subnet-1", allocation_id: "eipalloc-1", connectivity_type: "public", ...nat }),
    res("aws_route_table", "private", { id: "rtb-2", vpc_id: "vpc-1", route: [{ cidr_block: "0.0.0.0/0", nat_gateway_id: "nat-1" }] }),
    res("aws_route_table_association", "b", { id: "rtbassoc-2", subnet_id: "subnet-2", route_table_id: "rtb-2" }),
    ...extra,
  ]);
}

describe("paths to the internet", () => {
  it("are off unless asked for", () => {
    expect(analyze(plan(network({ sg: sg(out443) }))).paths.some((p) => p.direction === "outbound")).toBe(false);
  });

  it("allows a public instance out on its egress ports through the internet gateway", () => {
    const p = one(outbound(network({ sg: sg(out443) })));
    expect(p).toMatchObject({ id: "aws_instance.app->internet:tcp:443", from: "aws_instance.app", fromType: "aws_instance", to: "internet", toType: "internet", direction: "outbound", protocol: "tcp", ports: "443" });
    expect(p.after).toMatchObject({ verdict: "allowed", sources: ["internet"], reason: "" });
    expect(hops(p.after)).toEqual(["source-security-group", "source-nacl-outbound", "source-route", "public-ip", "source-nacl-inbound"]);
  });

  it("gives a TCP and a UDP path for an all-traffic rule", () => {
    const paths = outbound(network({ sg: sg([sgRule(0, 0, ["0.0.0.0/0"], "-1")]) }));
    expect(paths.map((p) => `${p.protocol}/${p.ports}`)).toEqual(["tcp/0-65535", "udp/0-65535"]);
  });

  it("reports only the destinations the egress rule names", () => {
    expect(one(outbound(network({ sg: sg([sgRule(443, 443, ["203.0.113.0/24"])]) }))).after.sources).toEqual(["203.0.113.0/24"]);
  });

  it("blocks an instance without a public address that routes to the internet gateway", () => {
    const p = one(outbound(network({ sg: sg(out443), instance: res("aws_instance", "app", { id: "i-1", subnet_id: "subnet-1", vpc_security_group_ids: ["sg-1"], associate_public_ip_address: false, network_interface: [] }) })));
    expect(p.after.verdict).toBe("blocked");
    expect(p.after.hops.at(-1)).toMatchObject({ hop: "public-ip", decision: "deny" });
  });

  it("blocks when the subnet's network ACL denies the request", () => {
    const acl = res("aws_network_acl", "a", { id: "acl-2", vpc_id: "vpc-1", subnet_ids: ["subnet-1"], ingress: [naclRule(100, "allow", "-1", 0, 0)], egress: [naclRule(100, "deny", "tcp", 443, 443), naclRule(200, "allow", "-1", 0, 0)] });
    const p = one(outbound(network({ sg: sg(out443) }, [acl])));
    expect(p.after.verdict).toBe("blocked");
    expect(p.after.hops.at(-1)).toMatchObject({ hop: "source-nacl-outbound", decision: "deny" });
  });

  it("marks a new egress rule as an added path", () => {
    const p = one(outbound(network({ sg: sg(out443, { before: { id: "sg-1", ingress: [], egress: [] } }) })));
    expect(p.change).toBe("added");
    expect(p.before.verdict).toBe("blocked");
  });

  it("allows a private instance out through a public NAT gateway", () => {
    const p = one(outbound(natNetwork()));
    expect(p.after).toMatchObject({ verdict: "allowed", sources: ["internet"] });
    expect(hops(p.after)).toEqual(["source-security-group", "source-nacl-outbound", "source-route", "nat-gateway", "source-nacl-inbound"]);
    expect(p.after.hops.find((h) => h.hop === "nat-gateway")?.resource).toBe("aws_nat_gateway.main");
  });

  it("blocks a private NAT gateway, whose traffic the internet gateway drops", () => {
    const p = one(outbound(natNetwork({ connectivity_type: "private", allocation_id: null })));
    expect(p.after.verdict).toBe("blocked");
    expect(p.after.reason).toContain("private");
  });

  it("is unknown for a regional NAT gateway", () => {
    expect(one(outbound(natNetwork({ availability_mode: "regional", subnet_id: null }))).after.verdict).toBe("unknown");
  });

  it("blocks when the NAT gateway's subnet ACL denies the response", () => {
    const acl = res("aws_network_acl", "pub", { id: "acl-2", vpc_id: "vpc-1", subnet_ids: ["subnet-1"], ingress: [naclRule(100, "allow", "-1", 0, 0, "10.0.0.0/16")], egress: [naclRule(100, "allow", "-1", 0, 0)] });
    const p = one(outbound(natNetwork({}, [acl])));
    expect(p.after.verdict).toBe("blocked");
    expect(p.after.hops.at(-1)).toMatchObject({ hop: "nat-gateway", decision: "deny" });
  });

  it("is unknown when the route goes to a transit gateway", () => {
    const rt = res("aws_route_table", "a", { id: "rtb-1", vpc_id: "vpc-1", route: [{ cidr_block: "0.0.0.0/0", transit_gateway_id: "tgw-1" }] });
    const p = one(outbound(network({ sg: sg(out443), rt })));
    expect(p.after.verdict).toBe("unknown");
    expect(p.after.reason).toContain("transit gateway");
  });

  it("does not check load balancers", () => {
    const lb = res("aws_lb", "web", { id: "arn:lb", arn: "arn:lb", internal: false, load_balancer_type: "application", subnets: ["subnet-1"], subnet_mapping: [], security_groups: ["sg-1"] });
    expect(outbound(network({ sg: sg(out443), instance: null }, [lb]))).toEqual([]);
  });

  it("does not read NAT gateways when egress is off", () => {
    const eps = new ModelBuilder(parsePlan(plan(natNetwork())).after).endpoints();
    expect(eps.every((e) => e.nats === undefined)).toBe(true);
    expect(new ModelBuilder(parsePlan(plan(natNetwork())).after, { egress: true }).endpoints().every((e) => e.nats?.size === 1)).toBe(true);
  });

  it("is unknown, not blocked, when the route goes to a peering connection", () => {
    const rt = res("aws_route_table", "a", { id: "rtb-1", vpc_id: "vpc-1", route: [{ cidr_block: "0.0.0.0/0", vpc_peering_connection_id: "pcx-1" }] });
    const p = one(outbound(network({ sg: sg(out443), rt })));
    expect(p.after.verdict).toBe("unknown");
    expect(p.after.reason).toContain("peering");
  });

  it("is unknown when the NAT subnet's ACL allows the response on only some ephemeral ports", () => {
    const acl = res("aws_network_acl", "pub", { id: "acl-2", vpc_id: "vpc-1", subnet_ids: ["subnet-1"], ingress: [naclRule(100, "allow", "-1", 0, 0, "10.0.0.0/16"), naclRule(200, "allow", "tcp", 1024, 32767)], egress: [naclRule(100, "allow", "-1", 0, 0)] });
    expect(one(outbound(natNetwork({}, [acl]))).after.verdict).toBe("unknown");
  });

  it("cuts ports at the NAT subnet's inbound rules", () => {
    const acl = res("aws_network_acl", "pub", { id: "acl-2", vpc_id: "vpc-1", subnet_ids: ["subnet-1"], ingress: [naclRule(100, "allow", "tcp", 443, 443, "10.0.2.0/24"), naclRule(200, "allow", "tcp", 1024, 65535)], egress: [naclRule(100, "allow", "-1", 0, 0)] });
    const resources = natNetwork({}, [acl]).map((r) => (r.type === "aws_security_group" ? sg([sgRule(0, 65535, ["0.0.0.0/0"])]) : r));
    const allowed = outbound(resources).filter((p) => p.after.verdict === "allowed");
    // 443 by rule 100; 1024-65535 because rule 200 also covers the source subnet.
    expect(allowed.map((p) => `${p.protocol}/${p.ports}`)).toEqual(["tcp/443", "tcp/1024-65535"]);
  });

  it("is unknown for a private NAT gateway that routes to a transit gateway", () => {
    const pub = res("aws_route_table", "a", { id: "rtb-1", vpc_id: "vpc-1", route: [{ cidr_block: "0.0.0.0/0", transit_gateway_id: "tgw-1" }] });
    const resources = natNetwork({ connectivity_type: "private", allocation_id: null }).map((r) => (r.type === "aws_route_table" && r.name === "a" ? pub : r));
    expect(one(outbound(resources)).after.verdict).toBe("unknown");
  });

  it("names the undecided route in the reason when no branch is allowed", () => {
    const rt = res("aws_route_table", "a", { id: "rtb-1", vpc_id: "vpc-1", route: [{ cidr_block: "0.0.0.0/0", gateway_id: "igw-1" }, { cidr_block: "52.0.0.0/8", transit_gateway_id: "tgw-1" }] });
    const p = one(outbound(network({ sg: sg(out443), rt, instance: res("aws_instance", "app", { id: "i-1", subnet_id: "subnet-1", vpc_security_group_ids: ["sg-1"], associate_public_ip_address: false, network_interface: [] }) })));
    expect(p.after.verdict).toBe("unknown");
    expect(p.after.reason).toContain("transit gateway");
  });

  it("says a regional NAT gateway is regional", () => {
    expect(one(outbound(natNetwork({ availability_mode: "regional", subnet_id: null, allocation_id: null }))).after.reason).toContain("regional");
  });
});
