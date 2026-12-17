import { analyze, ENGINE_VERSION } from "@vpcdiff/engine";
import { planVerdict } from "@vpcdiff/engine/explain";
import { describe, expect, it } from "vitest";
import { network, plan, sgRule, type Res, type Values } from "../../engine/src/testkit.ts";
import { renderMarkdown, renderText, summaryLine, visiblePaths } from "./render.ts";
import { renderSarif } from "./sarif.ts";

// A public Application Load Balancer with an HTTPS listener on 443 (docs/semantics/transport.md).
const res = (type: string, name: string, after: Values | null, extra: Partial<Res> = {}): Res => ({ type, name, after, ...extra });
const subnet2 = res("aws_subnet", "b", { id: "subnet-2", vpc_id: "vpc-1", cidr_block: "10.0.2.0/24", map_public_ip_on_launch: false });
const assoc2 = res("aws_route_table_association", "b", { id: "rtbassoc-2", subnet_id: "subnet-2", route_table_id: "rtb-1" });
const lb = res("aws_lb", "web", { id: "arn:lb", arn: "arn:lb", internal: false, load_balancer_type: "application", subnets: ["subnet-1", "subnet-2"], subnet_mapping: [], security_groups: ["sg-1"] });
const sg = res("aws_security_group", "app", { id: "sg-1", ingress: [sgRule(443, 443, ["0.0.0.0/0"])] });
const PQ = "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09";
const CLASSIC = "ELBSecurityPolicy-TLS13-1-2-Res-2021-06";
const listener = (before: string | null, after: string) =>
  res("aws_lb_listener", "https", { id: "arn:l", load_balancer_arn: "arn:lb", port: 443, protocol: "HTTPS", ssl_policy: after }, before === null ? {} : { before: { id: "arn:l", load_balancer_arn: "arn:lb", port: 443, protocol: "HTTPS", ssl_policy: before } });
const resultWith = (l: Res) => analyze(plan(network({ instance: null, sg }, [subnet2, assoc2, lb, l])));
const sarifOf = (text: string) => (JSON.parse(text) as { runs: { results: { ruleId: string; level: string; message: { text: string } }[] }[] }).runs[0]?.results ?? [];

describe("transport in reports", () => {
  it("lists an unchanged path whose listener loses post-quantum key exchange", () => {
    const r = resultWith(listener(PQ, CLASSIC));
    expect(r.summary.unchanged).toBe(1);
    expect(visiblePaths(r, { all: false })).toHaveLength(1);
    expect(summaryLine(r)).toContain("1 with weakened TLS");
    expect(renderText(r, { all: false })).toContain(`TLS weakened: hybrid post-quantum key exchange (${PQ}) before, classical key exchange only (${CLASSIC}) after`);
    expect(renderMarkdown(r, { all: false })).toContain("⚠️ `aws_lb.web` tcp/443: TLS weakened");
    expect(planVerdict(r)).toMatchObject({ tone: "warning", detail: "1 path loses post-quantum TLS" });
  });

  it("does not list an unchanged path whose transport is the same", () => {
    const r = resultWith(listener(PQ, PQ));
    expect(visiblePaths(r, { all: false })).toHaveLength(0);
    expect(renderText(r, { all: true })).toContain(`TLS: hybrid post-quantum key exchange (${PQ})`);
  });

  it("reports a weakening as VPCD008 and a changed classical listener as VPCD007 in SARIF", () => {
    const weak = sarifOf(renderSarif(resultWith(listener(PQ, CLASSIC)), { version: ENGINE_VERSION, planUri: "plan.json" }));
    expect(weak.map((x) => x.ruleId)).toEqual(["VPCD008"]);
    expect(weak[0]?.level).toBe("warning");
    const classic = sarifOf(renderSarif(resultWith(listener(CLASSIC, "ELBSecurityPolicy-2016-08")), { version: ENGINE_VERSION, planUri: "plan.json" }));
    expect(classic.map((x) => x.ruleId)).toEqual(["VPCD007"]);
    const upgraded = sarifOf(renderSarif(resultWith(listener(CLASSIC, PQ)), { version: ENGINE_VERSION, planUri: "plan.json" }));
    expect(upgraded).toEqual([]);
  });
});
