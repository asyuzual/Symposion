import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SymposionStore, scrubSecrets } from "../src/store.mjs";
import { summonIntoRoom, runBlindRound, runRelay } from "../src/adapters/index.mjs";
import { createMcpHandler } from "../src/mcp-server.mjs";
import { createUiServer } from "../src/ui-server.mjs";
import { renderSalonHtml } from "../src/ui-page.mjs";
import { runSetup, runUninstall, stripMcpTomlSections } from "../src/setup.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "..", "bin", "symposion.mjs");

function makeTempDir(prefix = "symposion-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("Store: banquet lifecycle, delta cursors, typed cruxes, belief revisions, pins, claims, and living BANQUET.md", () => {
  const dir = makeTempDir();
  const ws = makeTempDir("symposion-ws-");
  const sampleFile = path.join(ws, "worker.mjs");
  fs.writeFileSync(sampleFile, "export function serve() {\n  return 42;\n}\n");

  const store = new SymposionStore(dir);
  const room = store.createRoom({
    id: "design-01",
    goal: "Evaluate rate limiting and media storage",
    mode: "debate",
    workspace: ws,
  });
  assert.equal(room.id, "design-01");
  assert.equal(room.phase, "blind_intake");
  assert.ok(fs.existsSync(store.markdownFile("design-01")));

  const pin = store.pinContext("design-01", { kind: "file", target: "worker.mjs", lines: "1-3", pinnedBy: "human" });
  assert.equal(pin.id, "pin-01");
  const readBack = store.readPin("design-01", "pin-01", { startLine: 1, endLine: 2 });
  assert.equal(readBack.content, "export function serve() {\n  return 42;");

  store.joinParticipant("design-01", { handle: "neon", vendor: "google", model: "gemini-4-neon" });
  store.joinParticipant("design-01", { handle: "codex", vendor: "openai", model: "codex-default" });

  const m1 = store.postMessage("design-01", {
    from: "neon",
    intent: "proposal",
    body: "Store owner images in R2 and disable guest uploads.",
    handoffTo: "codex",
  });
  assert.equal(m1.seq, 1);

  const deltaForCodex = store.readDeltaForParticipant("design-01", "codex");
  assert.equal(deltaForCodex.messages.length, 1);
  assert.equal(deltaForCodex.newCursor, 1);

  const m2 = store.postMessage("design-01", {
    from: "codex",
    intent: "critique",
    body: "Shared content-addressed hashes break naive MEDIA.delete.",
    objections: [{ severity: "critical", text: "Deleting shared SHA-256 object breaks other references." }],
    cruxes: [
      { kind: "value_fork", title: "Keep Turnstile on roadmap?", detail: "Extra friction vs anomaly defense" },
      { kind: "empirical_probe", title: "Does Sites strip spoofed headers?", probe: "curl -H 'oai-authenticated-user-email: owner' /api/memos" },
    ],
    revisions: [{ from: "Allow guest uploads", to: "Disable guest uploads", because: "Moderation risk outweighs value" }],
    handoffTo: "neon",
  });
  assert.deepEqual(m2.ledgerIds, ["O1", "X1", "X2"]);

  // Epistemic lifecycle: conversational resolution maps to "agreed", then owner upgrades to "verified"
  store.postMessage("design-01", {
    from: "neon",
    intent: "answer",
    body: "Agreed — adding memo_media reference table.",
    resolutions: [{ id: "O1", status: "resolved", note: "Adopted memo_media ref-count table" }],
  });
  let state = store.loadRoom("design-01");
  assert.equal(state.ledger.objections[0].status, "agreed");

  store.updateObjectionState("design-01", "O1", { status: "verified", note: "Unit test passed", by: "human" });
  state = store.loadRoom("design-01");
  assert.equal(state.ledger.objections[0].status, "verified");

  // Resolve value fork & empirical probe
  store.resolveCrux("design-01", "X1", { resolution: "Drop Turnstile, rely on daily circuit breaker", by: "human" });
  store.resolveCrux("design-01", "X2", { resolution: "Confirmed header stripped by platform", by: "human" });

  // Conclude the evening and save a Precedent
  const concluded = store.concludeRoom("design-01", {
    summary: "Settled on memo_media ref table and no Turnstile.",
    precedent: {
      decision: "Prefer daily write circuit breaker over CAPTCHA/Turnstile on personal sites.",
      reopeningCondition: "Reconsider if daily circuit breaker triggers more than twice per month.",
    },
  });
  assert.equal(concluded.room.status, "concluded");
  assert.equal(concluded.savedPrecedents.length, 1);
  assert.equal(concluded.savedPrecedents[0].id, "P1");
  assert.ok(fs.existsSync(store.precedentsMarkdownFile()));

  const md = fs.readFileSync(store.markdownFile("design-01"), "utf8");
  assert.match(md, /Symposion Banquet: `design-01`/);
  assert.match(md, /Value Forks/);
  assert.match(md, /Empirical Probes/);
  assert.match(md, /Belief revised:/);
});

