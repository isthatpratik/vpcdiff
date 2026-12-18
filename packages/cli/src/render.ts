import type { Change, Hop, Outcome, Path, Result } from "@vpcdiff/engine";
import { driftLine, driftReverted, htmlText, mdCode, mdText, sourcesText, sourcesWiden, transportChanged, transportLine } from "@vpcdiff/engine/explain";
import { transportWeakened } from "@vpcdiff/engine";
import { waiverFor, type Waiver, type Waivers } from "./waivers.ts";

const ORDER: Change[] = ["added", "removed", "changed", "unknown", "unchanged"];
const LABEL: Record<Change, string> = { added: "ADDED", removed: "REMOVED", changed: "CHANGED", unknown: "UNKNOWN", unchanged: "UNCHANGED" };
const ICON: Record<Change, string> = { added: "🔴", removed: "🟢", changed: "🟠", unknown: "⚪", unchanged: "·" };

export interface RenderOptions {
  /** Include unchanged paths. */
  all: boolean;
  /** Accepted paths: they are marked in the report and do not fail the gate. */
  waivers?: Waivers | undefined;
}

/** One line that says a path is waived, and by whom until when. */
export const waivedLine = (w: Waiver) => `waived until ${w.expires} by ${w.owner}: ${w.reason}`;

export function visiblePaths(result: Result, opts: RenderOptions): Path[] {
  return result.paths
    .filter((p) => opts.all || p.change !== "unchanged" || p.outageRisk || transportChanged(p) || p.drift)
    .toSorted((a, b) => ORDER.indexOf(a.change) - ORDER.indexOf(b.change) || a.id.localeCompare(b.id));
}

export function summaryLine(result: Result): string {
  const s = result.summary;
  const risk = result.paths.filter((p) => p.outageRisk).length;
  const weak = result.paths.filter((p) => transportWeakened(p)).length;
  const reverted = result.paths.filter((p) => driftReverted(p)).length;
  return `${s.added} added, ${s.removed} removed, ${s.changed} changed, ${s.unknown} unknown, ${s.unchanged} unchanged${risk ? `; ${risk} with outage risk` : ""}${weak ? `; ${weak} with weakened TLS` : ""}${reverted ? `; ${reverted} opened outside Terraform and closed by this plan` : ""}`;
}

const riskLine = (p: Path) => `outage risk: the plan replaces ${(p.outageRisk ?? []).join(", ")} by deleting before creating; traffic on this path can drop during apply (consider create_before_destroy)`;

export function outcomeLine(o: Outcome, provider?: Path["provider"], direction?: Path["direction"]): string {
  switch (o.verdict) {
    case "allowed":
      return `allowed ${direction === "outbound" ? "to" : "from"} ${sourcesText(o.sources, undefined, provider)}${o.reason ? ` (also undecided: ${o.reason})` : ""}`;
    case "absent":
      return "resource does not exist";
    default: {
      const last = o.hops.at(-1);
      return `${o.verdict}${last ? ` at ${last.hop}` : ""}: ${o.reason}`;
    }
  }
}

function hopLine(h: Hop): string {
  return `${h.hop.padEnd(16)} ${h.decision.padEnd(7)} ${h.rule}`;
}

/** Plain text for a terminal. */
export function renderText(result: Result, opts: RenderOptions): string {
  const lines = [`vpcdiff: ${summaryLine(result)}`];
  const paths = visiblePaths(result, opts);
  if (!paths.length) lines.push("", "No reachability changes.");
  for (const p of paths) {
    lines.push("", `${LABEL[p.change].padEnd(9)} ${p.from}${p.family === "ipv6" ? " (IPv6)" : ""} -> ${p.to}  ${p.protocol}/${p.ports}`);
    lines.push(`  before: ${outcomeLine(p.before, p.provider, p.direction)}`, `  after:  ${outcomeLine(p.after, p.provider, p.direction)}`);
    if (p.outageRisk) lines.push(`  ${riskLine(p)}`);
    const tls = transportLine(p);
    if (tls) lines.push(`  ${tls}`);
    const drift = driftLine(p);
    if (drift) lines.push(`  ${driftReverted(p) ? "changed outside Terraform: " : ""}${drift}`);
    const waived = waiverFor(opts.waivers, p);
    if (waived) lines.push(`  ${waivedLine(waived)}`);
    const explain = p.after.verdict === "absent" ? p.before : p.after;
    for (const h of explain.hops) lines.push(`    ${hopLine(h)}`);
  }
  if (result.notes.length) {
    lines.push("", "Notes:");
    for (const n of result.notes) lines.push(`  ${n.resource}: ${n.message}`);
  }
  return `${lines.join("\n")}\n`;
}

// Plan strings are untrusted (for_each keys can hold any characters): escape Markdown and
// HTML, stop @-mentions, and keep table cells intact.
const md = (text: string) => mdText(text);
const code = (text: string) => mdCode(text).replaceAll("|", "\\|");

