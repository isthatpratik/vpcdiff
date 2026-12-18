// Plain-language explanations for the viewer: the verdict for a path in one sentence,
// the rule that caused it, what to do next, short definitions for tooltips, and a
// Markdown summary to paste into a pull request. Pure functions of the engine result.
import type { Path, Result, Transport } from "./types.js";
import { transportWeakened } from "./transport.js";
import { isInternet, isOutbound, lanesOf, type CellState, type ColumnKey } from "./lanes.js";
import { exceptOf } from "./sources.js";
export { sourcesText, sourcesWiden, withoutControls } from "./sources.js";

/** Well-known ports, so "tcp/5432" can also say "PostgreSQL". */
const SERVICES: Record<string, string> = {
  "20": "FTP data",
  "21": "FTP",
  "22": "SSH",
  "23": "Telnet",
  "25": "SMTP",
  "53": "DNS",
  "80": "HTTP",
  "110": "POP3",
  "143": "IMAP",
  "443": "HTTPS",
  "445": "SMB",
  "1433": "SQL Server",
  "1521": "Oracle",
  "2049": "NFS",
  "2379": "etcd",
  "3306": "MySQL",
  "3389": "RDP",
  "5432": "PostgreSQL",
  "5601": "Kibana",
  "5672": "AMQP",
  "6379": "Redis",
  "6443": "Kubernetes API",
  "8080": "HTTP alt",
  "8443": "HTTPS alt",
  "9200": "Elasticsearch",
  "11211": "Memcached",
  "27017": "MongoDB",
};

/** The service name for a single well-known port, or undefined for ranges and others. */
export function serviceOf(ports: string): string | undefined {
  return /^\d+$/.test(ports) ? SERVICES[ports] : undefined;
}

/** "tcp/5432 (PostgreSQL)" or "tcp/8000-8100". */
export function portLabel(path: Pick<Path, "protocol" | "ports">): string {
  const svc = serviceOf(path.ports);
  return `${path.protocol}/${path.ports}${svc ? ` (${svc})` : ""}`;
}

/**
 * Who can connect: "any public IPv4 address" or the CIDRs. The engine checks the network
 * path only (not a host firewall or whether a service listens), and IPv4 only, so the
 * words say what the network allows, not who can log in.
 */
export function whoText(sources: string[], family?: "ipv6", provider?: "gcp" | "azure"): string {
  if (!sources.length) return "nobody";
  if (sources.length === 1 && sources[0] === "internet") return family === "ipv6" ? "any public IPv6 address" : "any public IPv4 address";
  const except = family === "ipv6" ? undefined : exceptOf(sources, provider);
  return except ? `any public IPv4 address except ${except.join(", ")}` : sources.join(", ");
}


/** Where a path starts, in a sentence: "the internet" or the source resource. */
export function fromText(path: Pick<Path, "from">): string {
  return isInternet(path) ? "the internet" : path.from;
}

/** A hop's definition for this path's kind: the source column differs inside the VPC. */
export function hopHelp(path: Pick<Path, "from" | "provider"> & Partial<Pick<Path, "direction">>, key: ColumnKey): string {
  if (isOutbound(path) && key === "target") return "Public addresses on the internet that the source can open connections to.";
  if (isOutbound(path) && key === "route") return HOP_HELP["source-route"];
  if (path.provider === "gcp" && GCP_HELP[key]) return GCP_HELP[key];
  if (path.provider === "azure" && AZURE_HELP[key]) return AZURE_HELP[key];
  return key === "source" && !isInternet(path) ? "Where the traffic starts: a resource in the VPC, from its private address." : HOP_HELP[key];
}

/** Azure words for the hops that differ from AWS (docs/semantics/azure.md). */
const AZURE_HELP: Partial<Record<ColumnKey, string>> = {
  "public-ip": "Does the VM's network interface have a Standard public IP address? Without one, the internet cannot address it.",
  route: "Can the reply find its way back? The subnet's routes must send it to the Internet next hop.",
};