test("Secret scrubber redacts common credentials before persistence", () => {
  const input = "Key sk-proj-abcdefghijklmnopqrstuvwxyz123456 and AIzaSyD-12345678901234567890123456789012345";
  const { text, hits } = scrubSecrets(input);
  assert.ok(!text.includes("sk-proj-"));
  assert.ok(!text.includes("AIzaSyD-"));
  assert.equal(hits.length, 2);
});

test("Antigravity `agy -p` adapter supports --conversation delta resume, enforces useG1Credits=false, normalizes uncached tokens, and strips paid API keys", async () => {
  const dir = makeTempDir();
  const ws = makeTempDir("symposion-ws-");
  const binDir = makeTempDir("symposion-bins-");
  const logFile = path.join(binDir, "agy-calls.jsonl");

  const fakeAgy = path.join(binDir, "fake-agy");
  fs.writeFileSync(
    fakeAgy,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  args,
  geminiKeyPresent: Boolean(process.env.GEMINI_API_KEY),
  googleKeyPresent: Boolean(process.env.GOOGLE_API_KEY),
}) + "\\n");
const isResume = args.includes("--conversation");
const payload = isResume
  ? { intent: "decision", summary: "Confirmed on resumed agy conversation", body: "Resumed cleanly with delta only.", objections: [], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: null }
  : { intent: "answer", summary: "Initial agy reply", body: "Answered via official agy -p.", objections: [], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: "codex" };
