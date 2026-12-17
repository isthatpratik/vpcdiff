// Waivers: paths a team has reviewed and accepts, so they stop failing the gate. Each waiver
// names its reason, owner, and an expiry date: an accepted exposure gets looked at again.
// Waivers never change what the engine reports; they only change the exit code and mark
// the path as waived in the report.

import type { Path } from "@vpcdiff/engine";

export interface Waiver {
  /** A path id, for example `internet->aws_lb.web:tcp:443`. `*` matches any run of characters. */
  path: string;
  reason: string;
  owner: string;
  /** Last day the waiver applies, `YYYY-MM-DD` (UTC). */
  expires: string;
}

export interface Waivers {
  active: Waiver[];
  expired: Waiver[];
}

export class WaiverError extends Error {}

const KEYS = new Set(["path", "reason", "owner", "expires"]);
const MAX_WAIVERS = 1000;
const MAX_TEXT = 500;

/** Parses a waivers file (JSON). `today` is `YYYY-MM-DD`. Throws WaiverError on any problem. */
export function parseWaivers(text: string, today: string): Waivers {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new WaiverError("the waivers file is not valid JSON");
  }
  const list = (data as { waivers?: unknown } | null)?.waivers;
  if (!Array.isArray(list)) throw new WaiverError('expected an object with a "waivers" array');
  if (list.length > MAX_WAIVERS) throw new WaiverError(`more than ${MAX_WAIVERS} waivers`);
  const out: Waivers = { active: [], expired: [] };
  for (const [i, raw] of list.entries()) {
    const at = `waivers[${i}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new WaiverError(`${at} is not an object`);
    for (const key of Object.keys(raw)) if (!KEYS.has(key)) throw new WaiverError(`${at} has an unknown key "${key}"`);
    const w = raw as Record<string, unknown>;
    for (const key of KEYS) {
      const v = w[key];
      if (typeof v !== "string" || !v.trim()) throw new WaiverError(`${at}.${key} must be a non-empty string`);
      if (v.length > MAX_TEXT) throw new WaiverError(`${at}.${key} is longer than ${MAX_TEXT} characters`);
      // No terminal escape sequences or line breaks reach the report through a waiver.
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f-\u009f]/.test(v)) throw new WaiverError(`${at}.${key} has a control character`);
    }
    const waiver = { path: w.path, reason: w.reason, owner: w.owner, expires: w.expires } as Waiver;
    if (!validDate(waiver.expires)) throw new WaiverError(`${at}.expires must be a date as YYYY-MM-DD`);
    if (waiver.path.replaceAll("*", "") === "") throw new WaiverError(`${at}.path must name a path, not only *`);
    (waiver.expires < today ? out.expired : out.active).push(waiver);
  }
  return out;
}

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** True when `pattern` (with `*` wildcards) matches all of `id`. Linear time, no regular expressions. */
export function matches(pattern: string, id: string): boolean {
  const parts = pattern.split("*");
  const head = parts[0] ?? "";
  const tail = parts.at(-1) ?? "";
  if (parts.length === 1) return pattern === id;
  if (!id.startsWith(head) || !id.endsWith(tail) || id.length < head.length + tail.length) return false;
  let at = head.length;
  const end = id.length - tail.length;
  for (const part of parts.slice(1, -1)) {
    const i = id.indexOf(part, at);
    if (i < 0 || i + part.length > end) return false;
    at = i + part.length;
  }
  return true;
}

/** The first active waiver that matches the path, if any. */
export function waiverFor(waivers: Waivers | undefined, path: Pick<Path, "id">): Waiver | undefined {
  return waivers?.active.find((w) => matches(w.path, path.id));
}
