import { describe, expect, it } from "vitest";
import { matches, parseWaivers, waiverFor, WaiverError } from "./waivers.ts";

const w = (over: object = {}) => ({ path: "internet->aws_lb.web:tcp:443", reason: "public site", owner: "@web-team", expires: "2027-06-30", ...over });
const file = (...list: unknown[]) => JSON.stringify({ waivers: list });

describe("waivers", () => {
  it("splits active and expired waivers by date, the expiry day still active", () => {
    const r = parseWaivers(file(w(), w({ path: "a", expires: "2026-12-16" }), w({ path: "b", expires: "2026-12-17" })), "2026-12-17");
    expect(r.active.map((x) => x.path)).toEqual(["internet->aws_lb.web:tcp:443", "b"]);
    expect(r.expired.map((x) => x.path)).toEqual(["a"]);
  });

  it("rejects files with missing fields, unknown keys, bad dates, or match-everything paths", () => {
    const bad = (text: string) => expect(() => parseWaivers(text, "2026-12-17")).toThrow(WaiverError);
    bad("not json");
    bad("[]");
    bad(file("x"));
    bad(file(w({ reason: "" })));
    bad(file(w({ owner: 3 })));
    bad(file(w({ extra: true })));
    bad(file(w({ expires: "2027-02-30" })));
    bad(file(w({ expires: "30/06/2027" })));
    bad(file(w({ path: "**" })));
    bad(file(w({ reason: "x".repeat(501) })));
    bad(file(w({ reason: "ok\u001b[2Jcleared" })));
    bad(file(w({ owner: "a\nb" })));
  });

  it("matches * as any run of characters, against the whole id", () => {
    expect(matches("internet->aws_lb.*:tcp:443", "internet->aws_lb.web:tcp:443")).toBe(true);
    expect(matches("internet->aws_lb.*:tcp:443", "internet->aws_lb.web:tcp:4430")).toBe(false);
    expect(matches("internet->aws_lb.web:tcp:443", "internet->aws_lb.web:tcp:443")).toBe(true);
    expect(matches("internet->aws_lb.web", "internet->aws_lb.web:tcp:443")).toBe(false);
    expect(matches("*->aws_instance.db:*", "aws_instance.app->aws_instance.db:tcp:5432")).toBe(true);
    expect(matches("a*b*c", "abc")).toBe(true);
    expect(matches("a*b*c", "ac")).toBe(false);
    expect(matches("ab*ba", "aba")).toBe(false);
  });

  it("stays fast on a hostile pattern", () => {
    const start = performance.now();
    expect(matches(`${"*a".repeat(200)}b`, "a".repeat(20000))).toBe(false);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("finds the first active waiver for a path and ignores expired ones", () => {
    const r = parseWaivers(file(w({ path: "internet->*", expires: "2020-01-01" }), w()), "2026-12-17");
    expect(waiverFor(r, { id: "internet->aws_lb.web:tcp:443" })?.owner).toBe("@web-team");
    expect(waiverFor(r, { id: "internet->aws_instance.db:tcp:5432" })).toBeUndefined();
    expect(waiverFor(undefined, { id: "x" })).toBeUndefined();
  });
});