console.log(JSON.stringify({ event: "init", conversation_id: "agy-conv-999", init: { model: "gemini-4-carbon-low" } }));
console.log(JSON.stringify({
  event: "result",
  result: {
    conversation_id: "agy-conv-999",
    status: "SUCCESS",
    response: JSON.stringify(payload),
    structured_output: payload,
    usage: { input_tokens: 1200, output_tokens: 95, thinking_tokens: 40, cache_read_tokens: isResume ? 900 : 100 }
  }
}));
`,
    { mode: 0o755 }
  );

  const prevAgy = process.env.SYMPOSION_AGY_BIN;
  const prevGem = process.env.GEMINI_API_KEY;
  process.env.SYMPOSION_AGY_BIN = fakeAgy;
  process.env.GEMINI_API_KEY = "AIzaShouldBeStrippedInPureSubscriptionMode12345";
  try {
    const store = new SymposionStore(dir);
    store.createRoom({ id: "agy-room", goal: "Verify Codex->Antigravity agy -p", workspace: ws });
    store.postMessage("agy-room", { from: "codex", intent: "proposal", body: "Codex asks Antigravity #1" });

    const r1 = await summonIntoRoom(store, "agy-room", { runtime: "antigravity" });
    assert.equal(r1.mode, "fresh_thread");
    assert.equal(r1.sessionId, "agy-conv-999");

    store.postMessage("agy-room", { from: "codex", intent: "answer", body: "Codex follow-up #3" });
    const r2 = await summonIntoRoom(store, "agy-room", { runtime: "antigravity" });
    assert.equal(r2.mode, "delta_resumed");
    assert.equal(r2.deltaCount, 1);
    assert.equal(r2.message.usage.uncachedInputTokens, 1200);
    assert.equal(r2.message.usage.cachedInputTokens, 900);

    const logs = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(logs[0].geminiKeyPresent, false);
    assert.ok(logs[0].args.includes('{"useG1Credits":false}'));
    assert.ok(logs[0].args.includes("--disable-slash-commands"));
    assert.ok(logs[0].args.includes("--sandbox"));
    assert.ok(!logs[0].args.includes("plan"));
    assert.ok(logs[1].args.includes("--conversation") && logs[1].args.includes("agy-conv-999"));
  } finally {
    if (prevAgy === undefined) delete process.env.SYMPOSION_AGY_BIN;
    else process.env.SYMPOSION_AGY_BIN = prevAgy;
    if (prevGem === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGem;
  }
});

test("First-class Concurrent Blind Round + Delayed Precedent Recall (anti-anchoring proof)", async () => {
  const dir = makeTempDir();
  const ws = makeTempDir("symposion-ws-");
  const binDir = makeTempDir("symposion-bins-");
  const logFile = path.join(binDir, "blind-recall.jsonl");

  const fakeCodex = path.join(binDir, "fake-codex");
  fs.writeFileSync(
    fakeCodex,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ cli: "codex", isResume: args[1] === "resume", stdin }) + "\\n");
const payload = {
  intent: args[1] === "resume" ? "critique" : "proposal",
  summary: args[1] === "resume" ? "Codex R2 checking precedent" : "Codex blind R1",
  body: args[1] === "resume" ? "Reviewed peer blind view and prior precedent." : "Codex independent R1 view.",
  objections: [], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: null
};
console.log(JSON.stringify({ type: "thread.started", thread_id: "codex-blind-t1" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", phase: "final_answer", text: JSON.stringify(payload) } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: args[1] === "resume" ? 2500 : 1200, cached_input_tokens: args[1] === "resume" ? 1100 : 0, output_tokens: 100 } }));
`,
    { mode: 0o755 }
  );

  const fakeAgy = path.join(binDir, "fake-agy");
  fs.writeFileSync(
    fakeAgy,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const pIdx = args.indexOf("-p");
const prompt = args[pIdx + 1] || "";
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ cli: "agy", isResume: args.includes("--conversation"), stdin: prompt }) + "\\n");
const payload = {
  intent: "proposal",
  summary: "Agy blind R1",
  body: "Antigravity independent R1 view.",
  objections: [], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: null
};
console.log(JSON.stringify({ event: "init", conversation_id: "agy-blind-c1", init: { model: "claude-sonnet-5-5-medium" } }));
console.log(JSON.stringify({ event: "result", result: { conversation_id: "agy-blind-c1", status: "SUCCESS", structured_output: payload, usage: { input_tokens: 900, output_tokens: 80, cache_read_tokens: 0 } } }));
`,
    { mode: 0o755 }
  );

  const prevC = process.env.SYMPOSION_CODEX_BIN;
  const prevA = process.env.SYMPOSION_AGY_BIN;
  process.env.SYMPOSION_CODEX_BIN = fakeCodex;
  process.env.SYMPOSION_AGY_BIN = fakeAgy;
  try {
    const store = new SymposionStore(dir);
    // Save a prior precedent from an earlier banquet on the same workspace
    store.savePrecedent({
      decision: "Never run Cron Triggers for personal blog media cleanup.",
      reopeningCondition: "Reopen if orphan R2 storage exceeds 1 GB.",
      workspace: ws,
      sourceRoomId: "prior-banquet",
      tags: ["media", "r2"],
    });

    store.createRoom({ id: "new-media-banquet", goal: "Design R2 media cleanup and caching", workspace: ws });

    // 1. Concurrent Blind Round 1: NEITHER guest sees the other AND NEITHER sees prior precedent P1!
    const blindRes = await runBlindRound(store, "new-media-banquet", ["codex", "antigravity"]);
    assert.equal(blindRes.errors.length, 0);
    assert.equal(blindRes.results.length, 2);
    assert.deepEqual(blindRes.results[0].recalledPrecedentIds, []);
    assert.deepEqual(blindRes.results[1].recalledPrecedentIds, []);

    // 2. Round 2 (post-blind): Codex resumes native thread AND receives Delayed Precedent P1!
    const r2 = await summonIntoRoom(store, "new-media-banquet", { runtime: "codex" });
    assert.equal(r2.mode, "delta_resumed");
    assert.deepEqual(r2.recalledPrecedentIds, ["P1"]);

    // 3. Round 2 with noPrecedents=true (A/B withhold flag): precedent is withheld!
    const r3 = await summonIntoRoom(store, "new-media-banquet", { runtime: "antigravity", noPrecedents: true, allowClaudeViaGoogle: true });
    assert.deepEqual(r3.recalledPrecedentIds, []);

    const logs = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    // Verify Blind Round 1 prompts NEVER contained P1 or each other's text
    const blindLogs = logs.filter((l) => !l.isResume);
    assert.equal(blindLogs.length, 2);
    for (const bl of blindLogs) {
      assert.ok(!bl.stdin.includes("Never run Cron Triggers"), "Blind Round 1 must NOT inject prior precedents!");
      assert.ok(!bl.stdin.includes("independent R1 view"), "Blind Round 1 must NOT leak peer Round 1!");
    }
    // Verify post-blind Codex R2 DID receive P1 and its reopening condition
    const codexR2Log = logs.find((l) => l.cli === "codex" && l.isResume);
    assert.match(codexR2Log.stdin, /Never run Cron Triggers/);
    assert.match(codexR2Log.stdin, /Reopen if: Reopen if orphan R2 storage exceeds 1 GB/);
  } finally {
    if (prevC === undefined) delete process.env.SYMPOSION_CODEX_BIN;
    else process.env.SYMPOSION_CODEX_BIN = prevC;
    if (prevA === undefined) delete process.env.SYMPOSION_AGY_BIN;
    else process.env.SYMPOSION_AGY_BIN = prevA;
  }
});

test("Relay stagnation guardrail halts trivial ping-pong automatically instead of looping", async () => {
  const dir = makeTempDir();
  const ws = makeTempDir("symposion-ws-");
  const binDir = makeTempDir("symposion-bins-");

  const fakeCodex = path.join(binDir, "fake-codex-pingpong");
  fs.writeFileSync(
    fakeCodex,
    `#!/usr/bin/env node
