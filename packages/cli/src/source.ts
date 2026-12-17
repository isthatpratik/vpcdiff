// Finds the Terraform source line of a resource address, so a report can point at the
// `resource` block that decides a path. Best effort: the plan JSON has no line numbers, so
// this reads the .tf files of the root module and of local modules (`source = "./..."`).
// A resource in a registry or Git module has no local file and gets no location.
// https://developer.hashicorp.com/terraform/internals/json-format#configuration-representation

import { basename, isAbsolute, join, relative, sep } from "node:path";

export interface SourceFs {
  readFile: (path: string) => string;
  /** File names in a directory; throws when it does not exist. */
  readDir: (path: string) => string[];
  /** The path with symlinks resolved; throws when it does not exist. */
  realPath: (path: string) => string;
}

export interface SourceLocation {
  /** Path relative to the root directory, with forward slashes. */
  file: string;
  /** 1-based line of the `resource` keyword. */
  line: number;
}

type Calls = Record<string, { source?: unknown; module?: { module_calls?: Calls } }>;

// module.<name>[<key>]. ... <type>.<name>[<key>]
const ADDRESS = /^((?:module\.[A-Za-z0-9_-]+(?:\[[^\]]*\])?\.)*)([a-z][a-z0-9_]*)\.([A-Za-z0-9_-]+)(?:\[[^\]]*\])?$/;
/** Limits that keep a hostile plan or a large repository from slowing the CLI down. */
const MAX_FILES_PER_DIR = 500;
const MAX_FILE_CHARS = 2 * 1024 * 1024;
const MAX_FILES_TOTAL = 2000;

/**
 * Returns a lookup from resource address to source location. `plan` is the parsed plan JSON;
 * `dir` is the directory Terraform ran in; `root` is the repository root: locations are
 * relative to it, and no file outside it is read.
 */
export function sourceLocator(plan: unknown, where: { root: string; dir: string }, fs: SourceFs): (address: string) => SourceLocation | undefined {
  const { root } = where;
  const config = (plan as { configuration?: { root_module?: { module_calls?: Calls } } } | null)?.configuration?.root_module;
  const dirs = new Map<string, Map<string, SourceLocation>>();
  let realRoot: string | undefined;
  try {
    realRoot = fs.realPath(root);
  } catch {
    realRoot = undefined;
  }
  let budget = MAX_FILES_TOTAL;

  function indexDir(dir: string): Map<string, SourceLocation> {
    const cached = dirs.get(dir);
    if (cached) return cached;
    const index = new Map<string, SourceLocation>();
    dirs.set(dir, index);
    let names: string[];
    try {
      names = fs.readDir(dir).filter((n) => n.endsWith(".tf")).toSorted().slice(0, MAX_FILES_PER_DIR);
    } catch {
      return index;
    }
    for (const name of names) {
      if (budget-- <= 0 || realRoot === undefined) break;
      let text: string;
      try {
        // A symlink may point outside the repository: read only what resolves inside it.
        if (outside(realRoot, fs.realPath(join(dir, name)))) continue;
        text = fs.readFile(join(dir, name));
      } catch {
        continue;
      }
      if (text.length > MAX_FILE_CHARS) continue;
      const file = relative(root, join(dir, name)).split(sep).join("/");
      const lines = text.split("\n");
      for (const [i, line] of lines.entries()) {
        const m = /^\s*resource\s+"([^"]+)"\s+"([^"]+)"/.exec(line);
        if (m && !index.has(`${m[1]}.${m[2]}`)) index.set(`${m[1]}.${m[2]}`, { file, line: i + 1 });
      }
    }
    return index;
  }

  return (address) => {
    const m = ADDRESS.exec(address);
    if (!m) return undefined;
    let dir = where.dir;
    if (outside(root, dir)) return undefined;
    let calls = config?.module_calls;
    for (const [, name = ""] of (m[1] ?? "").matchAll(/module\.([A-Za-z0-9_-]+)(?:\[[^\]]*\])?\./g)) {
      const call = calls && Object.hasOwn(calls, name) ? calls[name] : undefined;
      const source = call?.source;
      // Only local modules have files here; a registry or Git module does not.
      if (typeof source !== "string" || !(source.startsWith("./") || source.startsWith("../"))) return undefined;
      dir = join(dir, source);
      // Never read outside the root directory (a plan is untrusted input).
      if (outside(root, dir)) return undefined;
      calls = call?.module?.module_calls;
    }
    return indexDir(dir).get(`${m[2]}.${m[3]}`);
  };
}

function outside(root: string, dir: string): boolean {
  const rel = relative(root, dir);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** `file` relative to `root` with forward slashes; just the file name when it is outside. */
export function repoPath(root: string, file: string): string {
  return outside(root, file) || relative(root, file) === "" ? basename(file) : relative(root, file).split(sep).join("/");
}
