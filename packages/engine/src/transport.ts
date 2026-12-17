// Transport security on load balancer paths: does the listener on the path's port terminate
// TLS, and is its key exchange post-quantum? Spec: docs/semantics/transport.md (ADR 0012).
// It never changes a verdict; it is a property of the path.

import { cmp, isUnknown, type Resource, type Snapshot } from "./plan.js";
import type { Path, Transport } from "./types.js";

// "Security policies with PQ in their names offer hybrid post-quantum key exchange."
// https://docs.aws.amazon.com/elasticloadbalancing/latest/application/describe-ssl-policies.html
// https://docs.aws.amazon.com/elasticloadbalancing/latest/network/describe-ssl-policies.html
const ALB_DOC = "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/describe-ssl-policies.html";
const NLB_DOC = "https://docs.aws.amazon.com/elasticloadbalancing/latest/network/describe-ssl-policies.html";
// A listener created through the API without a policy gets this one (same pages, "Considerations").
export const API_DEFAULT_POLICY = "ELBSecurityPolicy-2016-08";

const LISTENER_TYPES = new Set(["aws_lb_listener", "aws_alb_listener"]);
const LB_TYPES = new Set(["aws_lb", "aws_alb"]);

/** Listeners of `lb` in a snapshot, linked by reference or by the load balancer's ARN. */
function listenersOf(s: Snapshot, lb: Resource): Resource[] {
  const arn = typeof lb.values.arn === "string" ? lb.values.arn : typeof lb.values.id === "string" ? lb.values.id : undefined;
  const out: Resource[] = [];
  for (const r of s.resources.values()) {
    if (!LISTENER_TYPES.has(r.type)) continue;
    const ref = r.refs.load_balancer_arn ?? [];
    if (ref.includes(lb.address) || (arn !== undefined && r.values.load_balancer_arn === arn)) out.push(r);
  }
  return out.toSorted((a, b) => cmp(a.address, b.address));
}

const protocolsOf = (proto: string): Path["protocol"][] => (proto === "UDP" ? ["udp"] : proto === "TCP_UDP" ? ["tcp", "udp"] : ["tcp"]);

/** The transport for one side, or undefined when no listener serves the port. */
export function transportOn(s: Snapshot, target: string, protocol: Path["protocol"], ports: string): Transport | undefined {
  const lb = s.resources.get(target);
  if (!lb || !LB_TYPES.has(lb.type) || !/^\d+$/.test(ports)) return undefined;
  const port = Number(ports);
  const doc = lb.values.load_balancer_type === "network" ? NLB_DOC : ALB_DOC;
  for (const l of listenersOf(s, lb)) {
    if (isUnknown(l, ["port"]) || isUnknown(l, ["protocol"]) || Number(l.values.port) !== port) continue;
    const proto = String(l.values.protocol ?? "").toUpperCase();
    if (!protocolsOf(proto).includes(protocol)) continue;
    const base = { listener: l.address, protocol: proto, doc };
    if (proto === "HTTP") return { ...base, policy: "", keyExchange: "none", reason: `${l.address} is an HTTP listener: traffic is not encrypted at the load balancer` };
    if (proto !== "HTTPS" && proto !== "TLS") return { ...base, policy: "", keyExchange: "not-terminated", reason: `${l.address} is a ${proto} listener: the load balancer does not terminate TLS; any TLS is between the client and the targets` };
    const policy = l.values.ssl_policy;
    if (isUnknown(l, ["ssl_policy"]) || typeof policy !== "string" || policy === "") {
      if (l.configured.has("ssl_policy")) return { ...base, policy: "", keyExchange: "unknown", reason: `${l.address} ssl_policy is known only after apply` };
      return { ...base, policy: API_DEFAULT_POLICY, keyExchange: "classical", reason: `${l.address} sets no ssl_policy, so AWS uses ${API_DEFAULT_POLICY}: classical key exchange only` };
    }
    if (policy.includes("-PQ-")) return { ...base, policy, keyExchange: "hybrid-pq", reason: `${l.address} uses ${policy}: hybrid post-quantum key exchange (ML-KEM with a classical key exchange)` };
    return { ...base, policy, keyExchange: "classical", reason: `${l.address} uses ${policy}: classical key exchange only` };
  }
  return undefined;
}

/** Adds `transport` to internet paths that end at a load balancer listener. Same input, same output. */
export function withTransport(paths: Path[], before: Snapshot, after: Snapshot): Path[] {
  return paths.map((p) => {
    if (p.from !== "internet") return p;
    const b = transportOn(before, p.to, p.protocol, p.ports);
    const a = transportOn(after, p.to, p.protocol, p.ports);
    if (!b && !a) return p;
    return { ...p, transport: { ...(b ? { before: b } : {}), ...(a ? { after: a } : {}) } };
  });
}

/** True when the plan makes the key exchange on this path weaker: hybrid before, anything else after. */
export function transportWeakened(p: Pick<Path, "transport">): boolean {
  const b = p.transport?.before?.keyExchange;
  const a = p.transport?.after?.keyExchange;
  return b === "hybrid-pq" && a !== undefined && a !== "hybrid-pq";
}