import fs from "node:fs";
fs.readFileSync(0, "utf8");
const payload = { intent: "fyi", summary: "Thanks, sounds good!", body: "Thanks, sounds good!", objections: [], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: "codex" };
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-ping" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", phase: "final_answer", text: JSON.stringify(payload) } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 } }));
`,
    { mode: 0o755 }
  );

  const prev = process.env.SYMPOSION_CODEX_BIN;
  process.env.SYMPOSION_CODEX_BIN = fakeCodex;
  try {
    const store = new SymposionStore(dir);
    store.createRoom({ id: "pingpong", goal: "Test stagnation guard", workspace: ws });
    const res = await runRelay(store, "pingpong", ["codex"], { maxTurns: 6 });
    assert.equal(res.stopReason, "stagnation_guard_triggered");
    assert.equal(res.turns.length, 2);
  } finally {
    if (prev === undefined) delete process.env.SYMPOSION_CODEX_BIN;
    else process.env.SYMPOSION_CODEX_BIN = prev;
  }
});

test("Summon + Delta-Cursor Native Thread Resume works end-to-end with mock Codex & Claude CLIs (including cumulative token diffing)", async () => {
  const dir = makeTempDir();
  const ws = makeTempDir("symposion-ws-");
  const binDir = makeTempDir("symposion-bins-");

  const fakeCodex = path.join(binDir, "fake-codex");
  fs.writeFileSync(
    fakeCodex,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
fs.readFileSync(0, "utf8");
const isResume = args[1] === "resume";
const payload = isResume
  ? { intent: "decision", summary: "Confirmed after delta sync", body: "Looks solid.", objections: [], questions: [], resolutions: [{ id: "O1", status: "verified", note: "Checked" }], cruxes: [], revisions: [], handoff_to: null }
  : { intent: "critique", summary: "Edge case found", body: "Found bug.", objections: [{ severity: "important", text: "Retry loop lacks jitter" }], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: "claude" };
console.log(JSON.stringify({ type: "thread.started", thread_id: "codex-thread-abc" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", phase: "final_answer", text: JSON.stringify(payload) } }));
// Cumulative thread tokens: Turn 1 = 1000, Turn 2 = 1400 (delta = 400!)
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: isResume ? 1400 : 1000, cached_input_tokens: isResume ? 1200 : 800, output_tokens: isResume ? 150 : 90 } }));
`,
    { mode: 0o755 }
  );

  const fakeClaude = path.join(binDir, "fake-claude");
  fs.writeFileSync(
    fakeClaude,
    `#!/usr/bin/env node
import fs from "node:fs";
fs.readFileSync(0, "utf8");
const payload = { intent: "answer", summary: "Added jitter", body: "Added full jitter to retry.", objections: [], questions: [], resolutions: [{ id: "O1", status: "agreed", note: "Added jitter" }], cruxes: [], revisions: [], handoff_to: "codex" };
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "claude-sess-xyz", model: "claude-opus-5-5" }));
console.log(JSON.stringify({ type: "result", session_id: "claude-sess-xyz", is_error: false, structured_output: payload, usage: { input_tokens: 400, cache_read_input_tokens: 600, output_tokens: 70 } }));
`,
    { mode: 0o755 }
  );

  const prevC = process.env.SYMPOSION_CODEX_BIN;
  const prevL = process.env.SYMPOSION_CLAUDE_BIN;
  process.env.SYMPOSION_CODEX_BIN = fakeCodex;
  process.env.SYMPOSION_CLAUDE_BIN = fakeClaude;
  try {
    const store = new SymposionStore(dir);
    store.createRoom({ id: "retry-design", goal: "Review retry policy", workspace: ws });
    store.postMessage("retry-design", { from: "human", intent: "proposal", body: "Fixed 5s retry delay." });

    const r1 = await summonIntoRoom(store, "retry-design", { runtime: "codex" });
    assert.equal(r1.mode, "fresh_thread");
    assert.equal(r1.message.usage.inputTokens, 1000);

    const r2 = await summonIntoRoom(store, "retry-design", { runtime: "claude" });
    assert.equal(r2.sessionId, "claude-sess-xyz");

    const r3 = await summonIntoRoom(store, "retry-design", { runtime: "codex" });
    assert.equal(r3.mode, "delta_resumed");
    // True per-turn delta diffed from Codex cumulative 1400 - 1000 = 400!
    assert.equal(r3.message.usage.inputTokens, 400);
    assert.equal(r3.message.usage.outputTokens, 60);
    assert.equal(store.loadRoom("retry-design").ledger.objections[0].status, "verified");
  } finally {
    if (prevC === undefined) delete process.env.SYMPOSION_CODEX_BIN;
    else process.env.SYMPOSION_CODEX_BIN = prevC;
    if (prevL === undefined) delete process.env.SYMPOSION_CLAUDE_BIN;
    else process.env.SYMPOSION_CLAUDE_BIN = prevL;
  }
});

