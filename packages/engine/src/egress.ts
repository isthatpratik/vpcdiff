// Paths from an endpoint to the internet. Semantics and AWS sources: docs/semantics/egress.md
// (ADR 0013). `sources` in the outcome holds the public destinations the endpoint can reach.
import { EPHEMERAL, internetOf, naclEval, segment } from "./evaluate.js";
import { ALL_PORTS, contains, EMPTY, equals, formatPorts, intersect, isEmpty, setToCidrs, subtract, union, type IntervalSet, type Range } from "./intervals.js";
import type { Endpoint, NaclRule, NatGateway, Route, RouteTable } from "./model.js";
import type { Hop, HopKind, Outcome, Protocol } from "./types.js";

/** Endpoint types that start connections to the internet in this model. */
export const EGRESS_SOURCES = new Set(["aws_instance", "aws_ecs_service"]);

const SG_DOC = "https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html";
const NACL_DOC = "https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html";
const DOC: Partial<Record<HopKind, string>> = {
  "source-security-group": SG_DOC,
  "source-nacl-outbound": NACL_DOC,
  "source-route": "https://docs.aws.amazon.com/vpc/latest/userguide/route-tables-priority.html",
  "public-ip": "https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html",
  "nat-gateway": "https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html",
  "source-nacl-inbound": "https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.html#nacl-ephemeral-ports",
};

const absent: Outcome = { verdict: "absent", sources: [], hops: [], reason: "the resource does not exist on this side of the plan" };
const protoMatches = (rule: string, p: Protocol) => rule === "all" || rule === p;

const cidrList = (set: IntervalSet) => {
  const list = setToCidrs(set);
  return list.length > 6 ? `${list.slice(0, 6).join(", ")} and ${list.length - 6} more` : list.join(", ");
};

/**
 * The response on the client's ephemeral ports (1024-65535), which NACLs see as stateless
 * traffic. `full`: addresses allowed on every ephemeral port; `some`: on at least one.
 * https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.html#nacl-ephemeral-ports
 */
function ephemeral(rules: NaclRule[], addrs: IntervalSet, p: Protocol): { full: IntervalSet; some: IntervalSet; text: string } {
  let full = addrs;
  let some: IntervalSet = EMPTY;
  const texts = new Set<string>();
  for (const seg of segment(EPHEMERAL, rules.map((r) => r.ports))) {
    const r = naclEval(rules, addrs, p, seg);
    full = intersect(full, r.allowed);
    some = union(some, r.allowed);
    r.texts.forEach((t) => texts.add(t));
  }
  return { full, some, text: [...texts].join("; ") };
}

type Split = { igw: IntervalSet; nat: Map<string, IntervalSet>; undecided: IntervalSet; why: string[]; texts: string[]; denied: string[] };

/** Longest prefix match for each destination: to the VPC's internet gateway, to a NAT gateway, or elsewhere. */
function routeSplit(table: RouteTable, routes: Route[], addrs: IntervalSet, igw: string | undefined): Split | string {
  const sorted = routes.toSorted((a, b) => b.prefix - a.prefix);
  const out: Split = { igw: EMPTY, nat: new Map(), undecided: EMPTY, why: [], texts: [], denied: [] };
  let remaining = addrs;
  for (const r of sorted.filter((x) => x.listUnresolved)) {
    out.why.push(`${r.text}: ${r.listUnresolved}`);
  }
  for (const [i, route] of sorted.entries()) {
    const m = intersect(remaining, route.cidr);
    if (isEmpty(m)) continue;
    if (sorted.some((o, j) => j !== i && equals(o.cidr, route.cidr))) return `${table.resource} has more than one route for the same destination`;
    out.texts.push(route.text);
    const t = route.target;
    if (t.kind === "igw" && t.address === igw) out.igw = union(out.igw, m);
    else if (t.kind === "igw") {
      out.undecided = union(out.undecided, m);
      out.why.push(`${route.text}: ${t.address} is not attached to this VPC in the plan`);
    } else if (t.kind === "drop" && t.nat) {
      if (!t.nat.ok) {
        out.undecided = union(out.undecided, m);
        out.why.push(t.nat.reason);
      } else out.nat.set(t.nat.value, union(out.nat.get(t.nat.value) ?? EMPTY, m));
    } else if (t.kind === "drop" && t.peering !== undefined) {
      // A peered VPC can use public address ranges; what lies beyond it is not modeled.
      out.undecided = union(out.undecided, m);
      out.why.push(`${route.text}: traffic through a vpc peering connection is not modeled yet`);
    } else if (t.kind === "drop") out.denied.push(`${route.text}: ${t.why}`);
    else if (t.kind === "local") out.denied.push(`${route.text}: the local route stays inside the VPC`);
    else {
      out.undecided = union(out.undecided, m);
      out.why.push(t.kind === "unknown" ? t.reason : `${route.text}: traffic through a ${t.text} is not modeled yet`);
    }
    remaining = subtract(remaining, m);
  }
  if (!isEmpty(remaining)) out.denied.push(equals(remaining, addrs) ? `${table.resource} has no route to the internet` : `${table.resource} has no route for ${cidrList(remaining)}`);
  return out;
}

