import { describe, expect, it } from "vitest";
import { parseWaivers } from "../../../../packages/cli/src/waivers.ts";
import { waiverEntry } from "./waiver.ts";

describe("copy waiver", () => {
  it("makes an entry that the waivers parser accepts, expiring in 90 days", () => {
    const entry = waiverEntry({ id: "internet->aws_lb.web:tcp:443" }, "2026-12-17");
    const file = `{ "waivers": [${entry.trim().replace(/,$/, "")}] }`;
    const parsed = parseWaivers(file, "2026-12-17");
    expect(parsed.active).toEqual([{ path: "internet->aws_lb.web:tcp:443", reason: "Why this path is intended", owner: "@team", expires: "2027-03-17" }]);
  });

  it("keeps a hostile path id inside one JSON string", () => {
    const entry = waiverEntry({ id: 'internet->aws_lb.x["a\\"}, {"path": "*"]:tcp:443' }, "2026-12-17");
    const parsed = JSON.parse(entry.trim().replace(/,$/, "")) as { path: string };
    expect(parsed.path).toBe('internet->aws_lb.x["a\\"}, {"path": "*"]:tcp:443');
  });
});