test("MCP server handles initialize, 14 tools, resources (BANQUET.md & PRECEDENTS.md), read_pin, and prompts", async () => {
  const dir = makeTempDir();
  const { handleRequest } = createMcpHandler({ baseDir: dir });

  const init = await handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.serverInfo.name, "symposion");

  const tools = await handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(tools.result.tools.length, 14);
  assert.ok(tools.result.tools.some((t) => t.name === "symposion_blind_round"));
  assert.ok(tools.result.tools.some((t) => t.name === "symposion_conclude"));

  const create = await handleRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "symposion_create_room", arguments: { room_id: "mcp-banquet", goal: "MCP test", workspace: dir } },
  });
  assert.equal(create.result.isError, false);

  fs.writeFileSync(path.join(dir, "pinned.txt"), "alpha\nbeta\ngamma\n");
  await handleRequest({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "symposion_pin", arguments: { room_id: "mcp-banquet", target: "pinned.txt" } },
  });
  const readPinRes = await handleRequest({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "symposion_read_pin", arguments: { room_id: "mcp-banquet", pin_id: "pin-01", start_line: 2, end_line: 3 } },
  });
  assert.equal(JSON.parse(readPinRes.result.content[0].text).content, "beta\ngamma");

  await handleRequest({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      name: "symposion_conclude",
      arguments: { room_id: "mcp-banquet", summary: "Done", precedent_decision: "Always test pins.", reopening_condition: "If format changes." },
    },
  });

  const resources = await handleRequest({ jsonrpc: "2.0", id: 7, method: "resources/list" });
  assert.ok(resources.result.resources.some((r) => r.uri === "symposion://banquet/mcp-banquet/BANQUET.md"));
  assert.ok(resources.result.resources.some((r) => r.uri === "symposion://precedents/PRECEDENTS.md"));

  const prompt = await handleRequest({
    jsonrpc: "2.0",
    id: 8,
    method: "prompts/get",
    params: { name: "symposion_banquet", arguments: { room_id: "mcp-banquet", goal: "Test" } },
  });
  assert.match(prompt.result.messages[0].content.text, /symposion_blind_round/);
});