/** The NAT gateway leg: settings, its subnet's NACL both ways, and its route to the internet gateway. */
function natLeg(ep: Endpoint, nat: NatGateway, dests: IntervalSet, p: Protocol, ports: Range): { allowed: IntervalSet; decision: Hop["decision"]; rule: string; undecided?: string } {
  const deny = (rule: string) => ({ allowed: EMPTY, decision: "deny" as const, rule });
  const unknown = (rule: string) => ({ allowed: EMPTY, decision: "unknown" as const, rule, undecided: rule });
  if (!nat.connectivity.ok) return unknown(nat.connectivity.reason);
  // A regional NAT gateway, or one whose subnet is not known: say that first.
  if (!nat.subnet.ok) return unknown(nat.subnet.reason);
  if (nat.connectivity.value === "private") {
    // "If you route traffic from the private NAT gateway to the internet gateway, the internet
    // gateway drops the traffic." Other targets (a transit gateway to a central egress VPC)
    // are not modeled, so they stay unknown.
    if (!nat.routeTable.ok) return unknown(nat.routeTable.reason);
    const t = nat.routeTable.value;
    if (!t.routes.ok) return unknown(t.routes.reason);
    const vpcIgw = nat.vpc.ok && nat.vpc.value.igw.ok ? nat.vpc.value.igw.value : undefined;
    const sp = routeSplit(t, t.routes.value, dests, vpcIgw);
    if (typeof sp === "string") return unknown(sp);
    if (!isEmpty(sp.undecided) || sp.why.length) return unknown(`${nat.address} is a private NAT gateway; ${sp.why.join("; ")}`);
    return deny(`${nat.address} is a private NAT gateway: it has no public address, and the internet gateway drops its traffic`);
  }
  if (!nat.noEip.ok) return unknown(nat.noEip.reason);
  if (nat.noEip.value) return unknown(`${nat.noEip.value}; AWS requires one for a public NAT gateway`);
  if (!nat.nacl.ok) return unknown(nat.nacl.reason);
  if (!nat.vpc.ok) return unknown(nat.vpc.reason);
  const acl = nat.nacl.value;
  if (!acl.ingress.ok) return unknown(acl.ingress.reason);
  if (!acl.egress.ok) return unknown(acl.egress.reason);
  const texts: string[] = [];
  // Between the source subnet and the NAT subnet. "We evaluate the network ACL rules when
  // traffic enters and leaves the subnet, not as it is routed within a subnet."
  const sameSubnet = ep.subnet.ok && ep.subnet.value === nat.subnet.value;
  if (!sameSubnet) {
    if (!ep.subnetCidr.ok) return unknown(ep.subnetCidr.reason);
    const own = ep.subnetCidr.value;
    const reqIn = naclEval(acl.ingress.value, own, p, ports);
    if (!equals(reqIn.allowed, own)) return isEmpty(reqIn.allowed) ? deny(`${acl.resource} denies ${p}/${formatPorts([ports])} from the subnet of ${ep.address}: ${reqIn.texts.join("; ")}`) : unknown(`${acl.resource} allows ${p}/${formatPorts([ports])} from only part of the subnet of ${ep.address}, and its address is not known before apply`);
    const resOut = ephemeral(acl.egress.value, own, p);
    if (!equals(resOut.full, own)) return isEmpty(resOut.some) ? deny(`${acl.resource} denies the response to the subnet of ${ep.address}: ${resOut.text}`) : unknown(`${acl.resource} allows the response to the subnet of ${ep.address} only for some ports or addresses`);
    texts.push(...reqIn.texts, resOut.text);
  }
  // Toward the internet: the request on the port, the response on ephemeral ports ("NAT gateways use ports 1024–65535").
  const reqOut = naclEval(acl.egress.value, dests, p, ports);
  const resIn = ephemeral(acl.ingress.value, reqOut.allowed, p);
  const passed = resIn.full;
  texts.push(...reqOut.texts, resIn.text);
  if (isEmpty(reqOut.allowed) || isEmpty(resIn.some)) return deny(`${acl.resource} on the NAT gateway's subnet denies the request or the response: ${texts.filter(Boolean).join("; ")}`);
  if (isEmpty(passed)) return unknown(`${acl.resource} on the NAT gateway's subnet allows the response only on some ports in ${formatPorts(EPHEMERAL)}; the result depends on the port the NAT gateway picks`);
  // The NAT gateway's own route must reach the VPC's internet gateway.
  if (!nat.routeTable.ok) return unknown(nat.routeTable.reason);
  const table = nat.routeTable.value;
  if (!table.routes.ok) return unknown(table.routes.reason);
  const vpc = nat.vpc.value;
  const igw = vpc.igw.ok ? vpc.igw.value : undefined;
  if (!vpc.igw.ok) return unknown(vpc.igw.reason);
  const split = routeSplit(table, table.routes.value, passed, igw);
  if (typeof split === "string") return unknown(split);
  texts.push(...split.texts);
  const doubt = [...split.why, ...[...split.nat.keys()].map((k) => `${table.resource} sends traffic from ${nat.address} to another NAT gateway, ${k}`)];
  const undecided = [...split.nat.values()].reduce(union, split.undecided);
  if (isEmpty(split.igw)) return isEmpty(undecided) && !split.why.length ? deny(`${nat.address}: ${split.denied.join("; ") || `${table.resource} has no route to an internet gateway`}`) : unknown(doubt.join("; "));
  const someOnly = subtract(intersect(resIn.some, reqOut.allowed), passed);
  const notes = [...(doubt.length ? [`${cidrList(undecided)}: ${doubt.join("; ")}`] : []), ...(!isEmpty(someOnly) ? [`responses from ${cidrList(someOnly)} pass ${acl.resource} only on some ephemeral ports`] : [])];
  return { allowed: split.igw, decision: equals(split.igw, dests) ? "allow" : "partial", rule: [...new Set([`${nat.address} (public, ${nat.subnet.value})`, ...texts].filter(Boolean))].join("; "), ...(notes.length ? { undecided: notes.join("; ") } : {}) };
}