/** Google Cloud words for the hops that differ from AWS (docs/semantics/gcp.md). */
const GCP_HELP: Partial<Record<ColumnKey, string>> = {
  "public-ip": "Does the VM have an external IP address (an access_config on its interface)? Without one, the internet cannot address it.",
  route: "Can the reply find its way back? The network needs its default route to the default internet gateway.",
};

/** Short definitions for each hop, for tooltips. Plain words first, the AWS term second. */
export const HOP_HELP: Record<ColumnKey, string> = {
  source: "Where the traffic starts: public addresses on the internet.",
  "public-ip": "Does the target have a public IP address (or an Elastic IP)? Without one, the internet cannot address it.",
  "internet-gateway": "The VPC's door to the internet. The subnet's route table must send 0.0.0.0/0 to it.",
  "nacl-inbound": "Subnet firewall, incoming. Network ACL rules are checked in number order; the first match decides.",
  "security-group": "The resource's own firewall. A port is open only if some rule allows it from the source.",
  target: "The resource the traffic is trying to reach.",
  "nacl-outbound": "Subnet firewall, outgoing. The reply must leave the subnet on an ephemeral port (1024 to 65535).",
  route: "Can the reply find its way back? The subnet's route table needs a route to the internet gateway.",
  "source-security-group": "The source's own firewall, outgoing. A rule must allow the port to the target's group or subnet.",
  "source-route": "Inside the VPC, traffic to the target's subnet must use the local route.",
  "source-nacl-outbound": "The source subnet's firewall, outgoing. Skipped when both are in the same subnet.",
  "target-nacl-inbound": "The target subnet's firewall, incoming. Skipped when both are in the same subnet.",
  "target-nacl-outbound": "The target subnet's firewall for the reply, outgoing, on an ephemeral port (1024 to 65535).",
  "source-nacl-inbound": "The source subnet's firewall for the reply, incoming, on an ephemeral port (1024 to 65535).",
  "target-route": "Can the reply find its way back? The target's route table must use the local route to the source's subnet.",
  "nat-gateway": "A NAT gateway lets private resources open connections to the internet. It must be public, have an Elastic IP, and route to the internet gateway; its subnet's firewall must allow the traffic both ways.",
  nsg: "Azure network security groups: the subnet's, then the network interface's. The lowest priority number that matches decides; both must allow.",
  firewall: "Google Cloud VPC firewall rules of the network. The lowest priority number that matches decides; a deny wins a tie; no match is denied.",
};

/** Short definitions for each decision, for tooltips and the legend. */
export const STATE_HELP: Record<CellState, string> = {
  allow: "Lets this traffic through.",
  partial: "Lets some sources through, not every public address.",
  deny: "Blocks this traffic here.",
  unknown: "vpcdiff could not decide this hop, usually because a value is known only after apply.",
  "not-reached": "Not checked: an earlier hop already blocked the traffic.",
  absent: "Not in the plan on this side: the resource is created or destroyed by the plan.",
};

export const CHANGE_HELP = {
  added: "Paths the plan opens, from the internet or inside the VPC.",
  removed: "Paths the plan closes.",
  changed: "Still reachable, but from different sources.",
  unknown: "Paths vpcdiff could not decide. Check them by hand.",
  outage: "Open paths whose security group or route the plan replaces delete-first. Traffic can drop during the apply.",
} as const;

export type Tone = "danger" | "success" | "warning" | "neutral";

export interface Verdict {
  tone: Tone;
  /** A short headline, for example "Opened to the internet". */
  title: string;
  /** One sentence that says what happens to the path. */
  body: string;
  /** The hop and rule that decide the change, when there is one. */
  cause?: { hop: string; resource: string; rule: string };
  /** What to do next, when there is something to do. */
  action?: string;
  /** A Terraform snippet that fixes the problem, when there is a standard one. */
  snippet?: string;
  /**
   * Sources the engine could not decide on a path it calls reachable. The engine reports
   * them in the path's reason; they are neither allowed nor blocked.
   */
  doubt?: string;
}

