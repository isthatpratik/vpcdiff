# Security policy

`vpcdiff` reads Terraform plans, which can contain sensitive infrastructure details.
The tool is designed to run fully offline and never sends plan data anywhere.

## Reporting a vulnerability

Please do not open a public issue for security problems.
Use GitHub's private vulnerability reporting on this repository
(**Security → Report a vulnerability**).

I will acknowledge a report within 7 days.

## Scope

In scope:

- Any path where plan data leaves the user's device
- Code execution through a crafted plan file
- Incorrect results that hide real exposure (false "not reachable")
- Output injection from a crafted plan: terminal escape sequences, Markdown or HTML in a
  pull request comment, or a comment that the GitHub Action writes into the wrong place

## Threat model

A plan comes from the change under review, so every string in it is untrusted. Resource
addresses can hold any characters (`for_each` keys). What the project does about it:

- **Engine.** Pure functions over the plan JSON: no file system, network, clock, or
  random values (ADR 0002). It rejects a malformed plan with `PlanError` and never throws
  anything else; `fixtures/fuzz.test.ts` mutates every fixture plan to check this, and
  that `Object.prototype` is never polluted.
- **CLI.** Text and Markdown output show control characters from the plan as `�`, so no
  terminal escape sequence reaches the terminal. JSON output escapes them by itself.
- **GitHub Action.** The pull request comment shows plan strings in code spans that they
  cannot close and escapes Markdown, HTML, and `@` mentions elsewhere. The Action updates
  only a comment that a bot wrote. It needs `pull-requests: write` for the comment and
  nothing else; on pull requests from forks the token is read-only, and the report goes
  to the job summary.
- **Viewer.** Runs in the browser with `connect-src 'none'`, and every script, style, font,
  and image comes from its own origin, so plan data cannot leave the device and no third
  party sees a visit. A plan you open is kept in the tab's `sessionStorage` (up to about
  5 MB) until the tab closes or you open another plan; it is never sent anywhere. React
  renders plan strings as text.
- **Fixtures.** Terraform and OpenTofu run in a sandbox with fake credentials
  (`scripts/sandbox-env.ts`); Azure plans use a local stand-in on `127.0.0.1`
  (`scripts/azure-standin.ts`). No real cloud account is used.

## Supply chain

The project's own build and release path is part of the attack surface: a reviewer tool
that ships malicious code is worse than no reviewer. What the repository does:

- **No runtime dependencies.** The npm package `vpcdiff` and the Action are single bundles
  with no dependencies to install.
- **Pinned actions.** Every GitHub Action in a workflow is pinned to a full commit SHA.
  `zizmor` lints the workflows on each change; CodeQL scans the TypeScript code; OpenSSF
  Scorecard checks the repository each week.
- **Install cooldown.** pnpm does not install a version that is less than 7 days old
  (`minimumReleaseAge`), and Dependabot waits 7 days before it proposes one.
- **Reproducible Action bundle.** CI rebuilds `packages/action/dist` and fails if it differs
  from the committed file.
- **Releases.** npm publishing uses trusted publishing (OIDC, no stored token) from a
  published release whose commit is on `main`, behind an environment with a required
  reviewer. There is no manual publish trigger.

### Verify a release

Check the npm package's registry signatures and provenance:

```sh
npm install vpcdiff
npm audit signatures
```

Check that the Action bundle behind a tag was built by this repository's release workflow:

```sh
git clone --depth 1 --branch v0.5.1 https://github.com/isthatpratik/vpcdiff
gh attestation verify vpcdiff/packages/action/dist/index.mjs -R isthatpratik/vpcdiff
```

Attestations exist for releases from v0.4.0 on. Pin the Action to a full commit SHA in your
workflow, not to a tag.
