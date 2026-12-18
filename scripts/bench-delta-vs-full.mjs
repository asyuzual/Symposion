#!/usr/bin/env node
/**
 * Controlled A/B benchmark: Delta-Cursor Native Thread Resume vs Stateless Full-Transcript Replay.
 *
 * Uses official subscription-backed `codex` CLI (no API key) across 3 identical turns
 * in two isolated Symposion banquets, measuring prompt bytes, true per-turn uncached/cached
 * tokens (diffing Codex's thread-cumulative usage), and wall-clock latency.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SymposionStore } from "../src/store.mjs";
import { summonIntoRoom } from "../src/adapters/index.mjs";

const workspace = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
const pinTarget = process.argv[3] || "worker/index.mjs";
const effort = process.argv[4] || "low";

const PROMPTS = [
  {
    from: "host",
    intent: "proposal",
    body: "Round 1: Propose a concrete architecture for media storage and abuse prevention in this codebase. Give 3 concise bullet points.",
  },
  {
    from: "host",
    intent: "critique",
    body: "Round 2: What breaks if the deployment lacks object storage, and how should private attachments be protected from public CDN caching? Answer in 3 concise bullets.",
  },
  {
    from: "host",
    intent: "question",
    body: "Round 3: Given Rounds 1 and 2, state your final recommended P0 migration path in 3 concise bullets and close any open questions.",
  },
];

async function runArm(label, noResume) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `symposion-bench-${label}-`));
  const store = new SymposionStore(dir);
  const roomId = `bench-${label}`;
  store.createRoom({
    id: roomId,
    goal: `A/B Benchmark (${label}): media storage & privacy review`,
    mode: "debate",
    workspace,
  });
  if (fs.existsSync(path.resolve(workspace, pinTarget))) {
    store.pinContext(roomId, { kind: "file", target: pinTarget, lines: "1-240", pinnedBy: "host" });
  }

  const turns = [];
  for (let i = 0; i < PROMPTS.length; i++) {
    store.postMessage(roomId, PROMPTS[i]);
    const res = await summonIntoRoom(store, roomId, {
      runtime: "codex",
      handle: "codex",
      effort,
      noResume,
      noPrecedents: true,
      instruction: "Be concise (<=120 words). Respond strictly in valid JSON.",
    });
    turns.push({
      round: i + 1,
      mode: res.mode,
      deltaCount: res.deltaCount,
      promptBytes: res.promptBytes,
      latencyMs: res.message.latencyMs,
      sessionId: res.sessionId,
      usage: res.message.usage,
      summary: res.message.summary,
    });
  }

  const sum = (list, fn) => list.reduce((a, x) => a + fn(x), 0);
  const totalsAll3 = {
    promptBytes: sum(turns, (t) => t.promptBytes),
    uncachedInputTokens: sum(turns, (t) => t.usage?.uncachedInputTokens ?? 0),
    cachedInputTokens: sum(turns, (t) => t.usage?.cachedInputTokens ?? 0),
    totalInputTokens: sum(turns, (t) => t.usage?.inputTokens ?? 0),
    outputTokens: sum(turns, (t) => t.usage?.outputTokens ?? 0),
    latencyMs: sum(turns, (t) => t.latencyMs ?? 0),
  };
  const followUps = turns.slice(1);
  const totalsFollowUpRounds2And3 = {
    promptBytes: sum(followUps, (t) => t.promptBytes),
    uncachedInputTokens: sum(followUps, (t) => t.usage?.uncachedInputTokens ?? 0),
    cachedInputTokens: sum(followUps, (t) => t.usage?.cachedInputTokens ?? 0),
    totalInputTokens: sum(followUps, (t) => t.usage?.inputTokens ?? 0),
    outputTokens: sum(followUps, (t) => t.usage?.outputTokens ?? 0),
    latencyMs: sum(followUps, (t) => t.latencyMs ?? 0),
  };

  return { label, noResume, effort, turns, totalsAll3, totalsFollowUpRounds2And3 };
}

const pctSaved = (deltaVal, fullVal) =>
  fullVal > 0 ? Math.round(((fullVal - deltaVal) / fullVal) * 1000) / 10 : 0;

const armDelta = await runArm("delta-resume", false);
const armFull = await runArm("stateless-full", true);

const report = {
  ranAt: new Date().toISOString(),
  runtime: "codex-cli (ChatGPT subscription, pure-subscription mode)",
  effort,
  armDelta,
  armFull,
  savingsAll3TurnsPct: {
    promptBytes: pctSaved(armDelta.totalsAll3.promptBytes, armFull.totalsAll3.promptBytes),
    uncachedInputTokens: pctSaved(armDelta.totalsAll3.uncachedInputTokens, armFull.totalsAll3.uncachedInputTokens),
    latencyMs: pctSaved(armDelta.totalsAll3.latencyMs, armFull.totalsAll3.latencyMs),
  },
  savingsFollowUpRounds2And3Pct: {
    promptBytes: pctSaved(armDelta.totalsFollowUpRounds2And3.promptBytes, armFull.totalsFollowUpRounds2And3.promptBytes),
    uncachedInputTokens: pctSaved(
      armDelta.totalsFollowUpRounds2And3.uncachedInputTokens,
      armFull.totalsFollowUpRounds2And3.uncachedInputTokens
    ),
    latencyMs: pctSaved(armDelta.totalsFollowUpRounds2And3.latencyMs, armFull.totalsFollowUpRounds2And3.latencyMs),
  },
};

console.log(JSON.stringify(report, null, 2));
