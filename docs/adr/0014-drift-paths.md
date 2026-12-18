# 0014: Show paths that were changed outside Terraform

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

A plan that removes a security group rule looks harmless in review. When the rule was
added in the console (an emergency fix, a debug session), production may depend on it,
and applying the plan cuts the traffic. Terraform reports such drift above the plan, and
reviewers miss it. Write-ups of real incidents describe this case (a "fix drift" apply
that took down production). vpcdiff already sees the path as `removed`, because the
plan's `before` is the refreshed state, but it does not say why the path exists.

## Decision

- Read `resource_drift` from the plan and build a third model, the state that Terraform
  saved before refresh (spec: [docs/semantics/drift.md](../semantics/drift.md)).
- Add an optional `Path.drift` with the saved state's verdict and sources, only when it
  differs from `before`. The result format stays `0.2`: the field is additive, and a plan
  without drift gives the same bytes as before.
- No change to `change` kinds or to the gate. Reports and SARIF (VPCD010, warning) call
  out a plan that closes a path opened outside Terraform.

## Consequences

- One more analysis per plan with drift. Plans without drift cost nothing more.
- Test plans with drift are synthetic: a real refresh needs real cloud access, which
  this project never uses (AGENTS.md). Their oracle notes are written proofs.
