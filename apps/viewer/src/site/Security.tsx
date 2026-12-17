// The security page: what vpcdiff does with a plan, how it treats a plan as untrusted input,
// how the project protects its own build and release path, and how to check a release.
// Every claim here is a fact of the code or the CI setup; SECURITY.md is the long form.

import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/litt/tooltip";
import { REPO } from "../shared/brand.tsx";
import { Footer } from "./Footer.tsx";
import { Nav } from "./Nav.tsx";
import { Divider, PAD, Rail, SectionHead } from "./rails.tsx";
import { ScrollFrost } from "./ScrollFrost.tsx";

const label = "font-litt-mono text-litt-caption text-litt-fg-subtle";
const title = "font-display text-2xl leading-tight font-normal tracking-[-0.02em] text-balance text-litt-fg";
const body = "max-w-[60ch] text-base text-pretty text-litt-fg-muted";
const code = "overflow-x-auto border border-litt-line bg-litt-surface-1 p-4 font-litt-mono text-litt-small leading-relaxed text-litt-fg";
const link = "text-litt-fg underline decoration-litt-line underline-offset-4 [text-underline-position:from-font] hover:decoration-litt-fg focus-visible:outline-2 focus-visible:outline-litt-focus";

function Fact({ n, heading, children }: { n: string; heading: string; children: ReactNode }) {
  return (
    <article className="grid content-start gap-3 bg-litt-canvas px-6 py-10 md:px-16 md:py-14">
      <span className={label}>{n}</span>
      <h3 className={title}>{heading}</h3>
      <div className={`${body} grid gap-3`}>{children}</div>
    </article>
  );
}

export function Security() {
  return (
    <TooltipProvider>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50">
        Skip to content
      </a>
      <Nav base="../" current="Security" />
      <ScrollFrost until="#footer" />
      <main id="main" className="pt-16">
        <Rail reveal={false} label="Security">
          <div className={`${PAD} pt-24 pb-16 md:pt-28 md:pb-20`}>
            <SectionHead eyebrow="Security" title="A reviewer you can check." rest="Your plan stays with you. The release proves where it came from." bar>
              A plan describes your network, so vpcdiff treats it as sensitive and as untrusted. The project&apos;s own build and release path is part of the attack surface too.
            </SectionHead>
          </div>
        </Rail>
        <Divider />

        <Rail label="Your plan">
          <div className="grid gap-px border-t border-litt-line bg-litt-line md:grid-cols-2">
            <Fact n="01 · offline" heading="Your plan never leaves the machine">
              <p>The CLI, the GitHub Action, and the MCP server run where you run them and make no network request with plan data. vpcdiff needs no cloud account and no credentials.</p>
            </Fact>
            <Fact n="02 · browser" heading="The viewer cannot send it anywhere">
              <p>
                The viewer analyzes the file in a Web Worker in your tab. Its Content Security Policy is <code className="font-litt-mono text-[0.875em] text-litt-fg">connect-src &apos;none&apos;</code>, and every script, style, and font comes from this site. No analytics, no cookies.
              </p>
            </Fact>
            <Fact n="03 · untrusted input" heading="A crafted plan cannot take over the output">
              <p>Resource names can hold any characters. Terminal output drops control characters, Markdown and HTML are escaped in pull request comments, and the Action edits only a comment that a bot wrote. A fuzz test mutates every fixture plan, and plan size, path counts, and module lookups have hard limits.</p>
            </Fact>
            <Fact n="04 · agents" heading="The MCP server is read only">
              <p>
                <code className="font-litt-mono text-[0.875em] text-litt-fg">vpcdiff mcp</code> reads only <code className="font-litt-mono text-[0.875em] text-litt-fg">.json</code> files inside its working directory, also after symlinks are resolved. It never writes a file and never connects to anything.
              </p>
            </Fact>
          </div>
        </Rail>
        <Divider />

        <Rail label="Supply chain">
          <div className={`${PAD} pt-24 pb-16 md:pt-28 md:pb-20`}>
            <SectionHead eyebrow="Supply chain" title="Built so a compromised dependency has little to reach." bar>
              In December 2026 attackers pushed secret stealing workflows into Terraform provider repositories, a worm spread through npm packages, and signed packages were published from an untrusted branch. These are the defenses here.
            </SectionHead>
          </div>
          <div className="grid gap-px border-t border-litt-line bg-litt-line md:grid-cols-2">
            <Fact n="05 · dependencies" heading="Nothing to install but vpcdiff">
              <p>The npm package and the Action are single bundles with no runtime dependencies. pnpm refuses any version less than 7 days old, and Dependabot waits 7 days before it proposes one.</p>
            </Fact>
            <Fact n="06 · workflows" heading="Pinned, linted, and scanned">
              <p>Every GitHub Action in a workflow is pinned to a full commit SHA. zizmor lints the workflows on every change, CodeQL scans the code, and OpenSSF Scorecard checks the repository each week.</p>
            </Fact>
            <Fact n="07 · reproducible" heading="The Action bundle matches its source">
              <p>CI rebuilds the Action bundle on every pull request and fails if it differs from the committed file, so the code that runs is the code you can read.</p>
            </Fact>
            <Fact n="08 · releases" heading="Published only from main, with provenance">
              <p>npm publishing uses trusted publishing (OIDC, no stored token) from a release whose commit is on main, behind a required reviewer. There is no manual publish trigger. Each release attests the Action bundle with Sigstore.</p>
            </Fact>
          </div>
        </Rail>
        <Divider />

        <Rail id="verify" label="Verify a release">
          <div className={`${PAD} grid gap-10 py-24 md:py-28`}>
            <SectionHead eyebrow="Verify" title="Check it yourself." bar>
              Both checks use public transparency logs. Attestations exist for releases from v0.4.0 on.
            </SectionHead>
            <div className="grid gap-8 md:grid-cols-2">
              <div className="grid content-start gap-3">
                <h3 className="text-base font-medium text-litt-fg">The npm package</h3>
                <pre className={code}>
                  <code>{"npm install vpcdiff\nnpm audit signatures"}</code>
                </pre>
              </div>
              <div className="grid content-start gap-3">
                <h3 className="text-base font-medium text-litt-fg">The Action bundle behind a tag</h3>
                <pre className={code}>
                  <code>{"git clone --depth 1 --branch v0.4.0 \\\n  https://github.com/isthatpratik/vpcdiff\ngh attestation verify \\\n  vpcdiff/packages/action/dist/index.mjs \\\n  -R isthatpratik/vpcdiff"}</code>
                </pre>
              </div>
            </div>
            <p className={body}>In your workflow, pin the Action to a full commit SHA rather than a tag, so a moved tag cannot change what runs.</p>
          </div>
        </Rail>
        <Divider />

        <Rail label="Report a problem">
          <div className={`${PAD} grid gap-6 py-24 md:py-28`}>
            <SectionHead eyebrow="Report" title="Found a problem?" rest="Tell me privately." bar>
              Use GitHub&apos;s private vulnerability reporting. I acknowledge a report within 7 days.
            </SectionHead>
            <p className={body}>
              <a className={link} href={`${REPO}/security/advisories/new`}>
                Report a vulnerability
              </a>{" "}
              ·{" "}
              <a className={link} href={`${REPO}/blob/main/SECURITY.md`}>
                Read SECURITY.md
              </a>
            </p>
          </div>
        </Rail>
      </main>
      <Footer base="../" />
    </TooltipProvider>
  );
}
