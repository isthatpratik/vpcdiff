// "Fits your workflow": the places a finding can go besides the pull request comment. Each
// cell shows the real artifact (a code scanning alert, an MCP call, a waiver, a verify
// command) in the product's own words, the same way the Features cells do.

const cell = "grid content-between gap-12 bg-litt-canvas px-6 py-10 md:px-16 md:py-14";
const title = "font-display text-2xl leading-tight font-normal tracking-[-0.02em] text-balance text-litt-fg";
const body = "max-w-[46ch] text-base text-pretty text-litt-fg-muted";
const label = "font-litt-mono text-litt-caption text-litt-fg-subtle";
const code = "overflow-x-auto border border-litt-line bg-litt-surface-1 p-4 font-litt-mono text-litt-small leading-relaxed text-litt-fg-muted";

const SECURITY = "./security/";

export function Integrations() {
  return (
    <div className="grid gap-px border-t border-litt-line bg-litt-line md:grid-cols-2">
      <article className={cell}>
        <div className="grid gap-3">
          <span className={label}>01 · code scanning</span>
          <h3 className={title}>Findings where your security team already looks</h3>
          <p className={body}>SARIF output puts each new path in GitHub code scanning, on the resource block whose rule opens it.</p>
        </div>
        <div className={code} role="img" aria-label="Example code scanning alert: VPCD001, the plan opens a path from the internet, at infra/main.tf line 12">
          <div aria-hidden="true">
            <div>
              <span className="text-litt-danger">error</span> VPCD001 · opened to the internet
            </div>
            <div className="text-litt-fg-subtle">infra/main.tf:12</div>
            <div className="text-litt-fg">resource &quot;aws_security_group&quot; &quot;db&quot; {"{"}</div>
          </div>
        </div>
      </article>
      <article className={cell}>
        <div className="grid gap-3">
          <span className={label}>02 · coding agents</span>
          <h3 className={title}>A check your agent calls before it applies</h3>
          <p className={body}>
            <code className="font-litt-mono text-[0.875em] text-litt-fg">vpcdiff mcp</code> is a read only MCP server. An agent that writes Terraform gets the report and an exit code, and stops for a person when the plan opens something.
          </p>
        </div>
        <div className={code}>
          <div className="text-litt-fg">claude mcp add vpcdiff -- npx -y vpcdiff mcp</div>
          <div className="mt-2">
            <span className="text-litt-fg-subtle">→</span> exit_code <span className="text-litt-danger">1</span>: do not apply without review
          </div>
        </div>
      </article>
      <article className={cell}>
        <div className="grid gap-3">
          <span className={label}>03 · waivers</span>
          <h3 className={title}>Accept a path on purpose, until a date</h3>
          <p className={body}>A public load balancer on 443 is often intended. A waiver records why, who owns it, and when to look again. After that day the check fails again.</p>
        </div>
        <pre className={code}>
          <code>{`{ "path": "internet->aws_lb.web:tcp:443",
  "reason": "Public website",
  "owner": "@web-team",
  "expires": "2027-06-30" }`}</code>
        </pre>
      </article>
      <article className={cell}>
        <div className="grid gap-3">
          <span className={label}>04 · supply chain</span>
          <h3 className={title}>Check the reviewer before you trust it</h3>
          <p className={body}>
            No runtime dependencies, pinned actions, signed provenance for the npm package and the Action bundle.{" "}
            <a href={SECURITY} className="text-litt-fg underline decoration-litt-line underline-offset-4 [text-underline-position:from-font] hover:decoration-litt-fg">
              How to verify a release
            </a>
          </p>
        </div>
        <div className={code}>
          <div className="text-litt-fg">npm audit signatures</div>
          <div className="mt-2 text-litt-fg">gh attestation verify dist/index.js -R isthatpratik/vpcdiff</div>
        </div>
      </article>
    </div>
  );
}