/** Ports where exposure to the internet is usually serious: remote admin and data stores. */
const SENSITIVE = new Set(["22", "23", "445", "1433", "1521", "2049", "2379", "3306", "3389", "5432", "5601", "6379", "6443", "9200", "11211", "27017"]);
const CHANGE_RANK: Record<Path["change"], number> = { added: 0, unknown: 1, changed: 2, unchanged: 5, removed: 4 };

/**
 * Sort key for paths, most serious first: opened, then unknown, then changed, then outage
 * risk, then closed, then the rest. Within a group, open to every address before some
 * addresses, and admin or database ports before others.
 */
export function severityOf(path: Path): number {
  // Closing a path that someone opened outside Terraform can break what depends on it.
  const rank = driftReverted(path) ? 3 : path.change === "unchanged" && path.outageRisk?.length ? 3 : CHANGE_RANK[path.change];
  const sources = path.after.verdict === "allowed" ? path.after.sources : path.before.sources;
  const wide = sources.includes("internet") ? 0 : 1;
  // Inside the VPC, a path the plan cuts can break the application, so it ranks with the opened ones.
  if (!isInternet(path) && path.change === "removed") return CHANGE_RANK.added * 4 + 2 + (SENSITIVE.has(path.ports) ? 0 : 1);
  const sensitive = SENSITIVE.has(path.ports) ? 0 : 1;
  return rank * 4 + wide * 2 + sensitive;
}

/** The first hop label where the given side stops the traffic, for "blocked at …". */
function stoppedAt(path: Path, side: "before" | "after"): string | undefined {
  const lanes = lanesOf(path);
  const i = lanes[side].cells.findIndex((c) => c.state === "deny");
  return i >= 0 ? `${lanes.columns[i]?.label} hop` : undefined;
}

/** The verdict for one path, in plain words, with any undecided sources. */
export function verdictOf(path: Path): Verdict {
  const v = baseVerdict(path);
  const doubt = path.change !== "unknown" && path.after.verdict === "allowed" ? path.after.reason : undefined;
  return doubt ? { ...v, doubt } : v;
}