/** GitHub-flavored Markdown for a pull request comment or job summary. */
export function renderMarkdown(result: Result, opts: RenderOptions): string {
  const lines = ["### vpcdiff: reachability", "", summaryLine(result), ""];
  const paths = visiblePaths(result, opts);
  if (!paths.length) lines.push("No reachability changes.", "");
  else {
    lines.push("| | Path | Port | Before | After |", "|---|---|---|---|---|");
    for (const p of paths) lines.push(`| ${ICON[p.change]} ${p.change}${p.outageRisk || driftReverted(p) ? " ⚠️" : ""}${waiverFor(opts.waivers, p) ? " (waived)" : ""} | ${p.from === "internet" ? (p.family === "ipv6" ? "internet (IPv6)" : "internet") : code(p.from)} → ${code(p.to)} | ${p.protocol}/${p.ports} | ${md(outcomeLine(p.before, p.provider, p.direction))} | ${md(outcomeLine(p.after, p.provider, p.direction))} |`);
    lines.push("");
    for (const p of paths) {
      const w = waiverFor(opts.waivers, p);
      if (w) lines.push(`> Waived: ${p.from === "internet" ? "" : `${code(p.from)} → `}${code(p.to)} ${p.protocol}/${p.ports}: ${md(waivedLine(w))}`, "");
    }
    for (const p of paths.filter((x) => x.outageRisk)) lines.push(`> ⚠️ ${p.from === "internet" ? "" : `${code(p.from)} → `}${code(p.to)} ${p.protocol}/${p.ports}: ${md(riskLine(p))}`, "");
    for (const p of paths) {
      const drift = driftLine(p);
      if (drift) lines.push(`> ${driftReverted(p) ? "⚠️ " : ""}${p.from === "internet" ? "" : `${code(p.from)} → `}${code(p.to)} ${p.protocol}/${p.ports}: ${md(drift)}`, "");
    }
    for (const p of paths) {
      const tls = transportLine(p);
      if (tls) lines.push(`> ${transportWeakened(p) ? "⚠️ " : "🔒 "}${code(p.to)} ${p.protocol}/${p.ports}: ${md(tls)}`, "");
    }
    for (const p of paths) {
      const explain = p.after.verdict === "absent" ? p.before : p.after;
      if (!explain.hops.length) continue;
      lines.push(`<details><summary>${p.from === "internet" ? "" : `${htmlText(p.from)} → `}${htmlText(p.to)} ${p.protocol}/${p.ports}: hops (${p.after.verdict === "absent" ? "before" : "after"})</summary>`, "", "| Hop | Decision | Rule |", "|---|---|---|");
      for (const h of explain.hops) lines.push(`| [${h.hop}](${h.doc}) | ${h.decision} | ${md(h.rule)} |`);
      lines.push("", "</details>", "");
    }
  }
  if (result.notes.length) {
    lines.push("<details><summary>Notes</summary>", "");
    for (const n of result.notes) lines.push(`- ${code(n.resource)}: ${md(n.message)}`);
    lines.push("", "</details>", "");
  }
  return `${lines.join("\n")}\n`;
}

export type FailOn = "added" | "changed" | "unknown" | "never";

/** The paths that fail the gate at the `failOn` level, in the result's order. */
export function failingPaths(result: Result, failOn: FailOn, waivers?: Waivers): Path[] {
  // "added" means a new exposure to the internet, or an exposure the plan widens: a rule
  // that goes from one host to 0.0.0.0/0 keeps the path "allowed" on both sides, but it
  // opens the port to more of the internet. A path inside the VPC that the plan opens or
  // cuts counts as "changed": it needs a review, but is often intended.
  const internet = (p: Path) => p.from === "internet";
  if (failOn === "never") return [];
  // `reason` on an allowed path lists sources that some hop could not decide (they are not in
  // `sources`). A new or different one may be a widening that the sources do not show yet, so
  // it counts as one: the gate fails closed.
  const widened = (p: Path) =>
    internet(p) && p.change === "changed" && p.before.verdict === "allowed" && p.after.verdict === "allowed" && (sourcesWiden(p.before.sources, p.after.sources, p.family) || (p.after.reason !== "" && p.after.reason !== p.before.reason));
  // A path that was open and that the engine can no longer decide may have widened: nothing
  // proves it did not, so the default gate fails closed. A new resource whose path is unknown
  // does not count here (that is the `unknown` level), or one unknown value would fail every plan.
  const openThenUnknown = (p: Path) => internet(p) && p.change === "unknown" && p.before.verdict === "allowed" && p.after.verdict === "unknown";
  const added = (p: Path) => (internet(p) && p.change === "added") || widened(p) || openThenUnknown(p);
  const changed = (p: Path) => (p.change === "changed" && !widened(p)) || (!internet(p) && (p.change === "added" || p.change === "removed"));
  const fails = (p: Path) => added(p) || (failOn !== "added" && changed(p)) || (failOn === "unknown" && p.change === "unknown");
  return result.paths.filter((p) => fails(p) && !waiverFor(waivers, p));
}

/** True when the plan adds or widens exposure at or above the `failOn` level. */
export function shouldFail(result: Result, failOn: FailOn, waivers?: Waivers): boolean {
  return failingPaths(result, failOn, waivers).length > 0;
}

/**
 * Exit code policy: 0 when nothing fails the gate; 1 when a path the engine decided fails it;
 * 3 when every failing path is one the engine cannot decide, so CI can tell "this plan opens
 * something" from "this plan needs a person to look" (ADR 0003: unknown is a result).
 */
export function exitCode(result: Result, failOn: FailOn, waivers?: Waivers): 0 | 1 | 3 {
  const failing = failingPaths(result, failOn, waivers);
  if (!failing.length) return 0;
  return failing.every((p) => p.change === "unknown") ? 3 : 1;
}
