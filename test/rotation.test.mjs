import assert from "node:assert/strict";
import test from "node:test";
import { rotate } from "../src/rotation.mjs";

const BASE = {
  hasSession: true,
  compatible: true,
  compacted: false,
  boundary: true,
  turns: 4,
  remaining: 4,
  window: 6000,
  limit: 10000,
  live: 1600,
  delta: 160,
  cold: 900,
  cached: 0,
  unstable: false,
};

test("mismatch and session start", () => {
  assert.deepEqual(rotate({ ...BASE, hasSession: false, compatible: false }), {
    action: "start",
    reason: "no_session",
    savings: 0,
  });
  const mismatch = rotate({
    ...BASE,
    compatible: false,
    boundary: false,
    turns: 1,
    remaining: 2,
    window: 1000,
    cached: 800,
    live: 900,
    delta: 100,
    cold: 600,
  });
  assert.deepEqual(mismatch, { action: "switch", reason: "incompatible", savings: -1475 });

  const compacted = rotate({ ...BASE, compacted: true, boundary: false, turns: 0 });
  assert.equal(compacted.action, "switch");
  assert.equal(compacted.reason, "compacted");
});

test("hard limit switches at 90% capacity", () => {
  const atLimit = rotate({
    ...BASE,
    window: 8700,
    delta: 300,
    boundary: false,
    unstable: true,
    turns: 1,
    remaining: 1,
  });
  assert.equal(atLimit.action, "switch");
  assert.equal(atLimit.reason, "hard_limit");

  const belowLimit = rotate({ ...BASE, window: 8700, delta: 299, boundary: false });
  assert.deepEqual(belowLimit, { action: "stay", reason: "not_boundary", savings: 0 });
});

test("hot vs cold cache and startup cost", () => {
  const short = { ...BASE, remaining: 2 };
  const hotCache = rotate({ ...short, cached: 5800 });
  assert.deepEqual(hotCache, { action: "stay", reason: "low_roi", savings: 0 });

  const coldCache = rotate({ ...short, cached: 0 });
  assert.deepEqual(coldCache, { action: "switch", reason: "positive_roi", savings: 3950 });

  const expensiveColdStart = rotate({ ...BASE, cached: 0, cold: 12000 });
  assert.deepEqual(expensiveColdStart, { action: "stay", reason: "low_roi", savings: 0 });
});

test("both prefixes are warm after the first turn regardless of initial cache hits", () => {
  const hot = {
    ...BASE, window: 100000, cached: 100000, limit: 200000,
    live: 30000, delta: 0, cold: 10000, remaining: 10,
  };
  assert.deepEqual(rotate(hot), { action: "switch", reason: "positive_roi", savings: 130000 });

  const cold = { ...hot, cached: 0, live: 90000 };
  assert.deepEqual(rotate(cold), { action: "stay", reason: "low_roi", savings: 0 });
  // A forced switch exposes the negative estimate that staying avoids.
  assert.equal(rotate({ ...cold, compacted: true }).savings, -5000);
});

test("never thrash across gates or correction bursts", () => {
  assert.equal(rotate({ ...BASE, boundary: false }).action, "stay");
  assert.equal(rotate({ ...BASE, unstable: true }).reason, "unstable");
  assert.equal(rotate({ ...BASE, turns: 0 }).reason, "cooldown");
  assert.equal(rotate({ ...BASE, turns: 2 }).reason, "cooldown");
  assert.equal(rotate({ ...BASE, remaining: 1 }).reason, "short_horizon");
  assert.equal(rotate({ ...BASE, window: 4999 }).reason, "below_watermark");
});

test("beneficial change switches at phase boundary", () => {
  const res = rotate({
    ...BASE,
    turns: 3,
    remaining: 3,
    window: 5000,
    live: 1200,
    delta: 200,
    cold: 600,
    cached: 2000,
  });
  assert.deepEqual(res, { action: "switch", reason: "positive_roi", savings: 3300 });
});

test("fixed overhead is excluded from savings but counted against full capacity", () => {
  const x = { ...BASE, fixed: 5000 };
  assert.deepEqual(rotate(x), { action: "stay", reason: "low_roi", savings: 0 });
  assert.equal(rotate({ ...x, window: 9000 }).reason, "hard_limit");
  assert.equal(rotate({ ...BASE, fixed: 1000 }).savings, rotate(BASE).savings - 1750);
  assert.equal(rotate({ ...BASE, fixed: 6000, compacted: true }).savings,
    rotate({ ...BASE, fixed: 8000, compacted: true }).savings);
});
