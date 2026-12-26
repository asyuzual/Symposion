import test from "node:test";
import assert from "node:assert/strict";
import { parseAgyStreamJson } from "../src/adapters/antigravity.mjs";
import { parseClaudeStreamJson } from "../src/adapters/claude.mjs";
import { detectQuotaError } from "../src/adapters/quota.mjs";

const stream = (...events) => events.map(event => JSON.stringify(event)).join("\n");
const strict = { terminalOnly: true };
const usage = { input_tokens: 5, output_tokens: 2 };
const claude = { type: "result", subtype: "success", result: "first", usage };
const agy = { status: "SUCCESS", response: "first", usage };
const wrap = result => ({ event: "result", result });

test("Claude team results replace text, structured output and counters together", () => {
  const first = { ...claude, structured_output: { stale: true }, session_id: "one" };
  const data = stream(first, { type: "result", result: "last", usage: { input_tokens: 2 } });
  const parsed = parseClaudeStreamJson(data, strict);
  assert.equal(parsed.text, "last");
  assert.equal(parsed.usage, null);
  assert.equal(parsed.sessionId, "one");
  for (const prior of [claude, first]) {
    const empty = parseClaudeStreamJson(stream(prior, { type: "result", structured_output: null }), strict);
    assert.equal(empty.text, "");
    assert.equal(empty.usage, null);
  }
  const legacy = parseClaudeStreamJson(data);
  assert.equal(legacy.text, '{"stale":true}');
  assert.equal(legacy.usage.inputTokens, 5);
});

test("Claude team results never clear prior failures", () => {
  for (const failure of [{ ...claude, is_error: true }, { ...claude, subtype: "error_max_turns" }]) {
    const data = stream(failure, { type: "result", result: "later" });
    const parsed = parseClaudeStreamJson(data, strict);
    assert.equal(parsed.isError, true);
    assert.equal(parsed.text, "");
    assert.equal(parsed.usage, null);
    assert.equal(parseClaudeStreamJson(data).text, "later");
  }
});

test("Antigravity team results replace the entire receipt even without a response", () => {
  const first = wrap({ ...agy, structured_output: { stale: true } });
  const next = parseAgyStreamJson(stream(first, { status: "SUCCESS", response: "new" }), strict);
  assert.equal(next.text, "new");
  assert.equal(next.usage, null);
  for (const last of [{ status: "FAILED", error: "late" }, { status: "FAILED" }, { status: "SUCCESS" },
    wrap(null), wrap({})]) {
    const parsed = parseAgyStreamJson(stream(first, last), strict);
    assert.equal(parsed.status, last.status ?? null);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.text, "");
    assert.equal(parsed.usage, null);
    if (last.error) assert.deepEqual(parsed.errors, ["late"]);
  }
  const legacy = parseAgyStreamJson(stream(agy, { status: "FAILED", error: "late" }));
  assert.equal(legacy.ok, true);
  assert.equal(legacy.text, "first");
});

test("Antigravity cannot overwrite a terminal failure or erase a quota diagnostic", () => {
  for (const failure of [{ status: "FAILED" }, { ...agy, error: "old" }, wrap({ status: "FAILED" }),
    wrap({ ...agy, error: "old" }), { event: "error", error: "old" }]) {
    const parsed = parseAgyStreamJson(stream(failure, wrap(agy)), strict);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.text, "");
    assert.equal(parsed.errors.length, 1);
  }
  const data = stream(wrap({ status: "FAILED", error: { code: 429 } }), agy);
  assert.equal(detectQuotaError(parseAgyStreamJson(data, strict).errors.join(" ")).isQuota, true);
});

test("status on an Antigravity progress event cannot create or replace a team result", () => {
  const step = { event: "step_update", ...agy, conversation_id: "step" };
  const progress = { status: "RUNNING", conversation_id: "progress" };
  const info = { event: "tool", status: "FAILED", conversation_id: "tool" };
  assert.equal(parseAgyStreamJson(stream(step), strict).ok, false);
  assert.equal(parseAgyStreamJson(stream({ event: "result", ...agy }), strict).text, "first");
  const data = stream(progress, wrap({ ...agy, response: "final" }), step, info, progress);
  const parsed = parseAgyStreamJson(data, strict);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.text, "final");
  assert.equal(parsed.usage.outputTokens, 2);
});
