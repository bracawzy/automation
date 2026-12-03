// Gate: decides if a pull request may merge on its own ("auto") or must wait
// for the owner ("owner"). It reads the policy from the BASE branch and the
// pull request's changes from the GitHub API. It never runs the PR's code.
//
// Pure functions are exported for tests. main() runs only in GitHub Actions.

import { readFileSync, appendFileSync } from "node:fs";

export const MARKER = "<!-- automation:gate -->";
const LEVELS = ["content", "app", "manual"];
const POLICY_KEYS = ["level", "protected", "allowedHosts", "maxChangedFiles", "note"];

// ---------- policy ----------
export function parsePolicy(text) {
  let p;
  try { p = JSON.parse(text); } catch (e) { throw new Error("Policy file is not valid JSON: " + e.message); }
  if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Policy must be a JSON object");
  for (const k of Object.keys(p)) if (!POLICY_KEYS.includes(k)) throw new Error(`Unknown policy key "${k}". Allowed: ${POLICY_KEYS.join(", ")}`);
  if (!LEVELS.includes(p.level)) throw new Error(`Policy "level" must be one of: ${LEVELS.join(", ")}`);
  const list = (k) => {
    const v = p[k] ?? [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x.trim())) throw new Error(`Policy "${k}" must be a list of non-empty strings`);
    return v.map((x) => x.trim());
  };
  const max = p.maxChangedFiles ?? 20;
  if (!Number.isInteger(max) || max < 1) throw new Error(`Policy "maxChangedFiles" must be a whole number of 1 or more`);
  return { level: p.level, protected: list("protected"), allowedHosts: list("allowedHosts").map((h) => h.toLowerCase()), maxChangedFiles: max };
}