/** One placement of an endpoint: can it open `p`/`ports` to public addresses? */
export function evaluateEgress(ep: Endpoint | undefined, p: Protocol, ports: Range): Outcome {
  if (!ep) return absent;
  const hops: Hop[] = [];
  const universe = internetOf(ep);
  const portText = `${p}/${formatPorts([ports])}`;
  const undecided: string[] = [];
  const add = (hop: HopKind, resource: string, decision: Hop["decision"], rule: string) => hops.push({ hop, resource, decision, rule, doc: DOC[hop] ?? SG_DOC });
  const stop = (verdict: "blocked" | "unknown", reason: string): Outcome => ({ verdict, sources: [], hops, reason });
  const unknownAt = (hop: HopKind, resource: string, reason: string) => {
    add(hop, resource, "unknown", reason);
    return stop("unknown", reason);
  };
  const denyAt = (hop: HopKind, resource: string, rule: string, reason = rule) => {
    add(hop, resource, "deny", rule);
    return stop("blocked", reason);
  };

  // 1. Egress rules of the source's security groups.
  if (!ep.securityGroups.ok) return unknownAt("source-security-group", ep.address, ep.securityGroups.reason);
  const groups = ep.securityGroups.value;
  const names = groups.map((g) => g.address).join(", ") || "no security groups";
  let dests: IntervalSet = EMPTY;
  const sgTexts: string[] = [];
  const sgDoubt: string[] = [];
  for (const g of groups) {
    if (!g.egress.ok) return unknownAt("source-security-group", g.address, g.egress.reason);
    for (const rule of g.egress.value) {
      if (!protoMatches(rule.protocol, p) || !contains(rule.ports, [ports])) continue;
      if (rule.listUnresolved) sgDoubt.push(`${rule.text}: ${rule.listUnresolved}`);
      const m = intersect(rule.sources, universe);
      if (isEmpty(m)) continue;
      dests = union(dests, m);
      sgTexts.push(rule.text);
    }
  }
  if (isEmpty(dests)) return sgDoubt.length ? unknownAt("source-security-group", names, sgDoubt.join("; ")) : denyAt("source-security-group", names, `no egress rule of ${names} allows ${portText} to the internet`);
  if (sgDoubt.length) undecided.push(`destinations in ${sgDoubt.join("; ")}`);
  add("source-security-group", names, equals(dests, universe) ? "allow" : "partial", sgTexts.join("; "));

  // 2. The source subnet's NACL, outbound, on the destination port.
  if (!ep.nacl.ok) return unknownAt("source-nacl-outbound", ep.subnet.ok ? ep.subnet.value : ep.address, ep.nacl.reason);
  const acl = ep.nacl.value;
  if (!acl.egress.ok) return unknownAt("source-nacl-outbound", acl.resource, acl.egress.reason);
  const out = naclEval(acl.egress.value, dests, p, ports);
  if (isEmpty(out.allowed)) return denyAt("source-nacl-outbound", acl.resource, out.texts.join("; "), `${acl.resource} denies ${portText} to the internet`);
  add("source-nacl-outbound", acl.resource, equals(out.allowed, dests) ? "allow" : "partial", out.texts.join("; "));
  dests = out.allowed;

  // 3. The source route: internet gateway, NAT gateway, or something not modeled.
  if (!ep.routeTable.ok) return unknownAt("source-route", ep.subnet.ok ? ep.subnet.value : ep.address, ep.routeTable.reason);
  const table = ep.routeTable.value;
  if (!table.routes.ok) return unknownAt("source-route", table.resource, table.routes.reason);
  if (!ep.vpc.ok) return unknownAt("source-route", ep.address, ep.vpc.reason);
  if (!ep.vpc.value.igw.ok) return unknownAt("source-route", ep.vpc.value.address, ep.vpc.value.igw.reason);
  const split = routeSplit(table, table.routes.value, dests, ep.vpc.value.igw.value);
  if (typeof split === "string") return unknownAt("source-route", table.resource, split);
  const routed = [...split.nat.values()].reduce(union, split.igw);
  if (isEmpty(routed)) {
    if (!isEmpty(split.undecided) || split.why.length) return unknownAt("source-route", table.resource, split.why.join("; "));
    return denyAt("source-route", table.resource, split.denied.join("; ") || `${table.resource} has no route to the internet`);
  }
  if (!isEmpty(split.undecided) || split.why.length) undecided.push(`${isEmpty(split.undecided) ? "some destinations" : cidrList(split.undecided)}: ${split.why.join("; ")}`);
  add("source-route", table.resource, equals(routed, dests) ? "allow" : "partial", split.texts.join("; "));

  // 4. Internet gateway branch: the source needs a public IPv4 address.
  let reached: IntervalSet = EMPTY;
  const failed: { hop: HopKind; resource: string; decision: "deny" | "unknown"; rule: string }[] = [];
  if (!isEmpty(split.igw)) {
    if (!ep.publicIp.ok) failed.push({ hop: "public-ip", resource: ep.address, decision: "unknown", rule: ep.publicIp.reason });
    else if (!ep.publicIp.value) failed.push({ hop: "public-ip", resource: ep.address, decision: "deny", rule: `${ep.address} has no public IPv4 address, so the internet gateway does not carry its traffic` });
    else {
      add("public-ip", ep.address, "allow", ep.publicIp.value);
      reached = union(reached, split.igw);
    }
  }
  // 5. NAT gateway branch.
  for (const [address, set] of [...split.nat.entries()].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const nat = ep.nats?.get(address);
    if (!nat) {
      failed.push({ hop: "nat-gateway", resource: address, decision: "unknown", rule: `${address} is not in this plan` });
      continue;
    }
    const leg = natLeg(ep, nat, set, p, ports);
    if (leg.decision === "deny" || leg.decision === "unknown") failed.push({ hop: "nat-gateway", resource: address, decision: leg.decision, rule: leg.rule });
    else {
      add("nat-gateway", address, leg.decision, leg.rule);
      reached = union(reached, leg.allowed);
      if (leg.undecided) undecided.push(leg.undecided);
    }
  }
  if (isEmpty(reached)) {
    for (const f of failed) add(f.hop, f.resource, f.decision, f.rule);
    const why = [...failed.map((f) => f.rule), ...(!isEmpty(split.undecided) ? [`${cidrList(split.undecided)}: ${split.why.join("; ")}`] : [])].join("; ");
    return stop(failed.some((f) => f.decision === "unknown") || !isEmpty(split.undecided) ? "unknown" : "blocked", why);
  }
  // Only branches no hop could decide go in the reason; a denied branch is decided.
  for (const f of failed) if (f.decision === "unknown") undecided.push(f.rule);

  // 6. The response back into the source subnet, on ephemeral ports.
  if (!acl.ingress.ok) return unknownAt("source-nacl-inbound", acl.resource, acl.ingress.reason);
  const back = ephemeral(acl.ingress.value, reached, p);
  if (isEmpty(back.some)) return denyAt("source-nacl-inbound", acl.resource, back.text, `${acl.resource} denies the response from the internet on the ephemeral ports`);
  if (isEmpty(back.full)) {
    add("source-nacl-inbound", acl.resource, "unknown", back.text);
    return stop("unknown", `${acl.resource} allows the response only on some ephemeral ports in ${formatPorts(EPHEMERAL)}; the result depends on the operating system of ${ep.address}`);
  }
  const someOnly = subtract(back.some, back.full);
  if (!isEmpty(someOnly)) undecided.push(`responses from ${cidrList(someOnly)} pass ${acl.resource} only on some ephemeral ports`);
  add("source-nacl-inbound", acl.resource, equals(back.full, reached) ? "allow" : "partial", back.text);

  return { verdict: "allowed", sources: equals(back.full, universe) ? ["internet"] : setToCidrs(back.full), hops, reason: undecided.join("; ") };
}

