import { resolve } from "node:path";
import { analyze, ENGINE_VERSION, MAX_PLAN_CHARS, PlanError, type Result } from "@vpcdiff/engine";
import { withoutControls } from "@vpcdiff/engine/explain";
import { exitCode, renderMarkdown, type FailOn } from "vpcdiff/render";
import { renderSarif } from "vpcdiff/sarif";
import { repoPath, sourceLocator } from "vpcdiff/source";
import { parseWaivers, type Waivers } from "vpcdiff/waivers";

/** Hidden marker that identifies the comment this action owns. */
export const MARKER = "<!-- vpcdiff-action -->";

export interface Env {
  /** Environment variables (`process.env`). */
  vars: Record<string, string | undefined>;
  readFile: (path: string) => string;
  appendFile: (path: string, text: string) => void;
  writeFile: (path: string, text: string) => void;
  readDir: (path: string) => string[];
  realPath: (path: string) => string;
  /** The workspace root, where the repository is checked out. */
  cwd: string;
  fetch: typeof fetch;
  log: (line: string) => void;
}

const FAIL_ON: FailOn[] = ["added", "changed", "unknown", "never"];

/** Inputs arrive as INPUT_<NAME>, upper case, with hyphens kept. */
const input = (env: Env, name: string, fallback = "") => (env.vars[`INPUT_${name.toUpperCase()}`] ?? "").trim() || fallback;

/** Escapes text for a workflow command message. */
const escape = (s: string) => s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

function setOutput(env: Env, name: string, value: string): void {
  const file = env.vars.GITHUB_OUTPUT;
  if (file) env.appendFile(file, `${name}=${value}\n`);
}

function setOutputs(env: Env, result: Result): void {
  const file = env.vars.GITHUB_OUTPUT;
  if (!file) return;
  env.appendFile(file, Object.entries(result.summary).map(([k, v]) => `${k}=${v}\n`).join(""));
}

