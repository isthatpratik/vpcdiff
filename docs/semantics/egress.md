# Paths to the internet (egress)

An outbound path goes from an endpoint in the plan (the **source**) to public IPv4
addresses on the internet. It answers: after this plan, which ports can this resource
use to open a connection to the internet, and to which addresses? A new outbound path
can carry data out of the VPC (exfiltration) or reach a command-and-control server, so a
plan that opens one deserves a review.

ADR 0013 records the decisions; this note is the rule set.

## Which paths are checked

- Sources: EC2 instances (`aws_instance`) and ECS services (`aws_ecs_service`, `awsvpc`
  network mode). Load balancers and databases do not start connections to the internet
  in this model.
- The engine checks a source when an egress rule of one of its security groups, on
  either side of the plan, has a destination that overlaps the public IPv4 addresses
  (see "Internet sources" in [gateways.md](gateways.md)). Example: `0.0.0.0/0`.
- Ports: the port ranges of those rules, cut into segments the same way as for paths
  from the internet. An `all` protocol rule (`-1`) gives a TCP and a UDP path.
- Destinations play the part that sources play in other paths: `sources` in the result
  holds the public addresses the source can reach. `internet` means every public IPv4
  address.

## AWS rules

1. **Outbound rules of the source.** A connection that starts at the source needs an
   outbound rule of one of its groups. Responses are allowed, because groups are
   stateful. Terraform removes the default allow-all egress rule from a group it
   creates (see [security-groups.md](security-groups.md)).
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html>
2. **Network ACLs are stateless.** The request leaves the source subnet on the
   destination port, and the response enters it on the client's ephemeral ports
   (1024-65535).
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html>
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.html#nacl-ephemeral-ports>
3. **Internet gateway.** "An internet gateway enables resources in your public subnets
   (such as EC2 instances) to connect to the internet if the resource has a public IPv4
   address or an IPv6 address." The route for the destination must target an internet
   gateway attached to the VPC.
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html>
4. **Public NAT gateway.** "Instances in private subnets can connect to the internet
   through a public NAT gateway ... You create a public NAT gateway in a public subnet
   and must associate an Elastic IP address with the NAT gateway at creation. You route
   traffic from the NAT gateway to the internet gateway for the VPC."
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html>
5. **Private NAT gateway.** "If you route traffic from the private NAT gateway to the
   internet gateway, the internet gateway drops the traffic."
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html>
6. **NAT gateway and filters.** "You can't associate a security group with a NAT
   gateway." "You can use a network ACL to control the traffic to and from the subnet
   for your NAT gateway. NAT gateways use ports 1024–65535." "A NAT gateway supports
   the following protocols: TCP, UDP, and ICMP."
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html>
7. **No transit through peering.** "You can't route traffic to a NAT gateway through a
   VPC peering connection."
   Source: <https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html>

## Hops

In path order. Each hop decides allow, deny, or unknown for every destination address.

1. **Source security groups (outbound)** (`source-security-group`): a rule matches the
   protocol and port, and its destination contains the address.
2. **Source NACL outbound** (`source-nacl-outbound`): the source subnet's NACL lets the
   request out to the address on the port.
3. **Source route** (`source-route`): longest prefix match for the address in the
   source subnet's route table.
   - An internet gateway attached to the VPC: go to hop 4.
   - A NAT gateway: go to hop 5.
   - No route, or a blackhole route: `deny`.
   - Any other target (transit gateway, peering, network interface, gateway load
     balancer endpoint, virtual private gateway, a prefix list that cannot be read):
     `unknown`, with the target named. Traffic through a middlebox or another network
     is not modeled.
4. **Public address** (`public-ip`), only on the internet gateway branch: the source
   has a public IPv4 address (an `associate_public_ip_address`,
   `map_public_ip_on_launch`, or Elastic IP setting, as in [gateways.md](gateways.md)).
   Without one, `deny`.
5. **NAT gateway** (`nat-gateway`), only on the NAT branch. In order:
   - `connectivity_type` is `public` (the default). `private`: `deny`, rule 5.
   - It has an Elastic IP (`allocation_id`) in the plan or a known ID. Unknown:
     `unknown`.
   - It is zonal and its subnet is known. A regional NAT gateway (no subnet):
     `unknown`.
   - The NAT subnet NACL lets the request in from the source subnet on the port, and
     out to the address on the port; and lets the response in from the address and out
     to the source subnet on ports 1024-65535. When the NAT gateway is in the source
     subnet, the legs between the two have no NACL (as in
     [internal-paths.md](internal-paths.md)).
   - The NAT subnet's route for the address targets an internet gateway attached to the
     VPC. Any other target: `unknown`; none: `deny`.
6. **Source NACL inbound** (`source-nacl-inbound`): the source subnet's NACL lets the
   response in from the address on ports 1024-65535.

A path is `allowed` when some public address passes every hop; `sources` lists those
addresses. It is `blocked` when every address is denied by a decided hop, and `unknown`
when no address is allowed and some address meets an `unknown` hop. Addresses that some
hop could not decide go in `reason`, as for other paths.

## Result

`Path.direction` is `"outbound"` (absent for other paths). `from` is the source
endpoint, `fromType` its resource type, `to` is `"internet"`, and `toType` is
`"internet"`. The `id` is `<source>->internet:<protocol>:<ports>`. The result format
stays `0.2`; the field is additive (ADR 0011, ADR 0013).

## Opt-in

Outbound paths are checked only when asked for: `analyze(plan, { egress: true })` in the
engine, `--egress` in the CLI. Without it the result is byte for byte the same as before.
ADR 0013 says why and when the default can change.

## Gate

An outbound path that opens or widens fails only `--fail-on changed` (and stricter
levels), like a path inside the VPC. The default level, `added`, does not fail on it:
almost every Terraform security group allows all egress, so a default gate on it would
fail most plans that add a server. Reports and SARIF still show it.

## Slice 1 scope

Handled: IPv4; instances and ECS services; internet gateway routes with a public
address; public zonal NAT gateways (`aws_nat_gateway`) with an Elastic IP; NACLs on the
source and NAT subnets; prefix-list destinations in egress rules when the list is
known.

Returns `unknown` with a reason: regional NAT gateways; a NAT gateway or Elastic IP
outside the plan; routes to any target other than an internet gateway or a NAT gateway;
an egress rule whose destination is unknown until apply.

Not modeled yet: IPv6 egress (egress-only internet gateways, NAT64); NAT instances;
AWS Network Firewall and other inspection; DNS (Route 53 Resolver DNS Firewall); VPC
endpoints as a way to reach AWS services without the internet; Google Cloud and Azure.
