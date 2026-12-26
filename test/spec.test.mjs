import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSpec, checksFor } from "../src/spec.mjs";
import { scrubSecrets } from "../src/store.mjs";

const tasks = [{ id: "draft.mjs" }, { id: "review" }];
const both = tasks.map(t => t.id);
const entry = (quote, check = "Verify output", by = both) => ({ quote, check, by });

test("omitting spec keeps the old protocol, a single entry can use the entire goal", () => {
  const goal = "Keep  A\nB.";
  assert.equal(normalizeSpec(goal, tasks, undefined), undefined);
  assert.equal(checksFor(undefined, "review"), undefined);
  const input = [{ check: "  Keep  A\nB unchanged.  ", by: both }];
  const spec = normalizeSpec(goal, tasks, input);
  assert.deepEqual(spec, [entry(goal, "Keep  A\nB unchanged.")]);
  assert.notEqual(spec[0].by, input[0].by);
  assert.equal(input[0].quote, undefined);
});

test("each task sees only its own checks with stable, one-based plan numbers", () => {
  const goal = "保留原文，禁止外传。";
  const raw = [
    entry("保留原文", "Compare bytes", ["draft.mjs"]),
    entry("禁止外传", "Check network log", ["review"]),
    entry("保留原文", "Verify line endings"),
  ];
  const spec = normalizeSpec(goal, tasks, raw);
  assert.deepEqual(spec, raw);
  assert.deepEqual(checksFor(spec, "review"), [[2, "Check network log"], [3, "Verify line endings"]]);
  assert.deepEqual(checksFor(spec, "draft.mjs"), [[1, "Compare bytes"], [3, "Verify line endings"]]);
  assert.deepEqual(checksFor(spec, "unknown"), []);
  assert.deepEqual(normalizeSpec(goal, tasks, spec), spec);
});

test("literal coverage permits overlap, repeated text and sentence separators", () => {
  const raw = [entry("aaa"), entry("no retry"), entry("retry now")];
  assert.deepEqual(normalizeSpec("aaaa, no retry now.\naaa", tasks, raw), raw);
  assert.throws(() => normalizeSpec("abc", tasks, [entry("ABC")]), /exact substring/);
  assert.throws(() => normalizeSpec("abc", tasks, [entry("ab c")]), /exact substring/);
  assert.throws(() => normalizeSpec("abc", tasks, [entry("abc"), { by: both, check: "B" }]), /quote/);
  assert.throws(() => normalizeSpec("abc", tasks, [entry("abc"), entry("xyz")]), /exact substring/);
});

test("coverage retains negation, quantitative constraints, punctuation with meaning and Unicode", () => {
  for (const fragment of ["不", "不得", "≤", ">=", "!=", "!", "+-", "−", "→", "0", "2.0", "%", "/", "🧪", "…", "?", ":"]) {
    assert.throws(() => normalizeSpec("A" + fragment + "B", tasks, [entry("A"), entry("B")]),
      error => error.message.includes("Uncovered") && error.message.includes(fragment), fragment);
  }
  for (const decimal of ["1.5", "1,5", "1，5"])
    assert.throws(() => normalizeSpec(decimal, tasks, [entry("1"), entry("5")]), /Uncovered/);
  assert.throws(() => normalizeSpec("draft.mjs", tasks, [entry("draft"), entry("mjs")]), /Uncovered/);
  assert.throws(() => normalizeSpec("go never " + "x".repeat(1000), tasks, [entry("go")]),
    error => error.message.includes("never") && error.message.length < 128);
});

test("every task is mapped and a duplicate criterion cannot be split into multiple assignments", () => {
  for (const by of [null, [], "review", ["review", "review"], ["other"], [null], [" review "], ["constructor"]])
    assert.throws(() => normalizeSpec("goal", tasks, [entry("goal", "check", by)]), /by/);
  assert.throws(() => normalizeSpec("goal", tasks, [entry("goal", "check", ["review"])]), /draft\.mjs/);
  assert.throws(() => normalizeSpec("goal", tasks, [
    entry("goal", "check", ["review"]), entry("goal", " check ", ["draft.mjs"]),
  ]), /Duplicate/);
});

test("strict shape and bounded checks, including non-BMP characters", () => {
  for (const spec of [null, {}, "", false, [], [,], [null], [[]], [{ check: "x" }], [{ by: both }],
    [{ ...entry("goal"), extra: true }], [entry(undefined)], [entry(null)], [entry(" ")],
    [entry("goal", null)], [entry("goal", "  ")], [entry("goal", {})], [entry("goal", "A\0B")],
    [entry("goal", "🦉".repeat(321))]])
    assert.throws(() => normalizeSpec("goal", tasks, spec));
  const items = Array.from({ length: 24 }, (_, i) => entry("goal", "Check " + i));
  assert.equal(normalizeSpec("goal", tasks, items).length, 24);
  assert.throws(() => normalizeSpec("goal", tasks, [...items, entry("goal")]), /24/);
  assert.equal(normalizeSpec("goal", tasks, [entry("goal", "🦉".repeat(320))]).length, 1);
});

test("normalize before matching quotes and exposing checks or errors", () => {
  const key = "sk-test-" + "x".repeat(25);
  const goal = scrubSecrets("Protect " + key).text;
  const spec = normalizeSpec(goal, tasks, [entry("Protect " + key, "Never send " + key)]);
  assert.deepEqual(spec, [entry(goal, "Never send [REDACTED:openai_key]")]);
  assert.throws(() => normalizeSpec(goal, tasks, [entry("Protect")]),
    error => !error.message.includes(key) && error.message.includes("REDACTED"));
});
