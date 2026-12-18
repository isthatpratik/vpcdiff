// SARIF 2.1.0 output, for GitHub code scanning and other tools that read static analysis
// results. Spec: https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html
// GitHub's subset: https://docs.github.com/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning

import { transportWeakened, type Path, type Result } from "@vpcdiff/engine";
import { driftLine, driftReverted, fromText, portLabel, transportLine, verdictOf } from "@vpcdiff/engine/explain";
import { failingPaths, outcomeLine, visiblePaths } from "./render.ts";
import type { SourceLocation } from "./source.ts";
import { waiverFor, type Waivers } from "./waivers.ts";

type Level = "error" | "warning" | "note";

interface Rule {
  id: string;
  name: string;
  short: string;
  full: string;
  level: Level;
  /** GitHub shows 9.0 and up as critical, 7.0 high, 4.0 medium, below that low. */
  severity?: string;
  tags: string[];
}

const HELP = "https://github.com/isthatpratik/vpcdiff#readme";

export const RULES: Rule[] = [
  { id: "VPCD001", name: "InternetExposureAdded", short: "The plan opens a path from the internet", full: "After this plan, traffic from the internet can reach a resource on this port. Before the plan it could not.", level: "error", severity: "8.0", tags: ["security", "network"] },
  { id: "VPCD002", name: "InternetExposureWidened", short: "The plan widens a path from the internet", full: "The path from the internet was open before and after the plan, but after it more addresses can use it, or new sources cannot be decided.", level: "error", severity: "7.0", tags: ["security", "network"] },
  { id: "VPCD003", name: "PathUndecided", short: "vpcdiff cannot decide this path", full: "A value the path depends on is known only at apply time, or a resource is not modeled. Review the path by hand.", level: "warning", severity: "5.0", tags: ["security", "network"] },
  { id: "VPCD004", name: "PathChanged", short: "The plan changes a network path", full: "The plan opens or cuts a path inside the network, or changes which sources reach it. Often intended; check that it is.", level: "warning", severity: "3.0", tags: ["security", "network"] },
  { id: "VPCD005", name: "InternetExposureRemoved", short: "The plan closes a path from the internet", full: "After this plan, traffic from the internet no longer reaches this resource on this port. Check that no client still needs it.", level: "note", tags: ["network"] },
  { id: "VPCD006", name: "OutageRisk", short: "Traffic on this path can drop during apply", full: "The plan replaces a resource on an open path by deleting it before it creates the new one. Consider create_before_destroy.", level: "warning", tags: ["reliability", "network"] },
  { id: "VPCD007", name: "TransportClassical", short: "A changed public listener has no post-quantum key exchange", full: "The load balancer listener on this internet path uses classical key exchange only, or no TLS at all. Consider a security policy with PQ in its name, for example ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09.", level: "note", tags: ["security", "cryptography", "post-quantum"] },
  { id: "VPCD008", name: "TransportWeakened", short: "The plan removes post-quantum key exchange from a public listener", full: "Before the plan, the load balancer listener on this internet path used a security policy with hybrid post-quantum key exchange. After it, it does not. Traffic recorded now can be decrypted later by a quantum computer. Use a policy with PQ in its name.", level: "warning", severity: "5.0", tags: ["security", "cryptography", "post-quantum"] },
  { id: "VPCD010", name: "DriftReverted", short: "The plan closes a path that was opened outside Terraform", full: "Before the plan, AWS has this path open, but the state Terraform saved does not: someone opened it outside Terraform, for example an emergency fix in the console. Applying the plan closes it, and whatever depends on it can break. Check with the owner, then add the rule to the configuration or accept the change.", level: "warning", severity: "5.0", tags: ["reliability", "network", "drift"] },
  { id: "VPCD009", name: "OutboundOpened", short: "The plan opens or changes a way out to the internet", full: "After this plan, a resource can open connections to the internet on this port, or to different addresses than before. Outbound access is how stolen data and secrets leave a network. Narrow the egress rule to the services the resource calls.", level: "warning", severity: "5.0", tags: ["security", "network", "egress"] },
];
const RULE_INDEX = new Map(RULES.map((r, i) => [r.id, i]));

