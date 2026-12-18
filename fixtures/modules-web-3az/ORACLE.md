# Oracle: modules-web-3az

**Status:** written proof. Not verified by AWS Reachability Analyzer.

## Question

Can a client on the internet open a TCP or UDP connection to `aws_instance.web`?

## Setup

The same as [modules-web](../modules-web/ORACLE.md), but with three Availability Zones:
three public subnets (`10.0.1.0/24`, `10.0.2.0/24`, `10.0.3.0/24`) and three private
subnets. This is the usual shape of a `terraform-aws-modules/vpc` network. All resources
are created by the plan. Group rules: `https` (tcp 443 from `0.0.0.0/0`) and `ssh` (tcp 22
from `10.0.0.0/16`). The instance has `subnet_id = module.vpc.public_subnets[0]`,
`vpc_security_group_ids = [module.web_sg.id]`, and `associate_public_ip_address = true`.

## Proof

The rules used are in [terraform-plan-json.md](../../docs/semantics/terraform-plan-json.md).

1. **The instance's subnet.** `module.vpc.public_subnets[0]` is the first element of
   `aws_subnet.public[*].id`. The plan does not give the order of the list, so it is one
   of `aws_subnet.public[0]`, `[1]`, `[2]`. The steps below hold for each of the three,
   so the answer does not depend on which one it is.
2. **Route table.** The plan has three associations, `aws_route_table_association.public[0..2]`.
   Each names `element(aws_subnet.public[*].id, count.index)`, one of the three public
   subnets, and `element(aws_route_table.public[*].id, var.create_multiple_public_route_tables ? count.index : 0)`.
   `var.create_multiple_public_route_tables` is `false` (the default), and there is one
   public route table, so all three name `aws_route_table.public[0]`. A subnet can only
   be associated with one route table at a time, so three associations over the same three
   subnets name each subnet once. Each public subnet therefore uses
   `aws_route_table.public[0]`. In it, `aws_route.public_internet_gateway[0]` sends
   `0.0.0.0/0` to `aws_internet_gateway.this[0]`.
3. **The VPC.** The subnets, the route table, and the gateway take `vpc_id` from
   `local.vpc_id`, which the plan does not hold. The group `module.web_sg.aws_security_group.this[0]`
   has `vpc_id = module.vpc.vpc_id` = `aws_vpc.this[0].id`. The plan creates it and no VPC
   association names it, so the instance's subnet is in `aws_vpc.this[0]`. The route table
   is associated with that subnet, so it is in the same VPC, and the gateway that its route
   targets is attached to that VPC.
4. **Public IP.** `associate_public_ip_address = true`.
5. **Network ACL.** `public_dedicated_network_acl` is `false` (the default), so the public
   subnets use the VPC's default network ACL, which the module manages with rule 100 that
   allows all traffic in and out for `0.0.0.0/0`.
6. **Security group.** Inbound: tcp 443 from `0.0.0.0/0`, and tcp 22 from `10.0.0.0/16`
   only. No UDP rule. Security groups are stateful, so responses are allowed.

## Expected result

| | Internet to `aws_instance.web`, tcp 443 | other tcp ports, all udp |
|---|---|---|
| Before | the resource does not exist | the resource does not exist |
| After | `allowed` from `0.0.0.0/0` | not reachable (no path is reported) |
| Diff | `added` | none |

The result has a note that the instance's subnet could be any of the three public
subnets and that all three give the same result.