function baseVerdict(path: Path): Verdict {
  const lanes = lanesOf(path);
  const port = portLabel(path);
  const firstChanged = lanes.changed.indexOf(true);
  const causeFrom = (side: "before" | "after", i: number) => {
    const cell = lanes[side].cells[i];
    return cell ? { hop: lanes.columns[i]?.label ?? "", resource: cell.resource, rule: cell.rule } : undefined;
  };
  // A new resource: the decisive hop is the one that lets traffic through or stops it.
  const decisive = (side: "before" | "after") => {
    const cells = lanes[side].cells;
    const deny = cells.findIndex((c) => c.state === "deny");
    if (deny >= 0) return deny;
    return lanes.columns.findIndex((c) => c.key === "security-group" || c.key === "firewall" || c.key === "nsg");
  };

  const from = fromText(path);
  if (isOutbound(path)) return outboundVerdict(path, port, (i) => causeFrom("after", i), firstChanged >= 0 ? firstChanged : decisive("after"));
  if (path.change === "added" && !isInternet(path)) {
    const cause = causeFrom("after", firstChanged >= 0 ? firstChanged : decisive("after"));
    return {
      tone: "warning",
      title: "Opened inside the VPC",
      body: `After this plan, the network lets ${path.from} reach ${path.to} on ${port}.`,
      ...(cause ? { cause } : {}),
      action: `Check that ${path.from} should reach ${path.to} on this port.`,
    };
  }
  if (path.change === "added") {
    const i = firstChanged >= 0 ? firstChanged : decisive("after");
    const cause = causeFrom("after", i);
    return {
      tone: "danger",
      title: path.after.sources.includes("internet") ? "Opened to the internet" : "Opened to some addresses",
      body: `After this plan, the network lets ${whoText(path.after.sources, path.family, path.provider)} reach ${path.to} on ${port}.`,
      ...(cause ? { cause } : {}),
      action:
        path.after.sources.includes("internet")
          ? "If this is not intended, narrow the rule's source to a private range, such as your VPC CIDR."
          : "Check that these source ranges are the ones you mean to allow.",
    };
  }
  if (path.change === "removed") {
    const i = firstChanged >= 0 ? firstChanged : decisive("before");
    const cause = causeFrom("after", i);
    const at = stoppedAt(path, "after");
    const gone = path.after.verdict === "absent" ? `This plan removes ${path.to}, so the path from ${from} on ${port} goes away.` : `After this plan, ${from} can no longer reach ${path.to} on ${port}${at ? `: it is blocked at the ${at}` : ""}.`;
    if (!isInternet(path)) {
      // A path inside the VPC that closes is usually traffic the application needs.
      return { tone: "warning", title: "Cut inside the VPC", body: gone, ...(cause ? { cause } : {}), action: `If ${path.from} still needs ${path.to}, the application can fail after this apply. Check that the cut is intended.` };
    }
    return { tone: "success", title: "Closed", body: gone, ...(cause ? { cause } : {}) };
  }
  if (path.change === "changed") {
    const cause = firstChanged >= 0 ? causeFrom("after", firstChanged) : undefined;
    return {
      tone: "warning",
      title: "Reachable from different sources",
      body: `${path.to} stays reachable on ${port}. Before: ${whoText(path.before.sources, path.family, path.provider)}. After: ${whoText(path.after.sources, path.family, path.provider)}.`,
      ...(cause ? { cause } : {}),
      action: "Check that the new source ranges are the ones you mean to allow.",
    };
  }
  if (path.change === "unknown") {
    const reason = path.after.reason || path.before.reason;
    return {
      tone: "warning",
      title: "Could not decide",
      body: `vpcdiff could not decide whether ${from} can reach ${path.to} on ${port}${reason ? `: ${reason}` : "."}`,
      action: "Check this path by hand. vpcdiff reports unknown instead of guessing.",
    };
  }
  // Unchanged.
  if (path.outageRisk?.length) {
    const res = path.outageRisk.join(", ");
    return {
      tone: "warning",
      title: "Outage risk during the apply",
      body: `${path.to} stays reachable on ${port}, but the plan replaces ${res} by deleting it before creating the new one. Traffic can drop until the new one exists.`,
      action: `Add create_before_destroy to ${res}, so the new one exists before the old one is deleted.${path.outageRisk.some((r) => /^(module\.[^.]+\.)*aws_security_group\./.test(r)) ? " If the group has a fixed name, use name_prefix instead, because AWS does not allow two groups with the same name in a VPC." : ""}`,
      snippet: "lifecycle {\n  create_before_destroy = true\n}",
    };
  }
  if (path.before.verdict === "absent" && path.after.verdict === "blocked") {
    const at = stoppedAt(path, "after");
    const cause = causeFrom("after", decisive("after"));
    return { tone: "neutral", title: "New, and not reachable", body: `This plan creates ${path.to}, and ${from} cannot reach it on ${port}${at ? `: it is blocked at the ${at}` : ""}.`, ...(cause ? { cause } : {}) };
  }
  if (path.after.verdict === "allowed") {
    return { tone: "neutral", title: "No change", body: `${path.to} is reachable on ${port} from ${whoText(path.after.sources, path.family, path.provider)}, before and after this plan.` };
  }
  const at = stoppedAt(path, "after");
  return { tone: "neutral", title: "Stays blocked", body: `${from === "the internet" ? "The internet" : from} cannot reach ${path.to} on ${port}, before or after this plan${at ? `: it is blocked at the ${at}` : ""}.` };
}

