# Changelog

All notable changes. Versions follow [Semantic Versioning](https://semver.org/). The result
format stays `0.2`; new fields are additive (ADR 0011, ADR 0012).

## Unreleased

- Changes made outside Terraform (drift): vpcdiff reads `resource_drift` and says when a
  path was opened or closed outside Terraform. A plan that closes a path someone opened in
  the console gets a warning, "Review before merge", and SARIF rule `VPCD010`. Spec:
  `docs/semantics/drift.md`, ADR 0014. (#196, #194)
- Plans that create a whole network with `terraform-aws-modules/vpc` are decided more
  often. When a `vpc_id` is unknown (the module sets it through a local), the engine
  infers the VPC from resources that AWS requires to be in the same VPC: route table
  associations, routes to an internet gateway, and an instance's subnet and new security
  groups. `count.index` and boolean variables in an expression only choose among the
  named resources. A rule that points at `aws_security_group.x[0]` is now linked (it was
  `unknown`). Fixture `modules-web` changes from `unknown` to `added` (tcp 443), with a
  new written proof. (#192)
- The usual three-AZ `terraform-aws-modules/vpc` network is decided too: route table
  associations that each name one of N subnets, N times, with one route table, give that
  table to every one of the N subnets (a subnet has one association at a time). New
  fixture `modules-web-3az` from a real plan, with a written proof.

## 0.5.1 (2026-12-18)

- The npm package now pins `vpcdiff init` workflows to the release commit. In 0.5.0 the
  publish step built the bundle again without the commit, so `init` wrote the tag with a
  comment to pin it. (#190)

## 0.5.0 (2026-12-17)

- Paths to the internet (egress), opt-in: `--egress` (CLI), `egress` (Action and MCP tool),
  and an Outbound switch in the viewer. Outbound paths go through the egress rules, the
  subnet's network ACL, the route, and an internet gateway or a public NAT gateway. SARIF
  rule VPCD009. They fail only `--fail-on changed`. Spec: `docs/semantics/egress.md`,
  ADR 0013. (#183, #184)
- `vpcdiff init` writes a GitHub workflow for pull requests: pinned actions (vpcdiff to the
  release commit), least-privilege permissions, SARIF upload, no stored credentials. (#186)
- Fixture `egress-nat-opened`: a real plan for paths to the internet, with a written proof.
  (#185)
- `stripKeys` runs in linear time on hostile addresses (CodeQL). (#183)

## 0.4.0 (2026-12-17)

### Engine

- Transport security on load balancer paths: each path from the internet to an `aws_lb`
  reports the listener's TLS. A security policy with `PQ` in its name gives hybrid
  post-quantum key exchange; others, and a listener with no `ssl_policy`, give classical key
  exchange only. It never changes a verdict. Spec: `docs/semantics/transport.md`. (#177)
- Module outputs and inputs are followed when linking resources. (#141)
- An attribute that points at one of several unordered module instances is decided when
  every instance gives the same result. (#142)

### CLI and GitHub Action

- Exit code 3 when the only failing paths are ones the engine cannot decide. The Action has
  a new output, `result`: `pass`, `fail`, or `undecided`. (#161)
- SARIF output (`--format sarif`, Action input `sarif`) for GitHub code scanning, located
  at the resource block whose rule decides the path. Rules VPCD001 to VPCD008. (#164, #179)
- Waivers (`--waivers`, Action input `waivers`): accepted paths with a reason, an owner,
  and an expiry date. They stay in the report and do not fail the check until they expire.
  (#169)
- `vpcdiff mcp`: a read-only MCP server on stdio for coding agents, with one tool,
  `vpcdiff_analyze_plan`. (#171)
- Reports show the TLS of load balancer paths, and list a path whose listener loses
  post-quantum key exchange as "TLS weakened". (#179)

### Viewer and site

- A "Copy waiver" button on a path, and a Transport panel. (#175, #179)
- An integrations section on the landing page, and a security page. (#173)

### Supply chain

- zizmor, OpenSSF Scorecard, and CodeQL run on the repository. Release jobs use no
  dependency cache. pnpm installs only versions older than 7 days, and Dependabot waits
  7 days. (#159)
- Each release attests the Action bundle (`packages/action/dist/index.mjs`) with build
  provenance. The npm package is published from a release only, with provenance. See
  `SECURITY.md`, "Verify a release".