/** Creates or updates the action's comment on the pull request. */
async function comment(env: Env, body: string): Promise<void> {
  const eventPath = env.vars.GITHUB_EVENT_PATH;
  const repo = env.vars.GITHUB_REPOSITORY;
  const token = input(env, "github-token");
  if (!eventPath || !repo) return;
  const event = JSON.parse(env.readFile(eventPath)) as { pull_request?: { number?: number } };
  const number = event.pull_request?.number;
  if (!number) {
    env.log("vpcdiff: not a pull_request event; skipping the comment.");
    return;
  }
  if (!token) {
    env.log(`::warning::${escape("vpcdiff: no github-token; skipping the pull request comment.")}`);
    return;
  }
  const api = env.vars.GITHUB_API_URL ?? "https://api.github.com";
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" };
  const text = `${MARKER}\n${body}`;
  let existing: number | undefined;
  // Comments that start with the marker and a person wrote: ours only if the token is theirs.
  const byPeople: { id: number; login?: string }[] = [];
  for (let page = 1; page <= 10 && existing === undefined; page++) {
    const res = await env.fetch(`${api}/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`listing comments failed: HTTP ${res.status}`);
    const list = (await res.json()) as { id: number; body?: string; user?: { type?: string; login?: string } }[];
    // The report must never land in (or be editable from) a comment that someone else wrote:
    // anyone can post a comment that starts with the marker. GITHUB_TOKEN and apps post as a bot.
    for (const c of list) {
      if (!c.body?.startsWith(MARKER)) continue;
      if (c.user?.type === "Bot") existing ??= c.id;
      else byPeople.push({ id: c.id, ...(c.user?.login ? { login: c.user.login } : {}) });
    }
    if (list.length < 100) break;
  }
  // A personal access token posts as its user, so its own comments are ours. GET /user works
  // for such a token and is refused for GITHUB_TOKEN; ask only when a candidate exists.
  if (existing === undefined && byPeople.length) {
    const me = await env.fetch(`${api}/user`, { headers });
    if (me.ok) {
      const login = ((await me.json()) as { login?: string }).login;
      existing = login ? byPeople.find((c) => c.login === login)?.id : undefined;
    }
  }
  const res = existing === undefined
    ? await env.fetch(`${api}/repos/${repo}/issues/${number}/comments`, { method: "POST", headers, body: JSON.stringify({ body: text }) })
    : await env.fetch(`${api}/repos/${repo}/issues/comments/${existing}`, { method: "PATCH", headers, body: JSON.stringify({ body: text }) });
  if (res.status === 403 || res.status === 404) {
    env.log(`::warning::${escape(`vpcdiff: the token cannot write pull request comments (HTTP ${res.status}). Pull requests from forks get a read-only token; the report is in the job summary.`)}`);
    return;
  }
  if (!res.ok) throw new Error(`writing the comment failed: HTTP ${res.status}`);
  env.log(`vpcdiff: ${existing === undefined ? "created" : "updated"} the pull request comment.`);
}

/** Runs the action. Returns the process exit code. */
export async function run(env: Env): Promise<number> {
  const planPath = input(env, "plan");
  const failOn = input(env, "fail-on", "added") as FailOn;
  if (!planPath) {
    env.log(`::error::${escape("vpcdiff: the `plan` input is required (path to `terraform show -json` output).")}`);
    return 2;
  }
  if (!FAIL_ON.includes(failOn)) {
    env.log(`::error::${escape(`vpcdiff: fail-on must be one of ${FAIL_ON.join(", ")}.`)}`);
    return 2;
  }
  let result: Result;
  let planJson: unknown;
  try {
    const text = env.readFile(planPath);
    if (text.length > MAX_PLAN_CHARS) throw new PlanError(`the plan is larger than ${MAX_PLAN_CHARS / 1024 / 1024} MB`);
    planJson = JSON.parse(text);
    result = withoutControls(analyze(planJson, { egress: input(env, "egress", "false") === "true" }));
  } catch (e) {
    const why = e instanceof SyntaxError ? "the file is not valid JSON" : e instanceof PlanError ? e.message : (e as Error).message;
    env.log(`::error::${escape(`vpcdiff: ${planPath}: ${why}`)}`);
    return 2;
  }
  let waivers: Waivers | undefined;
  const waiversPath = input(env, "waivers");
  if (waiversPath) {
    try {
      waivers = parseWaivers(env.readFile(waiversPath), new Date().toISOString().slice(0, 10));
    } catch (e) {
      env.log(`::error::${escape(`vpcdiff: ${waiversPath}: ${(e as Error).message}`)}`);
      return 2;
    }
    for (const w of waivers.expired) env.log(`::warning::${escape(`vpcdiff: the waiver for ${w.path} (${w.owner}) expired on ${w.expires}; it no longer applies.`)}`);
  }
  const markdown = renderMarkdown(result, { all: input(env, "all", "false") === "true", waivers });
  if (env.vars.GITHUB_STEP_SUMMARY) env.appendFile(env.vars.GITHUB_STEP_SUMMARY, markdown);
  setOutputs(env, result);
  const sarifPath = input(env, "sarif");
  if (sarifPath) {
    const root = env.cwd;
    const locate = sourceLocator(planJson, { root, dir: resolve(root, input(env, "source-dir", ".")) }, env);
    env.writeFile(resolve(root, sarifPath), renderSarif(result, { version: ENGINE_VERSION, planUri: repoPath(root, resolve(root, planPath)), locate, waivers }));
    env.log(`vpcdiff: wrote SARIF to ${sarifPath}.`);
  }
  if (input(env, "comment", "true") === "true") {
    try {
      await comment(env, markdown);
    } catch (e) {
      env.log(`::warning::${escape(`vpcdiff: could not write the pull request comment: ${(e as Error).message}`)}`);
    }
  }
  const s = result.summary;
  env.log(`vpcdiff: ${s.added} added, ${s.removed} removed, ${s.changed} changed, ${s.unknown} unknown, ${s.unchanged} unchanged`);
  const code = exitCode(result, failOn, waivers);
  setOutput(env, "result", code === 1 ? "fail" : code === 3 ? "undecided" : "pass");
  if (code === 1) {
    env.log(`::error::${escape(`vpcdiff: the plan has reachability changes at or above fail-on=${failOn}. See the job summary.`)}`);
    return 1;
  }
  if (code === 3) {
    env.log(`::error::${escape(`vpcdiff: the plan has paths at or above fail-on=${failOn} that vpcdiff cannot decide. Review them by hand; see the job summary.`)}`);
    return 1;
  }
  return 0;
}
