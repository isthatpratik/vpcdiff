// A VPC from linked resources (issue #192). In a create-only plan, a module can set
// `vpc_id` through a local (`local.vpc_id` in terraform-aws-modules/vpc), and the plan
// holds no locals. AWS requires some linked resources to be in the same VPC, so the
// engine infers the VPC from a linked resource whose VPC is known. Spec:
// docs/semantics/terraform-plan-json.md, "A VPC from linked resources".
import { describe, expect, it } from "vitest";
import { analyze } from "./index.js";
import { network, plan, sgRule, type Res } from "./testkit.js";

const LOCAL = ["local.vpc_id"];

/** A public instance where every resource is created and every `vpc_id` comes from a local, except where `over` says. */
function created(over: Partial<Record<"vpc" | "igw" | "subnet" | "rt" | "assoc" | "sg" | "instance", Res | null>> = {}, extra: Res[] = []): Res[] {
  const base: Record<string, Res> = {
    vpc: { type: "aws_vpc", name: "main", before: null, after: { id: null, cidr_block: "10.0.0.0/16", default_network_acl_id: null }, unknown: { id: true, default_network_acl_id: true } },
    igw: { type: "aws_internet_gateway", name: "main", before: null, after: { id: null, vpc_id: null }, unknown: { id: true, vpc_id: true }, config: { vpc_id: LOCAL } },
    subnet: { type: "aws_subnet", name: "a", before: null, after: { id: null, vpc_id: null, cidr_block: "10.0.1.0/24", map_public_ip_on_launch: false }, unknown: { id: true, vpc_id: true }, config: { vpc_id: LOCAL } },
    rt: { type: "aws_route_table", name: "a", before: null, after: { id: null, vpc_id: null, route: [{ cidr_block: "0.0.0.0/0", gateway_id: null }] }, unknown: { id: true, vpc_id: true, route: [{ gateway_id: true }] }, config: { vpc_id: LOCAL, route: ["aws_internet_gateway.main"] } },
    assoc: { type: "aws_route_table_association", name: "a", before: null, after: { id: null, subnet_id: null, route_table_id: null }, unknown: { id: true, subnet_id: true, route_table_id: true }, config: { subnet_id: ["aws_subnet.a"], route_table_id: ["aws_route_table.a"] } },
    sg: { type: "aws_security_group", name: "app", before: null, after: { id: null, vpc_id: null, ingress: [sgRule(443, 443, ["0.0.0.0/0"])] }, unknown: { id: true, vpc_id: true }, config: { vpc_id: ["aws_vpc.main"] } },
    instance: { type: "aws_instance", name: "app", before: null, after: { id: null, subnet_id: null, vpc_security_group_ids: [null], associate_public_ip_address: true, network_interface: [] }, unknown: { id: true, subnet_id: true, vpc_security_group_ids: [true] }, config: { subnet_id: ["aws_subnet.a"], vpc_security_group_ids: ["aws_security_group.app"] } },
  };
  const out: Res[] = [];
  for (const [k, v] of Object.entries(base)) {
    const o = over[k as keyof typeof over];
    if (o !== null) out.push(o ?? v);
  }
  return [...out, ...extra];
}

const withConfig = (r: Res, config: Record<string, string[]>): Res => ({ ...r, config: { ...r.config, ...config } });
const base = created();
const get = (name: "vpc" | "igw" | "subnet" | "rt" | "assoc" | "sg" | "instance"): Res => base[["vpc", "igw", "subnet", "rt", "assoc", "sg", "instance"].indexOf(name)] as Res;
const tcp = (resources: Res[]) => analyze(plan(resources)).paths.find((p) => p.protocol === "tcp")?.after;

