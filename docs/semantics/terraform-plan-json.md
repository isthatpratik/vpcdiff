# Terraform plan JSON

Input is the output of `terraform show -json <planfile>`.
Source for every field below: <https://developer.hashicorp.com/terraform/internals/json-format>

## Fields the engine reads

- `format_version`: the format version. The engine accepts major version `1`.
- `resource_changes[]`: one entry per resource instance, with `address`, `mode`,
  `type`, `name`, and `change`.
- `change.actions`: one of `["no-op"]`, `["create"]`, `["read"]`, `["update"]`,
  `["delete", "create"]`, `["create", "delete"]`, or `["delete"]`. The two lists with
  both `delete` and `create` are replacements.
- `change.before` and `change.after`: the object before and after the action.
  `before` is `null` for `create`, and `after` is `null` for `delete`.
- `change.after_unknown`: same shape as `after`. Every leaf whose value is known only
  after apply is `true`. Known leaves are omitted.
- `change.replace_paths`: the attribute paths that caused a replacement.
- `resource_drift[]`: the same shape as `resource_changes`, for changes made outside
  Terraform. `change.before` is the saved state and `change.after` the refreshed state.
  A path whose saved outcome differs gets `drift` ([drift.md](drift.md)).

## Engine behavior

- **Before model:** built from `change.before` of every managed resource that is not
  being created.
- **After model:** built from `change.after` of every managed resource that is not
  being deleted, combined with `change.after_unknown`.
- **Unknown values:** a value marked in `after_unknown` is unknown. If a hop depends
  on it, the result is `unknown`, and the reason names the resource address and the
  attribute path (ADR 0003).
- **References that resolve at apply time.** In a create-only plan, IDs such as
  `vpc_id` are unknown. The engine links resources through the `configuration`
  section's `references` instead of through ID values.
