// Temporary smoke test for the discussion workflow. This PR will be closed unmerged.
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSpec } from "../src/spec.mjs";

test("a draft-only request must retain the negation in its checks", () => {
  const plan = quotes => normalizeSpec("生成草稿，不发布", [{id: "draft"}],
    quotes.map(quote => ({quote, check: "核对原话 " + quote})));
  assert.throws(() => plan(["生成草稿", "发布"]), /Uncovered goal text/);
  assert.doesNotThrow(() => plan(["生成草稿", "不发布"]));
});