describe("a VPC from linked resources", () => {
  it("places a subnet in the VPC of the instance's security group, then decides the path", () => {
    const after = tcp(created());
    expect(after?.verdict).toBe("allowed");
    expect(after?.hops.map((h) => h.hop)).toContain("internet-gateway");
  });

  it("decides through a route table whose own vpc_id is known, with an aws_route to the gateway", () => {
    const rt = withConfig({ ...get("rt"), after: { id: null, vpc_id: null, route: [] }, unknown: { id: true, vpc_id: true } }, { vpc_id: ["aws_vpc.main"], route: [] });
    const route: Res = { type: "aws_route", name: "out", before: null, after: { id: null, route_table_id: null, gateway_id: null, destination_cidr_block: "0.0.0.0/0" }, unknown: { id: true, route_table_id: true, gateway_id: true }, config: { route_table_id: ["aws_route_table.a"], gateway_id: ["aws_internet_gateway.main"] } };
    const sg = withConfig(get("sg"), { vpc_id: LOCAL });
    expect(tcp(created({ rt, sg }, [route]))?.verdict).toBe("allowed");
  });

  it("stays unknown when no linked resource has a known VPC", () => {
    const after = tcp(created({ sg: withConfig(get("sg"), { vpc_id: LOCAL }) }));
    expect(after?.verdict).toBe("unknown");
    expect(after?.reason).toContain("vpc_id uses values that are unknown until apply");
  });

  it("does not use an existing security group: it can be associated with other VPCs outside the plan", () => {
    const sg: Res = { type: "aws_security_group", name: "app", before: { id: "sg-1", vpc_id: "vpc-9", ingress: [sgRule(443, 443, ["0.0.0.0/0"])] }, after: { id: "sg-1", vpc_id: "vpc-9", ingress: [sgRule(443, 443, ["0.0.0.0/0"])] } };
    const instance = withConfig(get("instance"), { vpc_security_group_ids: [] });
    const after = tcp(created({ sg, instance: { ...instance, after: { ...instance.after, vpc_security_group_ids: ["sg-1"] }, unknown: { id: true, subnet_id: true } } }));
    expect(after?.verdict).toBe("unknown");
  });

  it("does not use a security group that the plan associates with another VPC", () => {
    const assoc: Res = { type: "aws_vpc_security_group_vpc_association", name: "x", before: null, after: { id: null, security_group_id: null, vpc_id: "vpc-9" }, unknown: { id: true, security_group_id: true }, config: { security_group_id: ["aws_security_group.app"] } };
    expect(tcp(created({}, [assoc]))?.verdict).toBe("unknown");
  });

  it("is unknown when linked resources name two VPCs, because the plan cannot apply", () => {
    const other: Res = { type: "aws_vpc", name: "other", before: null, after: { id: null, cidr_block: "10.1.0.0/16" }, unknown: { id: true } };
    const rt = withConfig(get("rt"), { vpc_id: ["aws_vpc.other"] });
    const after = tcp(created({ rt }, [other]));
    expect(after?.verdict).toBe("unknown");
    expect(after?.reason).toContain("in different VPCs");
  });

  it("does not change a plan where vpc_id is known", () => {
    const sg = withConfig(get("sg"), { vpc_id: LOCAL });
    const subnet = withConfig(get("subnet"), { vpc_id: ["aws_vpc.main"] });
    const igw = withConfig(get("igw"), { vpc_id: ["aws_vpc.main"] });
    expect(tcp(created({ sg, subnet, igw }))?.verdict).toBe("allowed");
  });
});

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const entry = (p: Obj, address: string): Obj => (p.configuration.root_module.resources as Obj[]).find((r) => r.address === address) as Obj;

describe("selectors", () => {
  // The standard network, with the association's route_table_id chosen by an expression.
  function selected(variables: Obj | undefined): Obj {
    const assoc: Res = { type: "aws_route_table_association", name: "a", after: { id: "rtbassoc-1", subnet_id: "subnet-1", route_table_id: null }, unknown: { route_table_id: true } };
    const p = plan(network({ assoc })) as Obj;
    entry(p, "aws_route_table_association.a").expressions = { route_table_id: { references: ["aws_route_table.a.id", "aws_route_table.a", "var.multiple", "count.index"] } };
    if (variables) p.variables = variables;
    return p;
  }

  it("treats count.index and a boolean variable as a choice among the named resources", () => {
    expect(tcp443(selected({ multiple: { value: false } }))).toBe("allowed");
  });

  it("stays unknown when the variable is a string, which could be the ID itself", () => {
    expect(tcp443(selected({ multiple: { value: "rtb-9" } }))).toBe("unknown");
  });

  it("stays unknown when the variable's value is not in the plan", () => {
    expect(tcp443(selected(undefined))).toBe("unknown");
  });
});

describe("the bare resource beside an indexed reference", () => {
  it("links a rule to aws_security_group.app[0] when Terraform also lists aws_security_group.app", () => {
    const sg: Res = { type: "aws_security_group", name: "app[0]", after: { id: "sg-1", ingress: [] } };
    const rule: Res = { type: "aws_vpc_security_group_ingress_rule", name: "https", before: null, after: { id: null, security_group_id: null, cidr_ipv4: "0.0.0.0/0", from_port: 443, to_port: 443, ip_protocol: "tcp" }, unknown: { id: true, security_group_id: true } };
    const p = plan(network({ sg }, [rule])) as Obj;
    entry(p, "aws_security_group.app[0]").address = "aws_security_group.app";
    entry(p, "aws_vpc_security_group_ingress_rule.https").expressions = { security_group_id: { references: ["aws_security_group.app[0].id", "aws_security_group.app[0]", "aws_security_group.app"] } };
    expect(tcp443(p)).toBe("allowed");
  });
});

function tcp443(p: unknown): string | undefined {
  return analyze(p).paths.find((x) => x.protocol === "tcp" && x.ports === "443")?.after.verdict;
}

