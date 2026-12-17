// `vpcdiff init`: writes a GitHub Actions workflow that plans Terraform on each pull request
// and runs vpcdiff on the plan. The workflow follows the same rules as this repository's
// own: least-privilege permissions, actions pinned to a commit SHA, no stored credentials.
import { parseArgs } from "node:util";

export const INIT_USAGE = `Usage: vpcdiff init [options]

Writes .github/workflows/vpcdiff.yml: on each pull request that changes Terraform files,
plan, check the plan with vpcdiff, comment on the pull request, and send findings to
GitHub code scanning.

Options:
      --dir <path>    The Terraform directory, relative to the repository root (default: .)
      --egress        Also check paths from instances and ECS services to the internet
      --force         Replace the workflow file if it exists
  -h, --help          Print this help
`;

export const WORKFLOW_PATH = ".github/workflows/vpcdiff.yml";

/** Third-party actions, pinned to full commit SHAs (the tags are comments). */
const PIN = {
  checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  terraform: "hashicorp/setup-terraform@dfe3c3f87815947d99a8997f908cb6525fc44e9e # v4.0.1",
  sarif: "github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4.39.7",
};

/**
 * A directory a workflow can name without quoting: letters, digits, ".", "_", "-", and "/",
 * relative, and never above the repository root. Anything else could break the YAML or
 * the shell, so it is refused instead of escaped.
 */
export function safeDir(dir: string): string | undefined {
  const d = dir.replace(/\/+$/, "") || ".";
  if (!/^[A-Za-z0-9._/-]+$/.test(d) || d.startsWith("/") || d.startsWith("-")) return undefined;
  if (d.split("/").some((part) => part === ".." || part === "")) return undefined;
  return d;
}

export function workflowYaml(opts: { version: string; dir: string; egress: boolean; commit?: string | undefined }): string {
  const { version, dir, egress } = opts;
  const glob = dir === "." ? "" : `${dir}/`;
  // The release build knows its commit (VPCDIFF_COMMIT in publish-npm.yml); a local build does not.
  const pinned = opts.commit && /^[0-9a-f]{40}$/.test(opts.commit);
  const self = pinned ? `isthatpratik/vpcdiff@${opts.commit} # v${version}` : `isthatpratik/vpcdiff@v${version} # pin to the commit SHA of this release`;
  return `# Made by \`vpcdiff init\` (vpcdiff ${version}). Docs: https://github.com/isthatpratik/vpcdiff#github-action
name: vpcdiff

on:
  pull_request:
    paths:
      - "${glob}**/*.tf"
      - "${glob}**/*.tfvars"
      - "${glob}**/.terraform.lock.hcl"
      - ".github/workflows/vpcdiff.yml"

permissions:
  contents: read

# A new push to the pull request cancels the check of the old one.
concurrency:
  group: vpcdiff-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  reachability:
    name: Network reachability
    runs-on: ubuntu-latest
    timeout-minutes: 20
    permissions:
      contents: read
      pull-requests: write # the report comment
      security-events: write # findings in code scanning
      # id-token: write # turn on for a cloud login with OIDC (see below)
    steps:
      - uses: ${PIN.checkout}
        with:
          persist-credentials: false
      - uses: ${PIN.terraform}
        with:
          terraform_wrapper: false

      # Terraform needs read access to your cloud to make a plan. Use OIDC with a
      # read-only role, not stored keys. For AWS, for example:
      # - uses: aws-actions/configure-aws-credentials@<commit SHA>
      #   with:
      #     role-to-assume: arn:aws:iam::<account>:role/<read-only plan role>
      #     aws-region: <region>

      - name: Terraform plan
        working-directory: ${dir}
        run: |
          terraform init -input=false
          terraform plan -input=false -lock=false -out=tfplan
          terraform show -json tfplan > "$RUNNER_TEMP/plan.json"

      - uses: ${self}
        with:
          plan: \${{ runner.temp }}/plan.json
          fail-on: added # added | changed | unknown | never
          sarif: vpcdiff.sarif
          source-dir: ${dir}${egress ? '\n          egress: "true"' : ""}

      - uses: ${PIN.sarif}
        if: always() && hashFiles('vpcdiff.sarif') != ''
        with:
          sarif_file: vpcdiff.sarif
          category: vpcdiff
`;
}

export interface InitFs {
  exists: (path: string) => boolean;
  mkdir: (path: string) => void;
  write: (path: string, text: string) => void;
}

/** Runs `vpcdiff init`. Paths are relative to the current directory. Returns the exit code. */
export function init(argv: string[], fs: InitFs, io: { out: (s: string) => void; err: (s: string) => void }, version: string, commit?: string): 0 | 1 | 2 {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { dir: { type: "string", default: "." }, egress: { type: "boolean", default: false }, force: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } } }));
  } catch (e) {
    io.err(`vpcdiff init: ${(e as Error).message}\n\n${INIT_USAGE}`);
    return 2;
  }
  if (values.help) {
    io.out(INIT_USAGE);
    return 0;
  }
  const dir = safeDir(values.dir);
  if (!dir) {
    io.err(`vpcdiff init: --dir must be a relative path inside the repository, with letters, digits, ".", "_", "-", and "/" only\n`);
    return 2;
  }
  if (fs.exists(WORKFLOW_PATH) && !values.force) {
    io.err(`vpcdiff init: ${WORKFLOW_PATH} exists. Use --force to replace it.\n`);
    return 1;
  }
  fs.mkdir(".github/workflows");
  fs.write(WORKFLOW_PATH, workflowYaml({ version, dir, egress: values.egress, commit }));
  io.out(`Wrote ${WORKFLOW_PATH}.

Next:
  1. Give the job read access to your cloud for terraform plan (see the comment in the file).
  2. Commit the file and open a pull request that changes a .tf file.
`);
  return 0;
}
