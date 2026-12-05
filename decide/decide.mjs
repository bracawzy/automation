// Decide: the last step after the gate and the reviewer.
//
// - Auto-merge goes on only when ALL of these are true for the newest commit:
//   auto-merge is switched on for the project, the gate job succeeded and said
//   "auto", and the review job succeeded and said "pass".
// - In every other case auto-merge goes off, and the owner merges by hand.
// - Then it posts the commit status "automation" on that commit. The ruleset
//   requires this status from the App, so nothing (not a person, not
//   auto-merge) can merge a commit before this step has run for it. A new push
//   makes a new commit with no status, so a stale decision can never merge it.
//
// It never runs the pull request's code. Pure functions are exported for tests.

import { readFileSync, appendFileSync } from "node:fs";

export const CONTEXT = "automation";

export function finalDecision({ autoMerge, gateResult, gateDecision, reviewResult, reviewVerdict }) {
  const why = [];
  if (autoMerge !== "on") why.push("auto-merge is off for this project");
  if (gateResult !== "success") why.push(`the gate did not finish (${gateResult || "unknown"})`);
  else if (gateDecision !== "auto") why.push("the gate says needs-owner");
  if (reviewResult !== "success" || !["pass", "fail"].includes(reviewVerdict)) why.push(`the review did not finish (${reviewResult || "unknown"})`);
  else if (reviewVerdict !== "pass") why.push("the review failed");
  const merge = why.length === 0;
  const description = merge
    ? "Auto-merge on: gate auto-merge-ok and review pass."
    : ("Owner merges: " + why.join("; ") + ".").slice(0, 140);
  return { merge, description };
}

async function gh(token, method, url, body) {
  const res = await fetch(url.startsWith("http") ? url : `https://api.github.com${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "bracawzy-automation" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${data?.message || text}`);
  if (data?.errors) throw new Error("GraphQL: " + data.errors.map((e) => e.message).join("; "));
  return data;
}

async function main() {
  const env = process.env;
  const token = env.APP_TOKEN;
  if (!token) throw new Error("app-token is missing");
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request;
  if (!pr) throw new Error("This action runs only on pull_request_target events");
  const repo = env.GITHUB_REPOSITORY;
  const sha = pr.head.sha;

  // Read the pull request again: if a newer commit exists, a newer run decides for it.
  const now = await gh(token, "GET", `/repos/${repo}/pulls/${pr.number}`);
  if (now.head.sha !== sha) { console.log(`A newer commit (${now.head.sha}) exists. Nothing to do for ${sha}.`); return; }
  if (now.state !== "open") { console.log("The pull request is not open. Nothing to do."); return; }

  const result = finalDecision({
    autoMerge: env.AUTO_MERGE, gateResult: env.GATE_RESULT, gateDecision: env.GATE_DECISION,
    reviewResult: env.REVIEW_RESULT, reviewVerdict: env.REVIEW_VERDICT,
  });

  // 1. Set auto-merge first, 2. then post the status. In this order a "success"
  //    status can never meet an auto-merge that should be off.
  if (result.merge) {
    if (!now.auto_merge) {
      await gh(token, "POST", "https://api.github.com/graphql", {
        query: "mutation($id:ID!,$sha:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:SQUASH,expectedHeadOid:$sha}){clientMutationId}}",
        variables: { id: now.node_id, sha },
      });
    }
  } else if (now.auto_merge) {
    await gh(token, "POST", "https://api.github.com/graphql", {
      query: "mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}",
      variables: { id: now.node_id },
    });
  }

  const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  await gh(token, "POST", `/repos/${repo}/statuses/${sha}`, { state: "success", context: CONTEXT, description: result.description, target_url: runUrl });

  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `**Decide:** ${result.description}\n`);
  console.log(`merge=${result.merge} ${result.description}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
}