// Inputs from the review of #193: each gave a wrong `allowed` (or a wrong VPC) before the fix.
describe("selectors that must not decide", () => {
  it("keeps a dynamic index (private[count.index]) unknown when private[0] is also named", () => {
    const rt0: Res = { type: "aws_route_table", name: "private[0]", before: null, after: { id: null, vpc_id: "vpc-1", route: [{ cidr_block: "0.0.0.0/0", gateway_id: "igw-1" }] }, unknown: { id: true } };
    const rt1: Res = { type: "aws_route_table", name: "private[1]", before: null, after: { id: null, vpc_id: "vpc-1", route: [] }, unknown: { id: true } };
    const assoc: Res = { type: "aws_route_table_association", name: "a", after: { id: "rtbassoc-1", subnet_id: "subnet-1", route_table_id: null }, unknown: { route_table_id: true } };
    const p = plan(network({ rt: rt0, assoc }, [rt1])) as Obj;
    const rts = (p.configuration.root_module.resources as Obj[]).filter((r) => String(r.address).startsWith("aws_route_table.private"));
    rts.forEach((r) => (r.address = "aws_route_table.private"));
    entry(p, "aws_route_table_association.a").expressions = { route_table_id: { references: ["var.single", "aws_route_table.private[0].id", "aws_route_table.private[0]", "aws_route_table.private", "count.index"] } };
    p.variables = { single: { value: false } };
    expect(tcp443(p)).toBe("unknown");
  });

  it("keeps an attribute unknown when a selector can choose a resource of another type", () => {
    const instance: Res = { type: "aws_instance", name: "app", after: { id: "i-1", subnet_id: null, vpc_security_group_ids: ["sg-1"], associate_public_ip_address: true, network_interface: [] }, unknown: { subnet_id: true } };
    const p = plan(network({ instance })) as Obj;
    entry(p, "aws_instance.app").expressions = { subnet_id: { references: ["var.use_pub", "aws_subnet.a.id", "aws_subnet.a", "aws_network_interface.e.subnet_id", "aws_network_interface.e"] } };
    p.variables = { use_pub: { value: false } };
    const verdicts = analyze(p).paths.map((x) => x.after.verdict);
    expect(verdicts).toContain("unknown");
    expect(verdicts).not.toContain("allowed");
  });

  it("does not link a route table to a gateway that a route block may not use", () => {
    const other: Res = { type: "aws_vpc", name: "other", before: null, after: { id: null, cidr_block: "10.1.0.0/16" }, unknown: { id: true } };
    const igw = withConfig(get("igw"), { vpc_id: ["aws_vpc.other"] });
    const rt = withConfig(get("rt"), { route: ["aws_internet_gateway.main", "var.routes"] });
    const sg = withConfig(get("sg"), { vpc_id: LOCAL });
    const after = tcp(created({ igw, rt, sg }, [other]));
    expect(after?.verdict).toBe("unknown");
    expect(after?.reason).toContain("aws_subnet.a: vpc_id uses values that are unknown until apply");
  });
});

describe("selectors in other places", () => {
  it("does not link a route table to a gateway when a boolean variable chooses in the route block", () => {
    const other: Res = { type: "aws_vpc", name: "other", before: null, after: { id: null, cidr_block: "10.1.0.0/16" }, unknown: { id: true } };
    const igw = withConfig(get("igw"), { vpc_id: ["aws_vpc.other"] });
    const rt = withConfig(get("rt"), { route: ["aws_internet_gateway.main", "var.c"] });
    const sg = withConfig(get("sg"), { vpc_id: LOCAL });
    const p = plan(created({ igw, rt, sg }, [other])) as Obj;
    p.variables = { c: { value: false } };
    expect(analyze(p).paths.find((x) => x.protocol === "tcp")?.after.reason).toContain("aws_subnet.a: vpc_id uses values that are unknown until apply");
  });

  it("is unknown when a variable chooses between two attributes of one resource", () => {
    const assoc: Res = { type: "aws_route_table_association", name: "a", after: { id: "rtbassoc-1", subnet_id: "subnet-1", route_table_id: null }, unknown: { route_table_id: true } };
    const p = plan(network({ assoc })) as Obj;
    entry(p, "aws_route_table_association.a").expressions = { route_table_id: { references: ["var.c", "aws_route_table.a.id", "aws_route_table.a.arn", "aws_route_table.a"] } };
    p.variables = { c: { value: true } };
    expect(tcp443(p)).toBe("unknown");
  });
});

describe("selectors on list attributes", () => {
  it("does not take every named group when a variable chooses the instance's group list", () => {
    const openSg: Res = { type: "aws_security_group", name: "open", before: null, after: { id: null, ingress: [sgRule(443, 443, ["0.0.0.0/0"])] }, unknown: { id: true } };
    const closedSg: Res = { type: "aws_security_group", name: "closed", before: null, after: { id: null, ingress: [] }, unknown: { id: true } };
    const instance: Res = { type: "aws_instance", name: "app", before: null, after: { id: null, subnet_id: "subnet-1", vpc_security_group_ids: null, associate_public_ip_address: true, network_interface: [] }, unknown: { id: true, vpc_security_group_ids: true } };
    const p = plan(network({ sg: null, instance }, [openSg, closedSg])) as Obj;
    entry(p, "aws_instance.app").expressions = { vpc_security_group_ids: { references: ["var.c", "aws_security_group.open.id", "aws_security_group.open", "aws_security_group.closed.id", "aws_security_group.closed"] } };
    p.variables = { c: { value: false } };
    expect(analyze(p).paths.map((x) => x.after.verdict)).not.toContain("allowed");
  });
});
