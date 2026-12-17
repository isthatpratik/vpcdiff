// "Copy waiver": one entry for a waivers file (packages/cli/src/waivers.ts), for a path the
// reviewer means to keep. The reason and owner are placeholders to fill in; the expiry is
// 90 days out, so an accepted path is looked at again.

import type { Path } from "@vpcdiff/engine";

/** Days a copied waiver lasts before the check fails again. */
export const WAIVER_DAYS = 90;

/** `today` is `YYYY-MM-DD` (UTC). */
export function waiverEntry(path: Pick<Path, "id">, today: string): string {
  const expires = new Date(Date.parse(`${today}T00:00:00Z`) + WAIVER_DAYS * 86_400_000).toISOString().slice(0, 10);
  return `${JSON.stringify({ path: path.id, reason: "Why this path is intended", owner: "@team", expires }, null, 2)},\n`;
}