- **Known limit: literal IDs beside references in an unknown list** (issue #197).
  Terraform marks a whole set as unknown when one element is unknown, so
  `vpc_security_group_ids = [aws_security_group.app.id]` shows only
  `after_unknown: true`. The configuration lists the references of an expression, never
  the literal values in it. So `concat([aws_security_group.app.id], ["sg-0abc"])` and
  `[aws_security_group.app.id]` look the same in the plan JSON, and the engine reads both
  as the one referenced group. When such a literal group allows more than the referenced
  groups, the engine can report a path as blocked that the applied plan opens. The engine
  accepts this limit: treating every unknown list as undecided would make most create
  plans `unknown`. The limit applies only while the list is unknown. The next plan after
  apply shows the real IDs, and the engine decides from them. A list that takes extra IDs
  from a variable (`concat([aws_security_group.app.id], var.extra_groups)`) is not
  affected: the variable is a reference that is not a resource, so the engine returns
  `unknown`.
- **Module outputs and inputs** (issue #140). A reference such as `module.net.subnet_id`
  points at a module output, and `var.vpc_id` inside a module points at a module input.
  The plan hides the value, but `configuration` keeps the expression's references: the
  output's references inside the module (`configuration...module_calls.net.module.outputs`)
  and the input's references in the call (`module_calls.web.expressions`). The engine
  follows them, through any number of levels, until it reaches resources, and then links
  as before. Rules:
  - A resource reference keeps its module path, with the instance key that the
    reference writes (`module.net[0].aws_subnet.a`).
  - Terraform lists the bare module (`module.net`) beside every output reference. The
    engine ignores it when a more specific reference exists.
  - It decides at once when the references lead to exactly one resource instance.
  - A list output indexed with `[0]` over a resource with several instances
    (`module.vpc.public_subnets[0]`) names one of them, but the plan does not say in
    which order the module lists them. The engine then tries each instance as the
    answer (at most 8 combinations). It decides only when every combination gives the
    same paths and verdicts. The result then has a note on the resource: "could be any
    of N resources ... all N give the same result, and the hops shown are for X". When
    the combinations differ, or there are more than 8, the path stays `unknown`.
  - `local.*`, `data.*`, `each.*`, `count.*`, a variable that the call does not set, and
    a reference to a module or output that does not exist stay as they are, so the
    attribute is `unknown` with a reason. The plan does not contain locals at all, so a
    module that links resources through a local (for example `local.vpc_id` in
    `terraform-aws-modules/vpc`) is `unknown` when the linked resources are created in
    the same plan. When they already exist, their IDs are known and no reference is needed.
    The next rule decides many of these plans.
- **Selectors** (issue #192). An expression such as
  `element(aws_route_table.public[*].id, var.multiple ? count.index : 0)` also lists
  `count.index` and `var.multiple`. They only choose among the named resources: an ID is a
  string, and `count.index` is a number. So `count.index`, and a variable whose value is a
  known boolean, do not make the attribute `unknown` when the engine resolves the
  attribute to one resource. For a list attribute (`vpc_security_group_ids`), a selector
  picks some of the named resources, so the list is known only when it names exactly one.
  Everywhere else (for example a rule's list of source
  groups), a selector still counts as an unknown value. A module variable's value is the
  call's constant, or the variable's `default` when the call does not set it. A root
  variable's value is in the plan's `variables`. This keeps the assumption that the
  engine already makes for references: an expression that names resources gives one of
  them, not a literal ID written beside them. Two limits keep it sound: when a selector
  chooses, a named resource of another type (`var.x ? aws_subnet.a.id : aws_network_interface.e.subnet_id`)
  makes the attribute `unknown`, two attributes of one resource
  (`var.x ? aws_vpc.a.default_route_table_id : aws_vpc.a.main_route_table_id`) make it
  `unknown`, and the next rule does not apply.
- **The bare resource beside an indexed reference.** For
  `security_group_id = aws_security_group.this[0].id`, Terraform lists
  `aws_security_group.this[0].id`, `aws_security_group.this[0]`, and
  `aws_security_group.this`. The bare name is dropped when an indexed reference to the
  same resource exists, so the attribute names one resource. It is not dropped when the
  expression has a selector: `aws_route_table.private[count.index]` also gives only the
  bare name.
- **Associations over several subnets.** `aws_route_table_association.public` with
  `count = 3` and `subnet_id = element(aws_subnet.public[*].id, count.index)` names one
  of three subnets per association, and the plan does not say which. A subnet "can only
  be associated with one route table at a time", so three associations over the same
  three subnets name each subnet exactly once. When all of them name one route table,
  each of the three subnets uses it. Otherwise (fewer associations than subnets,
  different route tables, or another association that names one of the subnets) the
  engine tries each candidate as before.
  Source: <https://docs.aws.amazon.com/vpc/latest/userguide/RouteTables.html>
- **A VPC from linked resources** (issue #192). When a resource's `vpc_id` is unknown,
  the engine looks at the resources that AWS requires to be in the same VPC as it. These
  links are rules of the EC2 API, so a plan that breaks one fails at apply and changes
  no paths:
  - A route table association links a subnet (or a gateway) and a route table. The API
    "associates a subnet in your VPC ... with a route table in your VPC".
    Source: <https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_AssociateRouteTable.html>
  - A route to an internet gateway (an `aws_route`, or a `route` block of an
    `aws_route_table`) links the route table and the gateway. For `route` blocks, whose
    references are merged, the link is used only when the blocks reference nothing but
    resources (no variables, no selectors, no `dynamic` blocks). `GatewayId` is "an internet
    gateway or virtual private gateway attached to your VPC".
    Source: <https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_CreateRoute.html>
  - An `aws_instance` links its subnet and its security groups (`vpc_security_group_ids`),
    but only for a group that cannot be used in another VPC. A security group can be
    associated with other VPCs in the same Region, so the link holds only for a group that
    this plan creates and that no `aws_vpc_security_group_vpc_association` in the plan
    names, or for a default security group, which "cannot" be associated with another VPC.
    An existing group can have associations made outside Terraform, so it gives no link.
    Source: <https://docs.aws.amazon.com/vpc/latest/userguide/security-group-assoc.html>

  Linked resources form groups. If the resources in a group whose `vpc_id` is known name
  exactly one VPC, every resource in the group is in that VPC. If they name none, the
  `vpc_id` stays `unknown` with the original reason. If they name more than one, the plan
  cannot apply, and the `vpc_id` is `unknown` with a reason that says so. A link whose
  ends cannot be resolved to one resource each is not used.
- **References in nested blocks are merged.** Terraform 1.13 lists the references of
  a whole block under the block name. For example, an `aws_route_table` with two
  `route` blocks has one `route.references` list for both. With one route this is
  exact. With several routes, a route whose target is unknown returns `unknown`.
- **Data sources** (`mode: "data"`) are not part of the network model in slice 1. A
  hop that depends on one returns `unknown`.
- **Replacements.** `["delete", "create"]` deletes the old object first;
  `["create", "delete"]` comes from `create_before_destroy`: "Terraform creates a
  replacement resource before destroying the current resource."
  Source: <https://developer.hashicorp.com/terraform/language/block/resource>
  A path allowed before and after gets `outageRisk` with the resources on it that are
  replaced delete-first: traffic can drop while the old object is gone.

## Open questions

1. Answered by `fixtures/sg-5432-opened` (Terraform 1.13.3): `resource_changes`
   lists unchanged managed resources with `["no-op"]` and full `before` and `after`
   values. The engine does not need `prior_state` for them.
2. Sensitive values (`before_sensitive`, `after_sensitive`) are not network fields in
   slice 1. The engine must never print a sensitive value in an explanation.

## OpenTofu

OpenTofu's `tofu show -json` writes the same plan format (`format_version` 1.x,
`resource_changes`, `configuration`). The one difference the engine meets is the
provider address: `registry.opentofu.org/hashicorp/aws` instead of
`registry.terraform.io/hashicorp/aws`. The engine does not read provider addresses, so
the result is the same. CI checks this for every fixture (`fixtures/opentofu.test.ts`).
Source: <https://opentofu.org/docs/internals/json-format/>
