# Transport security on load balancer paths

A path from the internet to a load balancer says whether traffic gets in. This note adds
how the connection is protected where it arrives: whether the listener terminates TLS, and
whether its key exchange is post-quantum. It does not change any reachability verdict.

## Why

A recorded TLS session whose key exchange is classical (ECDHE) can be decrypted later by a
quantum computer ("harvest now, decrypt later"). Hybrid key exchange (classical plus
ML-KEM) protects it. NSA asked owners to move to post-quantum cryptography immediately
(December 2026), and CNSA 2.0 applies to new national security system purchases from
January 1, 2027. A plan review is where a listener policy changes, so it is where to see it.

## Rule (AWS Application and Network Load Balancers)

The listener on the path's port decides. A path's ports come from listener ports and rules,
so a listener port is its own segment.

| Listener protocol | Key exchange | Why |
|---|---|---|
| `HTTPS`, `TLS` with a policy whose name contains `-PQ-` | `hybrid-pq` | "Security policies with PQ in their names offer hybrid post-quantum key exchange." |
| `HTTPS`, `TLS` with any other policy | `classical` | Classical key exchange only. |
| `HTTPS`, `TLS` with `ssl_policy` not set | `classical` | A listener created through the API (Terraform) gets `ELBSecurityPolicy-2016-08`. |
| `HTTPS`, `TLS` with `ssl_policy` set to a value known only at apply | `unknown` | The reason says so. |
| `HTTP` | `none` | Not encrypted at the load balancer. |
| `TCP`, `UDP`, `TCP_UDP` | `not-terminated` | The load balancer passes the bytes on; any TLS is between the client and the targets. |

- Application Load Balancer policies: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/describe-ssl-policies.html
- Network Load Balancer policies: https://docs.aws.amazon.com/elasticloadbalancing/latest/network/describe-ssl-policies.html

No listener on the port (for example a security group that opens a port no listener uses):
no transport is reported.

The engine links a listener to its load balancer the same way the model does for listener
ports (`load_balancer_arn`, through references, `count`, `for_each`, and modules). It never
guesses, so the key exchange is `unknown` when:

- the load balancer of any `aws_lb_listener` in the plan is unknown until apply (that
  listener could be the one on this port);
- the port or protocol of a listener on this load balancer is unknown until apply;
- the path covers a port range, not one listener port.

## Result

`Path.transport` (optional, additive; result format stays `0.2`, as in ADR 0011):

```ts
transport?: { before?: Transport; after?: Transport };
interface Transport {
  listener: string;      // Terraform address of the listener
  protocol: string;      // listener protocol, upper case
  policy: string;        // ssl_policy, or "" when there is none
  keyExchange: "hybrid-pq" | "classical" | "none" | "not-terminated" | "unknown";
  reason: string;        // one sentence, shown as is
  doc: string;           // AWS documentation for the rule
}
```

A side is absent when that side has no listener on the port. The field is absent when
neither side has one.

## What consumers do

- Reports show the key exchange under the path. A change from `hybrid-pq` to anything else
  is a weakening.
- SARIF: `VPCD007` (note) for a public listener with classical key exchange or no TLS
  after the plan; `VPCD008` (warning) when the plan weakens it.
- The gate (`--fail-on`) does not change in this first scope.

## Slice 1 scope

AWS `aws_lb_listener` on `aws_lb` paths from the internet, IPv4
and IPv6. Not yet: Classic Load Balancers (`aws_elb`), CloudFront (every viewer policy
offers hybrid key exchange since September 2025), API Gateway, Google Cloud and Azure load
balancers, and the certificate's key algorithm (a signature, not key exchange).