/** Wording for a path to the internet (docs/semantics/egress.md): the source reaches out. */
function outboundVerdict(path: Path, port: string, cause: (i: number) => Verdict["cause"], at: number): Verdict {
  const c = cause(at);
  const withCause = c ? { cause: c } : {};
  const dest = (sources: string[]) => whoText(sources);
  switch (path.change) {
    case "added":
      return {
        tone: "warning",
        title: "Opened to the internet (outbound)",
        body: `After this plan, ${path.from} can open connections to ${dest(path.after.sources)} on ${port}.`,
        ...withCause,
        action: `Outbound access is how stolen data and secrets leave a network. If ${path.from} does not need it, remove the egress rule or narrow its destination to the services it calls.`,
      };
    case "removed":
      return {
        tone: "warning",
        title: "Cut from the internet (outbound)",
        body: path.after.verdict === "absent" ? `This plan removes ${path.from}, so its way out on ${port} goes away.` : `After this plan, ${path.from} can no longer open connections to the internet on ${port}.`,
        ...withCause,
        action: `If ${path.from} calls an outside service on this port (a package registry, an API, an update server), it can fail after this apply. Check that the cut is intended.`,
      };
    case "changed":
      return { tone: "warning", title: "Reaches different addresses (outbound)", body: `${path.from} can still open connections on ${port}. Before: ${dest(path.before.sources)}. After: ${dest(path.after.sources)}.`, ...withCause, action: "Check that the new destinations are the ones you mean to allow." };
    case "unknown": {
      const reason = path.after.reason || path.before.reason;
      return { tone: "warning", title: "Could not decide", body: `vpcdiff could not decide whether ${path.from} can reach the internet on ${port}${reason ? `: ${reason}` : "."}`, action: "Check this path by hand. vpcdiff reports unknown instead of guessing." };
    }
    default:
      return path.after.verdict === "allowed"
        ? { tone: "neutral", title: "No change", body: `${path.from} can open connections to ${dest(path.after.sources)} on ${port}, before and after this plan.` }
        : { tone: "neutral", title: "Stays blocked", body: `${path.from} cannot reach the internet on ${port}, before or after this plan.` };
  }
}

const CHANGE_WORD: Record<Path["change"], string> = { added: "New exposure", removed: "Closed", changed: "Sources changed", unknown: "Unknown", unchanged: "No change" };
const INTERNAL_WORD: Partial<Record<Path["change"], string>> = { added: "Opened inside the VPC", removed: "Cut inside the VPC" };
const OUTBOUND_WORD: Partial<Record<Path["change"], string>> = { added: "Outbound opened", removed: "Outbound cut", changed: "Outbound changed" };

/**
 * Inline code that a value cannot close early: the fence is one backtick longer than any
 * run of backticks inside. Resource addresses can hold any characters (for_each keys).
 */
