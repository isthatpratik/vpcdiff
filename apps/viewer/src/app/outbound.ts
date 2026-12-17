// Paths to the internet (ADR 0013) are computed with every plan, and shown only when the
// person turns them on, like `--egress` in the CLI. Hiding them must also fix the counts.
import type { Change, Result } from "@vpcdiff/engine";

/** The result without outbound paths, with the summary counted again. */
export function withoutOutbound(result: Result): Result {
  const paths = result.paths.filter((p) => p.direction !== "outbound");
  if (paths.length === result.paths.length) return result;
  const summary: Record<Change, number> = { added: 0, removed: 0, changed: 0, unchanged: 0, unknown: 0 };
  for (const p of paths) summary[p.change]++;
  return { ...result, summary, paths };
}

/** How many outbound paths the result has. */
export const outboundCount = (result: Result): number => result.paths.filter((p) => p.direction === "outbound").length;
