import { test } from "node:test";
import assert from "node:assert/strict";
import { finalDecision } from "../decide/decide.mjs";

const ok = { autoMerge: "on", gateResult: "success", gateDecision: "auto", reviewResult: "success", reviewVerdict: "pass" };

test("merges only when auto-merge is on, the gate says auto and the review passed", () => {
  const r = finalDecision(ok);
  assert.equal(r.merge, true);
  assert.match(r.description, /Auto-merge on/);
});

test("the owner merges in every other case", () => {
  const cases = [
    [{ autoMerge: "off" }, /auto-merge is off/],
    [{ autoMerge: "" }, /auto-merge is off/],
    [{ gateDecision: "owner" }, /needs-owner/],
    [{ gateResult: "failure", gateDecision: "" }, /gate did not finish \(failure\)/],
    [{ gateResult: "skipped" }, /gate did not finish/],
    [{ gateResult: "success", gateDecision: "" }, /needs-owner/],
    [{ reviewVerdict: "fail" }, /review failed/],
    [{ reviewResult: "failure" }, /review did not finish/],
    [{ reviewResult: "cancelled", reviewVerdict: "" }, /review did not finish/],
    [{ reviewVerdict: "" }, /review did not finish/],
    [{ reviewVerdict: "PASS" }, /review did not finish/],
  ];
  for (const [change, re] of cases) {
    const r = finalDecision({ ...ok, ...change });
    assert.equal(r.merge, false, JSON.stringify(change));
    assert.match(r.description, /^Owner merges: /);
    assert.match(r.description, re, JSON.stringify(change));
  }
});

test("the status description fits GitHub's 140-character limit", () => {
  const r = finalDecision({ autoMerge: "off", gateResult: "cancelled", reviewResult: "cancelled", reviewVerdict: "" });
  assert.equal(r.merge, false);
  assert.ok(r.description.length <= 140);
});