function ruleFor(path: Path, failsAdded: Set<string>): string | undefined {
  const internet = path.from === "internet";
  if (path.change === "unknown") return "VPCD003";
  if (path.direction === "outbound" && (path.change === "added" || path.change === "changed")) return "VPCD009";
  if (internet && path.change === "added") return "VPCD001";
  if (internet && path.change === "changed" && failsAdded.has(path.id)) return "VPCD002";
  if (internet && path.change === "removed") return "VPCD005";
  if (path.change !== "unchanged") return "VPCD004";
  return undefined;
}

/** A relative URI reference: each path segment percent-encoded ("my plan.json" to "my%20plan.json"). */
export const uriOf = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export interface SarifOptions {
  version: string;
  /** Where results without a source location point: the plan file, relative to the repository root. */
  planUri: string;
  locate?: (address: string) => SourceLocation | undefined;
  /** Waived paths get a SARIF suppression, so code scanning shows them as dismissed. */
  waivers?: Waivers | undefined;
}

/** SARIF for the changed paths in a result. Same input, same bytes. */
export function renderSarif(result: Result, opts: SarifOptions): string {
  const failsAdded = new Set(failingPaths(result, "added").map((p) => p.id));
  const results: object[] = [];
  const location = (address: string) => {
    const at = opts.locate?.(address);
    return {
      physicalLocation: { artifactLocation: { uri: uriOf(at?.file ?? opts.planUri) }, region: { startLine: at?.line ?? 1 } },
      logicalLocations: [{ fullyQualifiedName: address, kind: "resource" }],
    };
  };
  for (const path of visiblePaths(result, { all: false })) {
    const v = verdictOf(path);
    const where = `${fromText(path)} → ${path.to} ${portLabel(path)}`;
    // The resource whose rule decides the change, else the target.
    const primary = v.cause?.resource && opts.locate?.(v.cause.resource) ? v.cause.resource : path.to;
    const related = primary === path.to ? [] : [{ id: 1, ...location(path.to), message: { text: `target: ${path.to}` } }];
    const waived = waiverFor(opts.waivers, path);
    const add = (ruleId: string, text: string, at = primary) =>
      results.push({
        ...(waived ? { suppressions: [{ kind: "external", status: "accepted", justification: `${waived.reason} (${waived.owner}, until ${waived.expires})` }] } : {}),
        ruleId,
        ruleIndex: RULE_INDEX.get(ruleId),
        level: RULES[RULE_INDEX.get(ruleId) ?? 0]?.level,
        message: { text },
        locations: [location(at)],
        ...(at === primary && related.length ? { relatedLocations: related } : {}),
        partialFingerprints: { "vpcdiffPath/v1": `${ruleId}:${path.id}` },
      });
    const rule = ruleFor(path, failsAdded);
    if (rule) {
      const parts = [`${v.title}: ${where}.`, v.body, `Before: ${outcomeLine(path.before, path.provider, path.direction)}.`, `After: ${outcomeLine(path.after, path.provider, path.direction)}.`];
      if (v.cause) parts.push(`Deciding rule (${v.cause.hop}): ${v.cause.resource}: ${v.cause.rule}.`);
      if (v.action) parts.push(v.action);
      add(rule, parts.join(" "));
    }
    if (driftReverted(path)) add("VPCD010", `Opened outside Terraform and closed by this plan: ${where}. ${driftLine(path) ?? ""}`);
    if (path.outageRisk?.length) add("VPCD006", `Outage risk: ${where}. The plan replaces ${path.outageRisk.join(", ")} by deleting before creating.`);
    const tls = path.transport?.after;
    if (tls && path.after.verdict === "allowed") {
      const listener = tls.listener && opts.locate?.(tls.listener) ? tls.listener : primary;
      if (transportWeakened(path)) add("VPCD008", `${transportLine(path)}: ${where}. ${tls.reason}.`, listener);
      else if (tls.keyExchange === "classical" || tls.keyExchange === "none") add("VPCD007", `${transportLine(path)}: ${where}. ${tls.reason}.`, listener);
    }
  }
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "vpcdiff",
            version: opts.version,
            informationUri: HELP,
            rules: RULES.map((r) => ({
              id: r.id,
              name: r.name,
              shortDescription: { text: r.short },
              fullDescription: { text: r.full },
              helpUri: HELP,
              defaultConfiguration: { level: r.level },
              properties: { tags: r.tags, ...(r.severity ? { "security-severity": r.severity } : {}) },
            })),
          },
        },
        results,
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}