export function mdCode(value: string): string {
  const text = value.replace(/[\r\n]+/g, " ");
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * Plain text that is safe to paste as Markdown: Markdown and HTML characters are escaped,
 * and a zero-width space after "@" stops GitHub from notifying anyone.
 */
export function mdText(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_{}[\]()<>#+!|~]/g, (c) => `\\${c}`)
    .replace(/@/g, "@\u200b")
    // A bare URL becomes a link on GitHub: a zero-width space stops it.
    .replace(/\b(https?|ftp):\/\//gi, "$1:\u200b//")
    .replace(/\bwww\./gi, "www\u200b.");
}

/**
 * Text for a place where the Markdown renderer does not run: inside a raw HTML block such
 * as the `<summary>` of a `<details>`. A line that starts with `<details>` is an HTML
 * block, so backticks and backslashes mean nothing there and `<` would start a real tag.
 * Escapes the four HTML characters, then breaks mentions and bare URLs like `mdText`.
 */
export function htmlText(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replace(/@/g, "@\u200b")
    .replace(/\b(https?|ftp):\/\//gi, "$1:\u200b//")
    .replace(/\bwww\./gi, "www\u200b.");
}

/** The one-line title of a path inside `<summary>`: HTML, with every plan string escaped. */
export function pathSummaryHtml(path: Path): string {
  const from = isInternet(path) ? (path.family === "ipv6" ? "internet (IPv6)" : "internet") : `<code>${htmlText(path.from)}</code>`;
  return `<b>${htmlText(headline(path))}</b> · ${from} → <code>${htmlText(path.to)}</code> ${htmlText(portLabel(path))}`;
}

/** The answer for one side of a path, in words that read before → after. */
export function sideWord(path: Path, side: "before" | "after"): string {
  const v = path[side].verdict;
  if (v === "absent") return side === "before" ? "New resource" : "Removed";
  return v === "allowed" ? "Reachable" : v === "blocked" ? "Blocked" : "Unknown";
}

/** "Blocked → Reachable", or "Stays reachable" when both sides are reachable. */
export function changeWords(path: Path): string {
  if (path.before.verdict === "allowed" && path.after.verdict === "allowed") return "Stays reachable";
  if (path.before.verdict === "blocked" && path.after.verdict === "blocked") return "Stays blocked";
  return `${sideWord(path, "before")} → ${sideWord(path, "after")}`;
}

export interface PlanVerdict {
  tone: Tone;
  /** What to do with the pull request, for example "Fix before merge". */
  title: string;
  /** Why, in one short line. */
  detail: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One answer for the whole plan, from the most serious finding down. It never says
 * "safe": with nothing opened it says "No new exposure", within the engine's scope.
 */
export function planVerdict(result: Result): PlanVerdict {
  const s = result.summary;
  const risky = result.paths.filter((p) => p.outageRisk?.length).length;
  const count = (f: (p: Path) => boolean) => result.paths.filter(f).length;
  const opened = count((p) => p.change === "added" && isInternet(p));
  const openedInside = count((p) => p.change === "added" && !isInternet(p) && !isOutbound(p));
  const cutInside = count((p) => p.change === "removed" && !isInternet(p) && !isOutbound(p));
  const outOpened = count((p) => (p.change === "added" || p.change === "changed") && isOutbound(p));
  const outCut = count((p) => p.change === "removed" && isOutbound(p));
  const changedIn = count((p) => p.change === "changed" && !isOutbound(p));
  const weakTls = count((p) => transportWeakened(p));
  const reverted = count((p) => driftReverted(p));
  if (opened) {
    const wide = count((p) => p.change === "added" && p.after.sources.includes("internet"));
    const families = new Set(result.paths.filter((p) => p.change === "added" && p.after.sources.includes("internet")).map((p) => p.family ?? "ipv4"));
    const any = families.size === 1 && families.has("ipv6") ? "any public IPv6 address" : families.size === 1 ? "any public IPv4 address" : "any public address";
    return { tone: "danger", title: "Fix before merge", detail: wide ? `${plural(wide, "path opens", "paths open")} to ${any}` : `${plural(opened, "path opens", "paths open")} to some addresses` };
  }
  if (s.unknown) return { tone: "warning", title: "Check by hand", detail: `vpcdiff could not decide ${plural(s.unknown, "path", "paths")}` };
  if (risky || s.changed || openedInside || cutInside || weakTls || outOpened || outCut || reverted) {
    const parts = [
      reverted ? `${plural(reverted, "path opened outside Terraform closes", "paths opened outside Terraform close")}` : "",
      cutInside ? `${plural(cutInside, "path", "paths")} inside the VPC ${cutInside === 1 ? "is" : "are"} cut` : "",
      openedInside ? `${plural(openedInside, "path opens", "paths open")} inside the VPC` : "",
      risky ? plural(risky, "outage risk", "outage risks") : "",
      changedIn ? plural(changedIn, "path changes sources", "paths change sources") : "",
      weakTls ? `${plural(weakTls, "path loses", "paths lose")} post-quantum TLS` : "",
      outOpened ? `${plural(outOpened, "way out to the internet opens or changes", "ways out to the internet open or change")}` : "",
      outCut ? `${plural(outCut, "way out to the internet is", "ways out to the internet are")} cut` : "",
    ].filter(Boolean);
    return { tone: "warning", title: "Review before merge", detail: parts.join(" · ") };
  }
  return { tone: "success", title: "No new exposure", detail: s.removed ? `${plural(s.removed, "path closes", "paths close")}; nothing new opens` : "Nothing new opens to the internet" };
}

/** The headline word for a path: the change, or the outage risk on an unchanged path. */
function headline(path: Path): string {
  if (path.change === "unchanged" && path.outageRisk?.length) return verdictOf(path).title;
  return (isOutbound(path) && OUTBOUND_WORD[path.change]) || (!isInternet(path) && INTERNAL_WORD[path.change]) || CHANGE_WORD[path.change];
}

/** One path as Markdown, to paste into a pull request comment. */
export function pathMarkdown(path: Path): string {
  const v = verdictOf(path);
  const lines = [`**${headline(path)}** · ${isInternet(path) ? (path.family === "ipv6" ? "internet (IPv6)" : "internet") : mdCode(path.from)} → ${mdCode(path.to)} ${portLabel(path)}`, "", mdText(v.body)];
  if (v.doubt) lines.push("", `**Partly undecided:** ${mdText(v.doubt)}`);
  if (v.cause && v.cause.rule) lines.push("", `Decided at the ${v.cause.hop} hop: ${mdCode(v.cause.rule)}`);
  if (v.action) lines.push("", mdText(v.action));
  if (v.snippet) lines.push("", "```hcl", v.snippet, "```");
  const tls = transportLine(path);
  if (tls) lines.push("", mdText(tls));
  const drift = driftLine(path);
  if (drift) lines.push("", `${driftReverted(path) ? "**Changed outside Terraform:** " : ""}${mdText(drift)}`);
  return lines.join("\n");
}

/** What the engine checks, for the scope line in the viewer and the Markdown. */
export const SCOPE = "AWS paths from the internet (IPv4 and IPv6), inside the VPC (IPv4), and, when turned on, to the internet (IPv4); Google Cloud paths from the internet to VMs and Cloud SQL (IPv4); Azure paths from the internet to VMs (IPv4)";

/**
 * The whole plan as Markdown: the counts, the scope, every path that changes or carries a
 * risk (most serious first), and what is not modeled. `meta` adds a footer so a reviewer
 * can reproduce the result.
 */
export function planMarkdown(name: string, result: Result, meta?: { version?: string; sha256?: string }): string {
  const s = result.summary;
  const risky = result.paths.filter((p) => p.outageRisk?.length).length;
  const pv = planVerdict(result);
  const out = [`### vpcdiff · ${mdText(name)}`, "", `**${pv.title}:** ${pv.detail}.`, "", `${s.added} opened · ${s.removed} closed · ${s.changed} changed · ${s.unknown} unknown${risky ? ` · ${risky} outage risk` : ""}`, "", `Scope: ${SCOPE}.${result.notes.length ? ` ${result.notes.length} not modeled yet (listed below).` : ""}`];
  const items = result.paths
    .filter((p) => p.change !== "unchanged" || p.outageRisk?.length || transportChanged(p) || p.drift)
    .toSorted((a, b) => severityOf(a) - severityOf(b) || (a.id < b.id ? -1 : 1))
    .map((p) => {
      const [, ...rest] = pathMarkdown(p).split("\n");
      return `<details><summary>${pathSummaryHtml(p)}</summary>\n${rest.join("\n")}\n\n</details>`;
    });
  out.push("", items.length ? items.join("\n\n") : "No path changes.");
  if (result.notes.length) {
    out.push("", "Not modeled yet:", ...result.notes.map((n) => `- ${mdCode(n.resource)}: ${mdText(n.message)}`));
  }
  if (meta?.version || meta?.sha256) {
    out.push("", `<sub>vpcdiff ${mdText(meta.version ?? "")}${meta.sha256 ? ` · plan sha256 ${meta.sha256.slice(0, 16)}` : ""}</sub>`);
  }
  return out.join("\n");
}

/* ---- Transport security (docs/semantics/transport.md, ADR 0012) ---- */

export const KEY_EXCHANGE_TEXT: Record<Transport["keyExchange"], string> = {
  "hybrid-pq": "hybrid post-quantum key exchange",
  classical: "classical key exchange only",
  none: "not encrypted (HTTP)",
  "not-terminated": "TLS not terminated at the load balancer",
  unknown: "key exchange unknown",
};

/** True when the plan changes the listener's key exchange or policy on this path. */
export function transportChanged(path: Pick<Path, "transport">): boolean {
  const b = path.transport?.before;
  const a = path.transport?.after;
  if (!b && !a) return false;
  return b?.keyExchange !== a?.keyExchange || b?.policy !== a?.policy;
}

const sideText = (t: Transport) => `${KEY_EXCHANGE_TEXT[t.keyExchange]}${t.policy ? ` (${t.policy})` : ""}`;

/** One line for reports, or undefined when the path has no transport. */
export function transportLine(path: Pick<Path, "transport">): string | undefined {
  const b = path.transport?.before;
  const a = path.transport?.after;
  if (!a) return b ? `TLS before the plan: ${sideText(b)}` : undefined;
  if (!b || !transportChanged(path)) return `TLS: ${sideText(a)}`;
  return `TLS ${transportWeakened(path) ? "weakened" : "changed"}: ${sideText(b)} before, ${sideText(a)} after`;
}

/* ---- Changes outside Terraform (docs/semantics/drift.md, ADR 0014) ---- */

/** How a change made outside Terraform moved a path: opened, closed, or changed it. */
export function driftKind(path: Pick<Path, "drift" | "before">): "opened" | "closed" | "changed" | undefined {
  const d = path.drift;
  if (!d) return undefined;
  if (path.before.verdict === "allowed" && d.verdict !== "allowed") return "opened";
  if (d.verdict === "allowed" && path.before.verdict !== "allowed") return "closed";
  return "changed";
}

/** True when the plan closes a path that was opened outside Terraform: something may depend on it. */
export function driftReverted(path: Pick<Path, "drift" | "before" | "after">): boolean {
  return driftKind(path) === "opened" && path.after.verdict !== "allowed";
}

/** One line for reports, or undefined when no change outside Terraform touches the path. */
export function driftLine(path: Pick<Path, "drift" | "before" | "after" | "direction">): string | undefined {
  const kind = driftKind(path);
  if (!kind) return undefined;
  if (kind === "opened") {
    return driftReverted(path)
      ? "This path was opened outside Terraform (it is not in the saved state), and this plan closes it. Something may depend on it, for example an emergency fix made in the console. Check before you apply, or add it to the configuration."
      : "This path was opened outside Terraform (it is not in the saved state), and this plan keeps it.";
  }
  if (kind === "closed") return path.after.verdict === "allowed" ? "This path was closed outside Terraform, and this plan opens it again." : "This path was closed outside Terraform.";
  const d = path.drift as NonNullable<Path["drift"]>;
  return `A change outside Terraform changed this path: the saved state gives ${d.verdict}${d.verdict === "allowed" ? ` ${path.direction === "outbound" ? "to" : "from"} ${d.sources.join(", ")}` : ""}.`;
}
