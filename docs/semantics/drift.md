# Paths changed outside Terraform (drift)

Status: spec for issue #194, [ADR 0014](../adr/0014-drift-paths.md).

## Problem

Someone opens a path in the AWS console, for example an emergency security group rule.
The next `terraform plan` refreshes the state, sees the rule, and plans to remove it,
because the configuration does not have it. The plan diff shows one rule removed. Nothing
in it says that the rule exists only because a person added it, maybe for traffic that
production now depends on. Terraform prints the drift above the plan, where reviewers
rarely look. Applying such a plan can cause an outage.

The reverse also happens: someone closes a path outside Terraform (for example during an
incident), and the plan opens it again.

## Source

`terraform show -json` gives `resource_drift`: "a description of the changes Terraform
detected when it compared the most recent state to the prior saved state". It "uses the
same object structure as `resource_changes`".
Source: <https://developer.hashicorp.com/terraform/internals/json-format>

In a drift entry, `change.before` is the saved state and `change.after` is the refreshed
state. The `before` of `resource_changes` is the refreshed state too, so it matches the
`after` of the drift entry.

## Behavior

1. The engine builds a third model, **recorded**: the `before` model, with each resource
   in `resource_drift` replaced by its `change.before`. A drift entry whose `before` is
   null (the object did not exist in the saved state) removes the resource from the
   recorded model. One whose `after` is null (deleted outside Terraform) adds it back
   from `change.before`.
2. Recorded and before are analyzed with the same rules and the same options (egress,
   pins) as before and after.
3. For each reported path, the engine compares the recorded outcome with the before
   outcome. When they differ in verdict, or in sources for an allowed path, the path gets
   an optional field `drift` with the recorded outcome's `verdict` and `sources`. A path
   that exists only in the recorded model, and not before or after, is not reported.
4. A plan with no `resource_drift` (for example one made with `-refresh=false`) gives no
   `drift` fields. The result is the same as without this feature, byte for byte.

## Words

- `drift.verdict` is `blocked` or `absent` and before is `allowed`: **opened outside
  Terraform**. When the plan's after is not `allowed`, the report says that the plan
  **closes a path that was opened outside Terraform**, and that someone may depend on it.
- `drift.verdict` is `allowed` and before is not: **closed outside Terraform**. When
  after is `allowed`, the plan opens it again.
- Other differences (sources, unknown): **changed outside Terraform**.

## Gate

Status: the engine part (behavior 1 to 4) is in #196. The report wording, the order, and
SARIF rule VPCD010 below come in the next change for #194.

Drift does not change `change` or the gate. A path closed by the plan is still `removed`.
Reports list drift paths first among removed paths, with a warning line, and SARIF gives
rule VPCD010 (warning) for "closes a path opened outside Terraform".

## Limits

- Drift in a resource that the engine does not model is not seen.
- A rule created outside Terraform on a security group whose rules Terraform manages as
  separate resources is not drift: Terraform does not know about it, refresh does not
  report it, and the plan does not remove it.