/** Port ranges a side's egress rules open to at least one public address. Unknown groups: every port. */
export function egressPorts(ep: Endpoint | undefined, p: Protocol): IntervalSet {
  if (!ep || !EGRESS_SOURCES.has(ep.type)) return EMPTY;
  if (!ep.securityGroups.ok || ep.securityGroups.value.some((g) => !g.egress.ok)) return ALL_PORTS;
  const universe = internetOf(ep);
  let ports: IntervalSet = EMPTY;
  for (const g of ep.securityGroups.value) {
    if (!g.egress.ok) continue;
    for (const rule of g.egress.value) if (protoMatches(rule.protocol, p) && (rule.listUnresolved || !isEmpty(intersect(rule.sources, universe)))) ports = union(ports, rule.ports);
  }
  return ports;
}

/** Port boundaries that can change an outbound outcome: egress rules and the subnet's outbound NACL rules. */
export function egressCuts(ep: Endpoint | undefined): IntervalSet[] {
  if (!ep) return [];
  const cuts: IntervalSet[] = [];
  if (ep.securityGroups.ok) for (const g of ep.securityGroups.value) if (g.egress.ok) cuts.push(...g.egress.value.map((r) => r.ports));
  if (ep.nacl.ok && ep.nacl.value.egress.ok) cuts.push(...ep.nacl.value.egress.value.map((r) => r.ports));
  for (const nat of ep.nats?.values() ?? []) {
    if (!nat.nacl.ok) continue;
    if (nat.nacl.value.egress.ok) cuts.push(...nat.nacl.value.egress.value.map((r) => r.ports));
    if (nat.nacl.value.ingress.ok) cuts.push(...nat.nacl.value.ingress.value.map((r) => r.ports));
  }
  return cuts;
}
