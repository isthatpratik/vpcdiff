// Route table associations that each name one of several subnets
// (`element(aws_subnet.public[*].id, count.index)` in terraform-aws-modules/vpc). A subnet
// has one association at a time, so N associations over the same N subnets cover each once.
// https://docs.aws.amazon.com/vpc/latest/userguide/RouteTables.html
import { describe, expect, it } from "vitest";
import { analyze } from "./index.js";
import { network, plan, type Res } from "./testkit.js";

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Three public subnets aws_subnet.a[0..2], `count` associations that choose by count.index, and the instance in a[1]. */
function threeAz(count: number, tables: string[] = ["rtb-1", "rtb-1", "rtb-1"], local = false): Obj {
  const subnets: Res[] = [0, 1, 2].map((i) => ({ type: "aws_subnet", name: `a[${i}]`, after: { id: `subnet-${i + 1}`, vpc_id: "vpc-1", cidr_block: `10.0.${i + 1}.0/24`, map_public_ip_on_launch: false } }));
  const assocs: Res[] = [...Array(count).keys()].map((i) => ({ type: "aws_route_table_association", name: `a[${i}]`, before: null, after: { id: null, subnet_id: null, route_table_id: tables[i] }, unknown: { id: true, subnet_id: true } }));
  const rt2: Res = { type: "aws_route_table", name: "b", after: { id: "rtb-2", vpc_id: "vpc-1", route: [] } };
  const instance: Res = { type: "aws_instance", name: "app", after: { id: "i-1", subnet_id: "subnet-2", vpc_security_group_ids: ["sg-1"], associate_public_ip_address: true, network_interface: [] } };
  // `local`: the subnets, route table, and gateway take vpc_id from a local; only the new group names the VPC.
  const viaLocal = (r: Res): Res => ({ ...r, before: null, after: { ...r.after, vpc_id: null }, unknown: { ...r.unknown, vpc_id: true }, config: { ...r.config, vpc_id: ["local.vpc_id"] } });
  const base = network({ subnet: null, assoc: null, instance }).map((r) => {
    if (!local) return r;
    if (r.type === "aws_route_table" || r.type === "aws_internet_gateway") return viaLocal(r);
    if (r.type === "aws_security_group") return { ...r, before: null, after: { ...r.after, vpc_id: "vpc-1" } };
    return r;
  });
  const p = plan([...base, rt2, ...(local ? subnets.map(viaLocal) : subnets), ...assocs]) as Obj;
  const root = p.configuration.root_module as Obj;
  root.resources = (root.resources as Obj[]).filter((r) => !/^aws_(subnet|route_table_association)\.a\[/.test(String(r.address)));
  root.resources.push({ address: "aws_subnet.a", mode: "managed", type: "aws_subnet", name: "a", expressions: local ? { vpc_id: { references: ["local.vpc_id"] } } : {} });
  root.resources.push({ address: "aws_route_table_association.a", mode: "managed", type: "aws_route_table_association", name: "a", expressions: { subnet_id: { references: ["aws_subnet.a", "count.index"] } } });
  return p;
}
const tcp443 = (p: Obj) => analyze(p).paths.find((x) => x.protocol === "tcp" && x.ports === "443")?.after;

describe("associations over several subnets", () => {
  it("decides when three associations over three subnets all name one route table", () => {
    const after = tcp443(threeAz(3));
    expect(after?.verdict).toBe("allowed");
    expect(after?.hops.find((h) => h.hop === "route")?.decision).toBe("allow");
  });

  it("stays unknown when there are fewer associations than subnets", () => {
    expect(analyze(threeAz(2)).paths.every((x) => x.after.verdict !== "allowed")).toBe(true);
  });

  it("stays unknown when the associations name different route tables", () => {
    expect(analyze(threeAz(3, ["rtb-1", "rtb-2", "rtb-1"])).paths.every((x) => x.after.verdict !== "allowed")).toBe(true);
  });

  it("places the route table and gateway in the subnets' VPC through such associations", () => {
    const after = tcp443(threeAz(3, undefined, true));
    expect(after?.verdict).toBe("allowed");
  });
});
