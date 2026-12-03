import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePolicy, globToRegExp, matchesAny, scanPatch, decide, hostAllowed, renderComment } from "../gate/gate.mjs";

const policy = parsePolicy(JSON.stringify({
  level: "content",
  protected: [".github/", "package.json", "tests/", "CLAUDE.md", "js/", "about/", "*.woff2"],
  allowedHosts: ["denniswhatever.com", "*.goatcounter.com", "www.w3.org"],
}));
const file = (filename, patch, extra = {}) => ({ filename, status: "modified", patch, ...extra });

test("policy: rejects unknown keys, bad level and bad lists", () => {
  assert.throws(() => parsePolicy('{"level":"content","protect":[]}'), /Unknown policy key "protect"/);
  assert.throws(() => parsePolicy('{"level":"auto"}'), /level/);
  assert.throws(() => parsePolicy('{"level":"content","protected":"js/"}'), /list/);
  assert.throws(() => parsePolicy("{nope"), /not valid JSON/);
  assert.equal(parsePolicy('{"level":"content"}').maxChangedFiles, 20);
});

test("globs: folders, stars and exact names", () => {
  assert.ok(matchesAny(".github/workflows/deploy.yml", [".github/"]));
  assert.ok(matchesAny("about/index.html", ["about/"]));
  assert.ok(matchesAny("css/fonts/a.woff2", ["**/*.woff2"]));
  assert.ok(matchesAny("a.woff2", ["**/*.woff2"]));
  assert.ok(matchesAny("package.json", ["package.json"]));
  assert.ok(!matchesAny("blog/package.json", ["package.json"]));
  assert.ok(!matchesAny("aboutme/index.html", ["about/"]));
  assert.ok(matchesAny("CLAUDE.MD", ["CLAUDE.md"]), "case-insensitive");
  assert.ok(globToRegExp("js/*.js").test("js/a.js") && !globToRegExp("js/*.js").test("js/lib/a.js"));
});

test("hosts: exact and wildcard", () => {
  assert.ok(hostAllowed("dennis.goatcounter.com", ["*.goatcounter.com"]));
  assert.ok(!hostAllowed("goatcounter.com.evil.io", ["*.goatcounter.com"]));
  assert.ok(!hostAllowed("evil.io", ["denniswhatever.com"]));
});

test("scan: only added lines count", () => {
  assert.deepEqual(scanPatch("-<script src=x></script>\n context", []), []);
  assert.deepEqual(scanPatch("+++ b/index.html", []), []);
});

test("scan: risky additions are found", () => {
  const found = scanPatch([
    "+<script>alert(1)</script>",
    "+<IFRAME src=x>",
    '+<img src=x onerror="steal()">',
    '+<a href="mailto:someone@else.com">',
    '+<a href="https://evil.example.com/x">',
    '+<link href="//cdn.other.net/a.css">',
    '+<a href="https://denniswhatever.com/about/">fine</a>',
    '+<svg xmlns="http://www.w3.org/2000/svg">',
    '+<meta http-equiv="refresh" content="0;url=x">',
  ].join("\n"), policy.allowedHosts);
  for (const s of ["adds a <script> tag", "adds a <iframe> tag", "adds an inline event handler (on...=)", "adds or changes a mailto: link", "adds or changes an email address",
    "adds a link to evil.example.com, which is not on the allowed list", "adds a link to cdn.other.net, which is not on the allowed list", "adds a page redirect (meta refresh)"]) {
    assert.ok(found.includes(s), "missing: " + s);
  }
  assert.ok(!found.some((s) => s.includes("denniswhatever.com") || s.includes("w3.org")));
});

test("decide: a plain blog text edit may merge on its own", () => {
  const r = decide(policy, [file("blog/index.html", "@@ -1 +1 @@\n-<p>First post soon.</p>\n+<p>First post: why I price things.</p>")]);
  assert.equal(r.decision, "auto");
  assert.deepEqual(r.reasons, []);
});

test("decide: protected, deleted, renamed, binary and too many files wait for the owner", () => {
  const why = (files, p = policy) => decide(p, files).reasons.map((r) => r.why).join(" | ");
  assert.match(why([file(".github/workflows/deploy.yml", "+x")]), /protected/);
  assert.match(why([file("about/index.html", "+x")]), /protected/);
  assert.match(why([file("blog/old.html", undefined, { status: "removed" })]), /deletes a file/);
  assert.match(why([file("blog/new.html", undefined, { status: "renamed", previous_filename: "about/index.html", changes: 0 })]), /about\/index.html is a protected file/);
  assert.doesNotMatch(why([file("blog/b.html", undefined, { status: "renamed", previous_filename: "blog/a.html", changes: 0 })]), /binary/);
  assert.match(why([file("img/photo.jpg", undefined, { status: "added" })]), /binary/);
  const many = Array.from({ length: 21 }, (_, i) => file(`blog/p${i}.html`, "+x"));
  assert.match(why(many), /changes 21 files/);
  assert.match(why([]), /changes no files/);
});

test("decide: manual level always waits", () => {
  const manual = parsePolicy('{"level":"manual"}');
  assert.equal(decide(manual, [file("blog/index.html", "+ok")]).decision, "owner");
});

test("comment: names reasons and never contains a raw backtick from a file name", () => {
  const c = renderComment(decide(policy, [file("about/`x`.html", "+x")]), "report");
  assert.match(c, /waits for the owner/);
  assert.ok(!c.includes("`x`"));
});
