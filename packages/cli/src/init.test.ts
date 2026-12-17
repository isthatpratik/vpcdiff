import { describe, expect, it } from "vitest";
import { init, safeDir, WORKFLOW_PATH, workflowYaml } from "./init.ts";

const memory = (files: Record<string, string> = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const fs = { exists: (p: string) => p in files, mkdir: () => {}, write: (p: string, t: string) => void (files[p] = t) };
  return { files, out, err, fs, io: { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) } };
};

describe("vpcdiff init", () => {
  it("writes a pinned, least-privilege workflow", () => {
    const m = memory();
    expect(init(["--dir", "infra/prod/"], m.fs, m.io, "0.4.0")).toBe(0);
    const yaml = m.files[WORKFLOW_PATH] ?? "";
    expect(yaml).toContain('- "infra/prod/**/*.tf"');
    expect(yaml).toContain("working-directory: infra/prod");
    expect(yaml).toContain("uses: isthatpratik/vpcdiff@v0.4.0");
    expect(yaml).toContain("persist-credentials: false");
    expect(yaml).not.toContain("egress:");
    // Every third-party action is pinned to a full commit SHA.
    for (const line of yaml.split("\n").filter((l) => /^\s+- uses: /.test(l) && !l.includes("isthatpratik/vpcdiff"))) expect(line).toMatch(/@[0-9a-f]{40} # v/);
    expect(m.out.join("")).toContain("Wrote .github/workflows/vpcdiff.yml");
  });

  it("pins vpcdiff itself to the release commit when the build knows it", () => {
    const sha = "1e9158031e00c920b4798f1ad8badf649e6cd815";
    expect(workflowYaml({ version: "0.4.0", dir: ".", egress: false, commit: sha })).toContain(`uses: isthatpratik/vpcdiff@${sha} # v0.4.0`);
    expect(workflowYaml({ version: "0.4.0", dir: ".", egress: false, commit: "bad; rm" })).toContain("uses: isthatpratik/vpcdiff@v0.4.0 # pin to the commit SHA");
  });

  it("adds egress when asked", () => {
    expect(workflowYaml({ version: "0.4.0", dir: ".", egress: true })).toContain('egress: "true"');
    expect(workflowYaml({ version: "0.4.0", dir: ".", egress: false })).toContain('- "**/*.tf"');
  });

  it("does not replace a workflow without --force", () => {
    const m = memory({ [WORKFLOW_PATH]: "mine" });
    expect(init([], m.fs, m.io, "0.4.0")).toBe(1);
    expect(m.files[WORKFLOW_PATH]).toBe("mine");
    expect(init(["--force"], m.fs, m.io, "0.4.0")).toBe(0);
    expect(m.files[WORKFLOW_PATH]).not.toBe("mine");
  });

  it("refuses directories that could break the YAML or the shell, or leave the repository", () => {
    for (const bad of ["../x", "/etc", "a/../b", "a b", "x;rm", 'a"b', "$(id)", "-x", "a//b"]) expect(safeDir(bad), bad).toBeUndefined();
    expect(safeDir("infra/")).toBe("infra");
    expect(safeDir(".")).toBe(".");
    const m = memory();
    expect(init(["--dir", "../x"], m.fs, m.io, "0.4.0")).toBe(2);
    expect(m.files[WORKFLOW_PATH]).toBeUndefined();
  });
});
