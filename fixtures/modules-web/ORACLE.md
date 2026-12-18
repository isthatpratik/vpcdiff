# Oracle: modules-web

**Status:** written proof. Not verified by AWS Reachability Analyzer.

## Question

Can a client on the internet open a TCP or UDP connection to `aws_instance.web`?

## Setup

All resources are created by the plan. The network and the group come from public
modules: `terraform-aws-modules/vpc/aws` 6.7.3 and `terraform-aws-modules/security-group/aws`
6.0.0. The instance is a plain `aws_instance` with `subnet_id = module.vpc.public_subnets[0]`,
`vpc_security_group_ids = [module.web_sg.id]`, and `associate_public_ip_address = true`
(the `ec2-instance` module reads an SSM parameter, so it cannot be planned without AWS
access).

Module inputs: VPC `10.0.0.0/16`, one public subnet `10.0.1.0/24`, one private subnet, no
NAT gateway. Group rules: `https` (tcp 443 from `0.0.0.0/0`) and `ssh` (tcp 22 from
`10.0.0.0/16`). All other module variables keep their defaults.

## Proof

The rules used are in [terraform-plan-json.md](../../docs/semantics/terraform-plan-json.md)
("Module outputs and inputs", "A VPC from linked resources", and "Selectors").

1. **The instance's subnet and group.** `module.vpc.public_subnets` is
   `aws_subnet.public[*].id`, and there is one public subnet, so the instance is in
   `module.vpc.aws_subnet.public[0]`. `module.web_sg.id` is `aws_security_group.this[0].id`.
2. **The subnet's VPC.** In the module, the subnet's `vpc_id` is `local.vpc_id`, which the
   plan does not hold. The group's `vpc_id` is `var.vpc_id` = `module.vpc.vpc_id` =
   `aws_vpc.this[0].id`. The plan creates the group, and no
   `aws_vpc_security_group_vpc_association` names it, so it can only be used in
   `aws_vpc.this[0]`. EC2 launches the instance only when its groups are usable in its
   subnet's VPC, so the subnet is in `aws_vpc.this[0]`. A plan that broke this would fail
   at apply.
3. **Public IP.** `associate_public_ip_address = true`.
4. **Route table.** `aws_route_table_association.public[0]` links the subnet with
   `element(aws_route_table.public[*].id, var.create_multiple_public_route_tables ? count.index : 0)`.
   `var.create_multiple_public_route_tables` is `false` (the default) and there is one
   public route table, so the table is `aws_route_table.public[0]`. `aws_route.public_internet_gateway[0]`
   in that table sends `0.0.0.0/0` to `aws_internet_gateway.this[0]`. Responses to any
   internet address match it.
5. **Internet gateway.** Its `vpc_id` is `local.vpc_id`. A route can target only an
   internet gateway attached to the route table's VPC, and the table is in the subnet's
   VPC, so the gateway is attached to `aws_vpc.this[0]`.
6. **Network ACL.** `public_dedicated_network_acl` is `false` (the default), so the public
   subnet uses the VPC's default network ACL. The module manages it
   (`aws_default_network_acl.this[0]`) with rule 100 that allows all traffic in and out
   for `0.0.0.0/0`.
7. **Security group.** Inbound: tcp 443 from `0.0.0.0/0`, and tcp 22 from `10.0.0.0/16`
   only (inside the VPC, not the internet). There is no UDP rule. Security groups are
   stateful, so responses are allowed. `aws_vpc_security_group_rules_exclusive` lists
   exactly these two rules, so it removes nothing that the plan creates.

## Expected result

| | Internet to `aws_instance.web`, tcp 443 | other tcp ports, all udp |
|---|---|---|
| Before | the resource does not exist | the resource does not exist |
| After | `allowed` from `0.0.0.0/0` | not reachable (no path is reported) |
| Diff | `added` | none |

Before issue #192 the engine stopped at step 2 and reported `unknown`. The engine still
notes that `aws_vpc_security_group_rules_exclusive` is not modeled yet.

## Limit

The module lists public subnets through `element(..., count.index)`. With more than one
public subnet, the plan does not say which subnet each association names, and the
result can stay `unknown` (see "Module outputs and inputs").
