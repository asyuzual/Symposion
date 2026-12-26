import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSpec } from "../src/spec.mjs";
import { assess, observations, verdict } from "../src/team-review.mjs";

const task = { id: "result.json" };
const plan = (...checks) => ({
  spec: normalizeSpec("Goal", [task], checks.map(([pointer, equals], i) => ({
    quote: "Goal", check: "Condition " + (i + 1),
    ...(pointer !== undefined && { expect: { id: task.id, pointer, equals } }),
  }))),
});
const completed = body => new Map([[task.id, { body, provenance: { team: {} } }]]);

test("expect is strict, scoped to by, and never changes the literal expected value", () => {
  const expect = { id: task.id, pointer: "", equals: "  spaced " };
  const spec = normalizeSpec("Goal", [task], [{ check: "Condition", expect }]);
  assert.deepEqual(spec, [{ quote: "Goal", check: "Condition", by: [task.id], expect }]);
  assert.deepEqual(normalizeSpec("Goal", [task], spec), spec);
  for (const invalid of [null, [], {}, undefined, { ...expect, extra: true }, { ...expect, id: "missing" },
    { pointer: "/x", equals: true }, { id: task.id, equals: true }, { id: task.id, pointer: "/x" }])
    assert.throws(() => normalizeSpec("Goal", [task], [{ check: "Condition", expect: invalid }]), /expect/);
  assert.throws(() => normalizeSpec("Goal", [task, { id: "other" }], [
    { quote: "Goal", check: "A", by: ["other"], expect }, { quote: "Goal", check: "B", by: [task.id] },
  ]), /by/);
  const secret = "sk-test-" + "x".repeat(25);
  for (const value of [undefined, {}, [], NaN, Infinity, -Infinity, 10n, secret])
    assert.throws(() => plan(["/ok", value]), error => /scalar/.test(error.message) && !error.message.includes(secret));
  for (const pointer of [null, 1, "x", "#/x", "/x~", "/~9", "/a/constructor", "/__proto__", "/prototype/x", "/" + secret])
    assert.throws(() => plan([pointer, null]), error => /pointer/.test(error.message) && !error.message.includes(secret));
});

test("JSON pointers use exact own keys and array elements, preserving rule numbers", () => {
  const p = plan(["/a~1b/~0/0/~01", true], [], ["/", null], ["/00", 9], ["/中 文", " ok "]);
  const body = JSON.stringify({ "a/b": { "~": [{ "~1": true }] }, "": null, "00": 9, "中 文": " ok " });
  assert.deepEqual(observations(p, completed(body)), [1, 3, 4, 5].map(n => ({ n, matched: true })));
  assert.deepEqual(observations({}, new Map()), []);
  assert.deepEqual(observations(plan([]), new Map()), []);
  for (const value of [null, false, true, "", 0, 1.25, "1"])
    assert.deepEqual(observations(plan(["", value]), completed(JSON.stringify(value))), [{ n: 1, matched: true }]);
});

test("missing data, type differences and invalid JSON fail without exposing values", () => {
  const p = plan(["/missing", null], ["/x", 1], ["/nested", "secret"], ["/nested/0", false],
    ["/nested/00", "secret"], ["/nested/length", 1], ["/value/length", 6], ["/toString", null]);
  const message = completed('{"x":"1","nested":["secret"],"value":"secret"}');
  for (const output of [message, completed("invalid secret JSON"), new Map()]) {
    const results = observations(p, output);
    assert.equal(results.length, 8);
    assert.ok(results.every(r => !r.matched && r.reason));
    assert.doesNotMatch(JSON.stringify(results), /secret|nested|toString/);
  }
});

test("a JSON match never replaces proof and a mismatch blocks pass even with resolve", () => {
  const p = plan([], ["/count", 2]);
  const pass = n => ({ n, result: "pass", evidence: "Two rows were returned.", method: "Count rows" });
  const good = completed('{"count":2}');
  const bad = completed('{"count":"2"}');
  assert.throws(() => assess(p, good, [pass(1)]), /proof/);
  assert.throws(() => assess(p, good, [pass(1), { ...pass(2), evidence: "OK" }]), /observation/);
  assert.equal(verdict(assess(p, good, [pass(2), pass(1)])), "complete");
  for (const output of [bad, completed("not JSON"), completed("{}")])
    assert.throws(() => assess(p, output, [{ ...pass(2), resolve: "Override" }, pass(1)]), /Check 2.*cannot pass/);
  for (const [result, status] of [["unknown", "unresolved"], ["fail", "changes_requested"]]) {
    const proof = [pass(1), { n: 2, result, evidence: "Unexpected type" }];
    assert.equal(verdict(assess(p, bad, proof)), status);
  }
});