// ---------- paths ----------
// Glob: ** = any path (also nothing), * = any characters except "/", ? = one character.
// A pattern ending in "/" means that folder and everything under it.
export function globToRegExp(glob) {
  let g = glob.replace(/^\.?\//, "");
  if (g.endsWith("/")) g += "**";
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$", "i"); // case-insensitive: macOS and GitHub Pages paths
}
export const matchesAny = (path, globs) => globs.some((g) => globToRegExp(g).test(path));

// ---------- content checks on added lines ----------
const RISKY = [
  [/<\s*(script|iframe|form|object|embed|base)\b/i, "adds a <$1> tag"],
  [/<\s*meta[^>]+http-equiv\s*=\s*["']?refresh/i, "adds a page redirect (meta refresh)"],
  [/\son[a-z]+\s*=/i, "adds an inline event handler (on...=)"],
  [/javascript\s*:/i, "adds a javascript: link"],
  [/mailto\s*:/i, "adds or changes a mailto: link"],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, "adds or changes an email address"],
];
const URL_RE = /(?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?/gi;

export function hostAllowed(host, allowed) {
  host = host.toLowerCase();
  return allowed.some((a) => (a.startsWith("*.") ? host.endsWith(a.slice(1)) : host === a));
}

export function addedLines(patch) {
  return String(patch || "").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
}

export function scanPatch(patch, allowedHosts) {
  const found = new Set();
  for (const line of addedLines(patch)) {
    for (const [re, msg] of RISKY) { const m = line.match(re); if (m) found.add(msg.replace("$1", (m[1] || "").toLowerCase())); }
    for (const m of line.matchAll(URL_RE)) if (!hostAllowed(m[1], allowedHosts)) found.add(`adds a link to ${m[1].toLowerCase()}, which is not on the allowed list`);
  }
  return [...found];
}

// ---------- decision ----------
// files: [{filename, status, patch?, previous_filename?}] as the GitHub API returns them.
export function decide(policy, files) {
  const reasons = []; // [{file, why}]
  if (policy.level === "manual") reasons.push({ file: "", why: "this project's level is manual: every change waits for the owner" });
  if (files.length === 0) reasons.push({ file: "", why: "the pull request changes no files" });
  if (files.length > policy.maxChangedFiles) reasons.push({ file: "", why: `changes ${files.length} files; the limit for auto-merge is ${policy.maxChangedFiles}` });
  for (const f of files) {
    const paths = [f.filename, f.previous_filename].filter(Boolean);
    const prot = paths.find((p) => matchesAny(p, policy.protected));
    if (prot) reasons.push({ file: f.filename, why: `${prot} is a protected file` });
    if (f.status === "removed") reasons.push({ file: f.filename, why: "deletes a file" });
    if (f.status === "renamed" && !prot) reasons.push({ file: f.filename, why: `renames ${f.previous_filename}` });
    const pureRename = f.status === "renamed" && (f.changes ?? 0) === 0;
    if (f.status !== "removed" && !pureRename && f.patch === undefined) reasons.push({ file: f.filename, why: "binary or very large file: the change cannot be read in a diff" });
    for (const why of scanPatch(f.patch, policy.allowedHosts)) reasons.push({ file: f.filename, why });
  }
  return { decision: reasons.length ? "owner" : "auto", reasons };
}

export function renderComment(result, mode) {
  const head = result.decision === "auto"
    ? (mode === "enable" ? "**Gate: may merge on its own.** Auto-merge is on. It merges when all required checks pass." : "**Gate: would merge on its own.** (Report mode: nothing merges by itself yet.)")
    : "**Gate: waits for the owner.** This pull request must be merged by hand.";
  const clean = (s) => String(s).replace(/`/g, "'").replace(/<!--|-->/g, "").replace(/@/g, "@​"); // file names come from the PR
  const rows = result.reasons.map((r) => `- ${r.file ? "`" + clean(r.file) + "`: " : ""}${clean(r.why)}`);
  return `${MARKER}\n${head}\n\n${rows.length ? "Why:\n" + rows.join("\n") : "No protected files and no risky changes found."}\n\n<sub>Policy: \`.github/automation.json\` on the base branch.</sub>`;
}

// ---------- GitHub API ----------
async function gh(token, method, url, body) {
  const res = await fetch(url.startsWith("http") ? url : `https://api.github.com${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "bracawzy-automation" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) { const e = new Error(`${method} ${url} -> ${res.status}: ${data?.message || text}`); e.status = res.status; throw e; }
  return data;
}

export async function listFiles(token, repo, number) {
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await gh(token, "GET", `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function upsertComment(token, repo, number, body) {
  const comments = await gh(token, "GET", `/repos/${repo}/issues/${number}/comments?per_page=100`);
  const mine = comments.find((c) => c.user?.type === "Bot" && c.body?.startsWith(MARKER));
  if (mine) await gh(token, "PATCH", `/repos/${repo}/issues/comments/${mine.id}`, { body });
  else await gh(token, "POST", `/repos/${repo}/issues/${number}/comments`, { body });
}

async function setLabel(token, repo, number, add, remove) {
  try { await gh(token, "POST", `/repos/${repo}/labels`, { name: add, color: add === "auto-merge-ok" ? "5b3fa8" : "8a2552" }); } catch (e) { if (e.status !== 422) throw e; }
  await gh(token, "POST", `/repos/${repo}/issues/${number}/labels`, { labels: [add] });
  try { await gh(token, "DELETE", `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(remove)}`); } catch (e) { if (e.status !== 404) throw e; }
}

async function graphql(token, query, variables) {
  const data = await gh(token, "POST", "https://api.github.com/graphql", { query, variables });
  if (data.errors) throw new Error("GraphQL: " + data.errors.map((e) => e.message).join("; "));
  return data.data;
}

// ---------- main ----------
async function main() {
  const env = process.env;
  const token = env.GH_TOKEN, mergeToken = env.MERGE_TOKEN || "";
  const mode = env.GATE_MODE || "report";
  if (!["report", "enable"].includes(mode)) throw new Error(`mode must be report or enable, not "${mode}"`);
  if (mode === "enable" && !mergeToken) throw new Error("mode enable needs the merge-token input (a token that is not GITHUB_TOKEN, so the merge starts the deploy)");
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request;
  if (!pr) throw new Error("This action runs only on pull_request_target events");
  const repo = env.GITHUB_REPOSITORY;
  const policy = parsePolicy(readFileSync(env.POLICY_PATH, "utf8"));
  const files = await listFiles(token, repo, pr.number);
  const result = decide(policy, files);

  await setLabel(token, repo, pr.number, result.decision === "auto" ? "auto-merge-ok" : "needs-owner", result.decision === "auto" ? "needs-owner" : "auto-merge-ok");
  await upsertComment(token, repo, pr.number, renderComment(result, mode));

  if (mode === "enable") {
    if (result.decision === "auto" && !pr.auto_merge) {
      await graphql(mergeToken, "mutation($id:ID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:SQUASH}){clientMutationId}}", { id: pr.node_id });
    } else if (result.decision === "owner" && pr.auto_merge) {
      await graphql(mergeToken, "mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}", { id: pr.node_id });
    }
  }
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, renderComment(result, mode).replace(MARKER, "") + "\n");
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `decision=${result.decision}\n`);
  console.log(`decision=${result.decision} reasons=${result.reasons.length}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
}
