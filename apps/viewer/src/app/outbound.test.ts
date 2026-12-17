import { analyze } from "@vpcdiff/engine";
import { describe, expect, it } from "vitest";
import { network, plan, sgRule } from "../../../../packages/engine/src/testkit.ts";
import { outboundCount, withoutOutbound } from "./outbound.ts";

const sg = { type: "aws_security_group", name: "app", after: { id: "sg-1", ingress: [sgRule(443, 443, ["0.0.0.0/0"])], egress: [sgRule(443, 443, ["0.0.0.0/0"])] } };

describe("outbound paths in the viewer", () => {
  it("hides them and counts the summary again", () => {
    const full = analyze(plan(network({ sg })), { egress: true });
    expect(outboundCount(full)).toBe(1);
    const shown = withoutOutbound(full);
    expect(outboundCount(shown)).toBe(0);
    expect(shown).toEqual(analyze(plan(network({ sg }))));
  });

  it("returns the same object when there is nothing to hide", () => {
    const r = analyze(plan(network({ sg })));
    expect(withoutOutbound(r)).toBe(r);
  });
});