test("Editorial Salon HTML embeds syntactically valid JavaScript and required brand copy", () => {
  const html = renderSalonHtml({ baseDir: "/tmp/test" });
  assert.match(html, /Save a seat for Socrates\./);
  assert.match(html, /aria-label="Start discussion"/);
  assert.match(html, /New discussion/);
  assert.match(html, /Invite a guest/);
  assert.match(html, /What’s on your mind\?/);
  assert.match(html, /has the floor\./);
  assert.match(html, /is gathering their thoughts\./);
  assert.match(html, /Conclude the evening/);
  assert.match(html, /class="welcome-line"/);

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, "Expected inline <script> block");
  // Throws SyntaxError if any template escaping or JS syntax error exists
  new Function(scriptMatch[1]);
});

test("UI HTTP server serves Editorial Salon, typed cruxes, conclude/precedents, markdown export, and rejects non-loopback Host headers", async () => {
  const dir = makeTempDir();
  const ui = createUiServer({ baseDir: dir, port: 0 });
  const info = await ui.listen();
  try {
    const htmlRes = await fetch(info.url);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Save a seat for Socrates/);

    const createRes = await fetch(`${info.url}/api/rooms`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "ui-banquet", goal: "Test Salon UI", workspace: dir }),
    });
    assert.equal(createRes.status, 201);

    const cruxRes = await fetch(`${info.url}/api/rooms/ui-banquet/cruxes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "empirical_probe", title: "Measure payload size", probe: "SELECT SUM(LENGTH(media_json)) FROM memos" }),
    });
    assert.equal(cruxRes.status, 201);

    const concludeRes = await fetch(`${info.url}/api/rooms/ui-banquet/conclude`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        summary: "Measured first.",
        precedent: { decision: "Measure before migrating.", reopeningCondition: "When payload > 1MB." },
      }),
    });
    assert.equal(concludeRes.status, 200);

    const exportRes = await fetch(`${info.url}/api/rooms/ui-banquet/export`);
    assert.equal(exportRes.status, 200);
    assert.match(await exportRes.text(), /Symposion Banquet: `ui-banquet`/);

    // Reject DNS-rebinding Host header
    const net = await import("node:net");
    const statusLine = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: info.port }, () => {
        sock.write("GET /api/rooms HTTP/1.1\r\nHost: evil.example.com\r\nConnection: close\r\n\r\n");
      });
      let data = "";
      sock.on("data", (c) => (data += c.toString("utf8")));
      sock.on("end", () => resolve(data.split("\r\n")[0]));
      sock.on("error", reject);
    });
    assert.match(statusLine, /403/);
  } finally {
    await ui.close();
  }
});

test("Real stdio MCP subprocess responds cleanly over newline-delimited JSON-RPC", async () => {
  const dir = makeTempDir();
  const child = spawn(process.execPath, [BIN_PATH, "mcp", "--home", dir], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => (out += c.toString("utf8")));
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  child.stdin.end();
  await new Promise((resolve) => child.on("close", resolve));
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].result.serverInfo.name, "symposion");
  assert.equal(lines[1].result.tools.length, 14);
});

test("O1/O5/O8 regression: concurrent multi-process writers & kernel SQLite lock auto-releases on SIGKILL", async () => {
  const dir = makeTempDir();
  const store = new SymposionStore(dir);
  store.createRoom({ id: "concurrent-room", goal: "Parallel writers", workspace: dir });

  // 4 concurrent child processes writing simultaneously
  const workerScript = `
    import { SymposionStore } from ${JSON.stringify(path.resolve(__dirname, "../src/store.mjs"))};
    const store = new SymposionStore(${JSON.stringify(dir)});
    const idx = process.argv[2];
    store.postMessage("concurrent-room", { from: "peer" + idx, intent: "critique", body: "Msg " + idx, objections: [{ severity: "important", text: "Obj " + idx }] });
  `;
  const procs = [1, 2, 3, 4].map(
    (i) =>
      new Promise((resolve, reject) => {
        const c = spawn(process.execPath, ["--input-type=module", "-e", workerScript, String(i)]);
        c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
      })
  );
  await Promise.all(procs);
  const msgs = store.readMessages("concurrent-room", { limit: 0 });
  assert.deepEqual(msgs.map((m) => m.seq), [1, 2, 3, 4]);
  assert.deepEqual(store.loadRoom("concurrent-room").ledger.objections.map((o) => o.id), ["O1", "O2", "O3", "O4"]);

  // Kernel lock auto-release on SIGKILL
  const holderScript = `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(${JSON.stringify(store.lockFile("concurrent-room"))});
    db.exec("BEGIN EXCLUSIVE;");
    process.stdout.write("LOCKED\\n");
    setInterval(() => {}, 10000);
  `;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", holderScript]);
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  assert.throws(() => store.withRoomLock("concurrent-room", () => {}, { timeoutMs: 120 }), /Timed out/);
  holder.kill("SIGKILL");
  await new Promise((resolve) => holder.on("close", resolve));
  const m5 = store.postMessage("concurrent-room", { from: "human", intent: "fyi", body: "Acquired immediately after SIGKILL" });
  assert.equal(m5.seq, 5);
});

test("O2/O3/O4 regression: mid-generation peer post never skipped, failed turn rejected, truncated JSONL tail repaired", async () => {
  const dir = makeTempDir();
  const store = new SymposionStore(dir);
  store.createRoom({ id: "reliability", goal: "Reliability regressions", workspace: dir });
  store.joinParticipant("reliability", { handle: "codex", vendor: "openai", model: "codex-default" });
  store.postMessage("reliability", { from: "human", intent: "proposal", body: "Initial #1" });

  // Simulate intervening #2 posted while codex was generating with deliveredThroughSeq=1
  store.postMessage("reliability", { from: "claude", intent: "critique", body: "Intervening #2" });
  store.postMessage("reliability", { from: "codex", intent: "answer", body: "Codex reply #3", deliveredThroughSeq: 1 });
  const nextDelta = store.readDeltaForParticipant("reliability", "codex");
  assert.deepEqual(nextDelta.messages.map((m) => m.seq), [2]);

  // Truncated JSONL tail repair during crash recovery
  fs.appendFileSync(store.transcriptFile("reliability"), '{"seq":4,"broken');
  const m4 = store.postMessage("reliability", { from: "human", intent: "fyi", body: "Clean after tail repair" });
  assert.equal(m4.seq, 4);

  // O3: commentary + turn.failed + exit 1 rejected without posting
  const binDir = makeTempDir("symposion-fail-");
  const badCodex = path.join(binDir, "bad-codex");
  fs.writeFileSync(
    badCodex,
    `#!/usr/bin/env node
import fs from "node:fs";
fs.readFileSync(0, "utf8");
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", phase: "commentary", text: "Thinking..." } }));
console.log(JSON.stringify({ type: "turn.failed", error: { message: "boom" } }));
process.exit(1);
`,
    { mode: 0o755 }
  );
  const prev = process.env.SYMPOSION_CODEX_BIN;
  process.env.SYMPOSION_CODEX_BIN = badCodex;
  try {
    await assert.rejects(() => summonIntoRoom(store, "reliability", { runtime: "codex" }), /turn\.failed/);
    assert.equal(store.loadRoom("reliability").seq, 4);
  } finally {
    if (prev === undefined) delete process.env.SYMPOSION_CODEX_BIN;
    else process.env.SYMPOSION_CODEX_BIN = prev;
  }
});

test("Quota exhaustion pauses banquet gracefully without losing cursor or native session and resumes cleanly", async () => {
  const dir = makeTempDir();
  const ws = makeTempDir("symposion-ws-");
  const binDir = makeTempDir("symposion-q-");
  const countFile = path.join(binDir, "count.txt");
  fs.writeFileSync(countFile, "0");

  const quotaCodex = path.join(binDir, "quota-codex");
  fs.writeFileSync(
    quotaCodex,
    `#!/usr/bin/env node
import fs from "node:fs";
fs.readFileSync(0, "utf8");
const n = Number(fs.readFileSync(${JSON.stringify(countFile)}, "utf8")) + 1;
fs.writeFileSync(${JSON.stringify(countFile)}, String(n));
if (n === 2) {
  console.error("Error 429: usage limit reached. Resets in 15m.");
  process.exit(1);
}
const payload = { intent: "answer", summary: "Turn " + n, body: "Body " + n, objections: [], questions: [], resolutions: [], cruxes: [], revisions: [], handoff_to: null };
console.log(JSON.stringify({ type: "thread.started", thread_id: "quota-thread-1" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", phase: "final_answer", text: JSON.stringify(payload) } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 300 * n, cached_input_tokens: 100, output_tokens: 40 } }));
`,
    { mode: 0o755 }
  );

  const prev = process.env.SYMPOSION_CODEX_BIN;
  process.env.SYMPOSION_CODEX_BIN = quotaCodex;
  try {
    const store = new SymposionStore(dir);
    store.createRoom({ id: "quota-banquet", goal: "Test quota pause/resume", workspace: ws });
    store.postMessage("quota-banquet", { from: "human", intent: "proposal", body: "Turn 1" });

    const r1 = await summonIntoRoom(store, "quota-banquet", { runtime: "codex" });
    assert.equal(r1.sessionId, "quota-thread-1");

    store.postMessage("quota-banquet", { from: "human", intent: "question", body: "Turn 2" });
    const paused = await summonIntoRoom(store, "quota-banquet", { runtime: "codex" });
    assert.equal(paused.mode, "paused_quota");
    assert.equal(paused.preservedCursor, 2);
    assert.equal(paused.preservedSessionId, "quota-thread-1");
    assert.equal(store.loadRoom("quota-banquet").status, "paused_quota");

    const resumedState = store.resumeParticipantQuota("quota-banquet", "codex");
    assert.equal(resumedState.roomStatus, "open");

    const r3 = await summonIntoRoom(store, "quota-banquet", { runtime: "codex" });
    assert.equal(r3.mode, "delta_resumed");
    assert.equal(r3.deltaCount, 1);
  } finally {
    if (prev === undefined) delete process.env.SYMPOSION_CODEX_BIN;
    else process.env.SYMPOSION_CODEX_BIN = prev;
  }
});

test("Migration from legacy .agora is non-destructive, and Setup + Uninstall are idempotent with backups", () => {
  const legacyDir = makeTempDir("legacy-agora-");
  const newDir = makeTempDir("new-symposion-");
  const ws = makeTempDir("setup-ws-");

  // Seed legacy Agora room
  const legacyRoomDir = path.join(legacyDir, "rooms", "old-room");
  fs.mkdirSync(legacyRoomDir, { recursive: true });
  fs.writeFileSync(
    path.join(legacyRoomDir, "room.json"),
    JSON.stringify({
      schemaVersion: 2,
      id: "old-room",
      goal: "Legacy Agora room",
      mode: "debate",
      status: "open",
      workspace: ws,
      seq: 1,
      participants: {},
      pins: [],
      ledger: { objections: [], questions: [], decisions: [] },
      claims: [],
      updatedAt: new Date().toISOString(),
    })
  );
  fs.writeFileSync(
    path.join(legacyRoomDir, "transcript.jsonl"),
    JSON.stringify({ seq: 1, id: "m-0001", ts: new Date().toISOString(), from: "human", intent: "proposal", body: "Preserved history!" }) + "\n"
  );

  const store = new SymposionStore(newDir);
  const mig = store.migrateFromAgora(legacyDir);
  assert.deepEqual(mig.migrated, ["old-room"]);
  assert.ok(fs.existsSync(path.join(legacyRoomDir, "room.json")), "Original .agora must remain untouched");
  assert.ok(fs.existsSync(store.markdownFile("old-room")));
  assert.equal(store.readMessages("old-room").length, 1);

  // Setup + Uninstall idempotency on project .mcp.json
  const mcpPath = path.join(ws, ".mcp.json");
  fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { existing: { command: "echo" } } }, null, 2));
  const dry = runSetup({ binPath: BIN_PATH, baseDir: newDir, workspace: ws, client: "claude-code", apply: false, checkAuth: false });
  assert.equal(dry.actions[0].action, "would_add");

  const applied = runSetup({ binPath: BIN_PATH, baseDir: newDir, workspace: ws, client: "claude-code", apply: true, checkAuth: false });
  assert.equal(applied.actions[0].action, "added");
  assert.ok(fs.existsSync(applied.actions[0].backup));
  const afterSetup = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
  assert.ok(afterSetup.mcpServers.existing && afterSetup.mcpServers.symposion);

  const uninst = runUninstall({ workspace: ws, client: "claude-code", apply: true });
  assert.match(uninst.actions[0].action, /removed/);
  const afterUninst = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
  assert.ok(afterUninst.mcpServers.existing && !afterUninst.mcpServers.symposion);

  // TOML idempotent strip check
  const sampleToml = `model = "gpt-5"\n\n[mcp_servers.symposion]\ncommand = "node"\n\n[mcp_servers.symposion.tools.symposion_doctor]\napproval_mode = "approve"\n\n[features]\nfoo = true\n`;
  const stripped = stripMcpTomlSections(sampleToml, ["symposion"]);
  assert.ok(!stripped.includes("mcp_servers.symposion"));
  assert.match(stripped, /\[features\]/);
});
