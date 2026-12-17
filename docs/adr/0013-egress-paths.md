# 0013: Check paths from the VPC to the internet

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

vpcdiff checks who can reach a resource: from the internet, and from other resources in
the VPC. It does not check what a resource can reach on the internet. A plan that adds
`0.0.0.0/0` egress to a database tier, routes a private subnet through a new NAT gateway,
or gives a server a public address opens a way for data to leave the VPC. Supply chain
attacks in 2026 (for example npm worms that send stolen secrets to an outside server)
depend on such paths. Reviewers cannot see them in a plan diff today.

## Decision

- Add outbound paths from EC2 instances and ECS services to public IPv4 addresses
  (spec: [docs/semantics/egress.md](../semantics/egress.md)). They go through the
  source's egress rules, its subnet NACL, its route, and an internet gateway (with a
  public address) or a public NAT gateway (with its subnet NACL and route).
- Mark them with an optional `Path.direction: "outbound"`. `to` is `"internet"`.
  `Outcome.sources` holds the destinations, so the diff, the change kinds, and the
  "widened" check work without new code. The result format stays `0.2`: the field is
  additive, and only a run with egress turned on gets new paths.
- Opt-in for now: `analyze(plan, { egress: true })`, CLI `--egress`. Most test fixtures
  allow all egress, so turning it on by default would change about 20 `expected.json`
  files, and each change needs an oracle note (AGENTS.md). The default can change in a
  later release, together with those notes and fixtures for NAT gateways.
- The default gate (`added`) does not fail on outbound paths. `changed` does, as for
  paths inside the VPC. Almost every Terraform group allows all egress; failing the
  default gate on it would make users turn vpcdiff off.
- Every target the engine cannot follow (transit gateway, firewall endpoint, peering,
  regional NAT gateway) gives `unknown` with the target named. A path is never guessed
  open or closed.

## Consequences

- Results for plans with egress rules to public addresses grow: one path per source,
  protocol, and port segment. Reports list only changes by default, so unchanged
  outbound paths do not add noise.
- Reports, SARIF, and the viewer must word outbound paths as "can reach" instead of
  "reachable from". That is a separate change.
- IPv6 egress, NAT instances, AWS Network Firewall, and other clouds come later.
