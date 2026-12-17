# Oracle: egress-nat-opened

**Status:** written proof. Not yet verified by AWS Reachability Analyzer.

## Questions

1. Can a client on the internet open a connection to `aws_instance.worker`? (`expected.json`)
2. Can `aws_instance.worker` open a TCP connection to a public address on port 443?
   (`expected-egress.json`, the engine run with egress turned on, ADR 0013)

## Setup

- `aws_vpc.main`: `10.7.0.0/16`, created by Terraform; default NACL, not managed (allows
  all traffic both ways). `aws_internet_gateway.main` is attached to it.
- `aws_instance.worker` in `aws_subnet.private` (`10.7.1.0/24`) with
  `associate_public_ip_address = false`, and `aws_security_group.worker`: no ingress
  rules; one egress rule, tcp/443 to `0.0.0.0/0`.
- `aws_subnet.private` is associated with `aws_route_table.private`.
- Before: `aws_route_table.private` has only its local route.
- The change: the plan adds `aws_subnet.public` (`10.7.0.0/24`) with
  `aws_route_table.public` (`0.0.0.0/0` to the internet gateway), `aws_eip.nat`, and
  `aws_nat_gateway.main` in `aws_subnet.public` with that Elastic IP (connectivity type
  not set, so public). It adds the route `0.0.0.0/0` to `aws_nat_gateway.main` in
  `aws_route_table.private`.

## Proof

### Question 1: no path from the internet

The worker has no public IPv4 address, and its group has no ingress rule. No group of an
endpoint in the plan references the worker's group. So no port is open to the internet
or to another endpoint, and there is no path to check on either side
([gateways.md](../../docs/semantics/gateways.md),
[internal-paths.md](../../docs/semantics/internal-paths.md)). Result: no paths.

### Question 2: the worker to a public address `D` on tcp/443

The hops are from [egress.md](../../docs/semantics/egress.md). `D` is any public IPv4
address; none is in `10.7.0.0/16`.

1. **Source security group (outbound).** tcp/443 to `0.0.0.0/0` contains `D`. Passes in
   both.
2. **Source NACL outbound.** Default NACL, allow all. Passes in both.
3. **Source route.** Longest prefix match for `D` in `aws_route_table.private`.
   - Before: only the local route, which does not contain `D`. No route. **Blocked**
     here.
   - After: `0.0.0.0/0` to `aws_nat_gateway.main` wins. Continue at the NAT gateway.
4. **NAT gateway (after).** Public (the default), with an Elastic IP, zonal, in
   `aws_subnet.public`. That subnet also uses the default NACL, so the request in from
   `10.7.1.0/24` on 443, the request out to `D` on 443, the response in from `D` on
   1024-65535, and the response out to `10.7.1.0/24` on 1024-65535 all pass. Its route
   table sends `0.0.0.0/0` to `aws_internet_gateway.main`, which is attached to the VPC.
   Passes. ("You route traffic from the NAT gateway to the internet gateway for the
   VPC." <https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html>)
5. **Source NACL inbound (response).** Default NACL, allow all on 1024-65535. Passes.

The public address check applies only to the internet gateway branch, which the worker's
route does not use.

## Expected result

`expected.json`: no paths, no notes.

`expected-egress.json`:

| | `aws_instance.worker` to the internet, tcp/443 |
|---|---|
| Before | `blocked` at the source route: `aws_route_table.private has no route to the internet` |
| After | `allowed` to every public address (`sources: ["internet"]`), through `aws_nat_gateway.main` |
| Diff | path **added** |

## How to verify with Reachability Analyzer

Apply `before/` with a real AMI. Analyze a path from the instance's network interface to
the internet gateway on TCP 443: not reachable, with the explanation at the route table.
Apply `after/` and analyze again: reachable, through the NAT gateway and the internet
gateway.
