# 0012: Report transport security on load balancer paths

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Post-quantum migration has deadlines in 2027 (CNSA 2.0 from January 1, 2027; Cloudflare
and AWS plan full coverage by the end of 2027). AWS load balancers offer hybrid ML-KEM key
exchange through security policies with `PQ` in the name, but Terraform listeners without
`ssl_policy` get `ELBSecurityPolicy-2016-08`, which is classical. Reviewers cannot see this
in a plan diff today.

## Decision

- Add an optional `Path.transport` with the listener, protocol, policy, and key exchange on
  each side (spec: [docs/semantics/transport.md](../semantics/transport.md)). Additive: the
  result format stays `0.2`, and a result without load balancer listeners is byte for byte
  the same.
- Transport never changes a verdict or a path's `change`. It is a property of the path, not
  a path.
- The gate does not use it yet. SARIF reports it (VPCD007 note, VPCD008 warning). A
  `--fail-on` level for it can come later, once users have seen the findings.
- The rule is the policy name, as the AWS documentation states it. No cipher tables are
  copied into the engine.

## Consequences

- A new AWS policy family with `PQ` in its name is recognized without a code change; a new
  naming scheme would need one.
- Other clouds and CloudFront come later; until then their paths have no transport.
