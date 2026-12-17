import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoPath, sourceLocator, type SourceFs } from "./source.ts";

const ROOT = "/repo";

function memFs(files: Record<string, string>): SourceFs & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    readFile: (p) => {
      reads.push(p);
      const text = files[p];
      if (text === undefined) throw new Error(`ENOENT ${p}`);
      return text;
    },
    readDir: (d) => {
      const names = Object.keys(files).filter((p) => p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1));
      if (!names.length) throw new Error(`ENOENT ${d}`);
      return names;
    },
    // Paths under /repo/link resolve to /etc/evil, like a symlink would.
    realPath: (p) => p.replace(/^\/repo\/link/, "/etc/evil"),
  };
}

const plan = (calls: object) => ({ configuration: { root_module: { module_calls: calls } } });

describe("source locations for resource addresses", () => {
  const fs = memFs({
    "/repo/infra/main.tf": 'variable "x" {}\n\nresource "aws_security_group" "web" {\n  name = "web"\n}\n',
    "/repo/infra/db.tf": '  resource  "aws_instance" "db" {\n}\n',
    "/repo/modules/net/main.tf": 'resource "aws_subnet" "a" {\n}\n',
    "/repo/modules/net/inner/x.tf": 'resource "aws_route_table" "r" {}\n',
    "/etc/evil/x.tf": 'resource "aws_instance" "db" {}\n',
    "/repo/link/x.tf": 'resource "aws_instance" "linked" {}\n',
  });
  const where = { root: ROOT, dir: join(ROOT, "infra") };
  const p = plan({ net: { source: "../modules/net", module: { module_calls: { inner: { source: "./inner" } } } }, remote: { source: "terraform-aws-modules/vpc/aws" }, evil: { source: "../../etc/evil" } });
  const locate = sourceLocator(p, where, fs);

  it("finds a root module resource, with instance keys ignored", () => {
    expect(locate("aws_security_group.web")).toEqual({ file: "infra/main.tf", line: 3 });
    expect(locate('aws_instance.db["a.module.b"]')).toEqual({ file: "infra/db.tf", line: 1 });
  });

  it("follows local module sources, nested too", () => {
    expect(locate("module.net.aws_subnet.a[0]")).toEqual({ file: "modules/net/main.tf", line: 1 });
    expect(locate('module.net["k"].module.inner.aws_route_table.r')).toEqual({ file: "modules/net/inner/x.tf", line: 1 });
  });

  it("gives no location for registry modules, data sources, unknown names, or descriptions", () => {
    expect(locate("module.remote.aws_vpc.this[0]")).toBeUndefined();
    expect(locate("module.missing.aws_vpc.this")).toBeUndefined();
    expect(locate("data.aws_vpc.x")).toBeUndefined();
    expect(locate("aws_instance.nope")).toBeUndefined();
    expect(locate("the default network ACL of aws_vpc.main")).toBeUndefined();
  });

  it("never reads outside the repository root, whatever the plan says", () => {
    expect(locate("module.evil.aws_instance.db")).toBeUndefined();
    expect(fs.reads.some((r) => r.startsWith("/etc"))).toBe(false);
    const outside = sourceLocator(p, { root: ROOT, dir: "/etc/evil" }, fs);
    expect(outside("aws_instance.db")).toBeUndefined();
  });

  it("skips a file whose real path is outside the root (a symlink)", () => {
    expect(sourceLocator(p, { root: ROOT, dir: "/repo/link" }, fs)("aws_instance.linked")).toBeUndefined();
    expect(fs.reads).not.toContain("/repo/link/x.tf");
  });

  it("ignores module names inherited from Object.prototype", () => {
    expect(locate("module.constructor.aws_instance.db")).toBeUndefined();
    expect(locate("module.__proto__.aws_instance.db")).toBeUndefined();
  });

  it("makes repository paths, and uses only the file name outside the root", () => {
    expect(repoPath(ROOT, "/repo/infra/plan.json")).toBe("infra/plan.json");
    expect(repoPath(ROOT, "/tmp/plan.json")).toBe("plan.json");
    expect(repoPath(ROOT, "/repo/..plan.json")).toBe("..plan.json");
  });

  it("works with a plan that has no configuration", () => {
    expect(sourceLocator(null, where, fs)("aws_security_group.web")).toEqual({ file: "infra/main.tf", line: 3 });
    expect(sourceLocator({}, where, fs)("module.net.aws_subnet.a")).toBeUndefined();
  });
});
