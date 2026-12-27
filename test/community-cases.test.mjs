// A contribution is data. Use the same coverage check as a team preview.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readDocument } from "../src/local-checks.mjs";
import { normalizeSpec } from "../src/spec.mjs";
import { scrubSecrets } from "../src/store.mjs";

const dir = new URL("./cases/", import.meta.url);
const filenames = fs.readdirSync(dir).filter(f => f !== "README.md" && !f.startsWith(".")).sort();
const clean = s => typeof s === "string" && s.trim() && !s.includes("\0") &&
  s.isWellFormed() && !scrubSecrets(s).hits.length;

function checkExample(data) {
  assert.ok(data && Object.keys(data).sort().join(" ") === "expected goal quotes why",
    "Use exactly goal, quotes, expected and why");
  const { goal, quotes, expected, why } = data;
  assert.ok(clean(goal) && clean(why), "Use nonempty, sanitized text in goal and why");
  assert.ok(Array.isArray(quotes) && quotes.length >= 1 && quotes.length <= 24 &&
    quotes.every(clean) && new Set(quotes).size === quotes.length, "Use 1–24 distinct, sanitized quotes");
  assert.ok(["covered", "missing", "not_found"].includes(expected), "Expected covered, missing or not_found");
  const spec = quotes.map((quote, i) => ({ quote, check: "check " + i }));
  let outcome = "covered";
  try {
    normalizeSpec(goal, [{ id: "example" }], spec);
  } catch (e) {
    if (e.message.startsWith("Uncovered goal text")) outcome = "missing";
    else if (e.message.startsWith("Each spec quote must be an exact substring")) outcome = "not_found";
    else throw e;
  }
  assert.equal(outcome, expected, "Literal goal coverage");
}

test("case collection is not empty", () => assert.ok(filenames.length));
for (const name of filenames) {
  assert.match(name, /^[a-z0-9][a-z0-9-]{0,63}\.json$/, "Use a short lowercase slug.json");
  test("community case · " + name, () => {
    const file = new URL(name, dir);
    const info = fs.lstatSync(file);
    assert.ok(info.isFile() && info.size <= 16384, "Use a regular JSON file up to 16 KiB");
    checkExample(readDocument(fs.readFileSync(file)));
  });
}
test("case format rejects executable fields, empty quotes and false expectations", () => {
  const data = { goal: "Draft only", quotes: ["Draft"], expected: "missing", why: "Lost a constraint" };
  checkExample(data);
  checkExample({ ...data, quotes: ["Publish"], expected: "not_found" });
  for (const change of [{ command: "demo" }, { quotes: [] }, { expected: "covered" }, { why: "" }])
    assert.throws(() => checkExample({ ...data, ...change }));
});
