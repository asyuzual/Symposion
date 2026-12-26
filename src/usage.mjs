// Route is a local observation, never an assertion about the account or bill.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { normalizeHandle } from "./store.mjs";

import { getAdapter, listAdapters } from "./adapters/registry.mjs";

const providers = new Map(listAdapters().map(a => [a.id, a.provider]));
export function routeFor(room, { runtime, handle, model, viaConversationService, pureSubscription = true,
  protocolVersion, allowClaudeViaGoogle = false, allowG1Credits = false, allowClaudeWeb = false, noResume, blindRound, access = "read" }) {
  const adapter = getAdapter(runtime);
  const rt = adapter.id;
  if (adapter.wireVersion && (protocolVersion !== adapter.wireVersion || model))
    throw new Error(rt + ": use a v1 team spec with this fixed peer. Do not set a model.");
  if (access !== "read" && !(access === "edit" && adapter.edit))
    throw new Error(rt + ": unsupported access");
  if (adapter.vendor === "deepseek" && model)
    throw new Error("DSH uses the model configured in its headless profile. Omit the model ID.");
  if (rt === "claude" && allowClaudeWeb === true && access !== "read")
    throw new Error("Claude web research requires read access.");
  if (viaConversationService && (rt !== "antigravity" || blindRound))
    throw new Error("ConversationService requires a non-blind Antigravity turn.");
  const id = normalizeHandle(handle || rt);
  const prev = room.participants[id];
  if (prev?.nativeSessionId && prev.runtime !== rt) {
    throw new Error("@" + id + " has a " + prev.runtime + " session. Use a separate handle for " + rt + ".");
  }
  if (viaConversationService && (pureSubscription || allowG1Credits === true)) {
    throw new Error("ConversationService cannot enforce the CLI credit setting. Use agy -p or join manually.");
  }
  const resume = adapter.resume && !blindRound && !noResume && !viaConversationService && !!prev?.nativeSessionId;
  const remembered = resume ? (prev.delivery?.model || prev.model) : null;
  const viaGoogle = rt === "antigravity" && [id, model, remembered].some(x => /claude|anthropic|sonnet|opus|haiku/i.test(x || ""));
  if (viaGoogle && allowClaudeViaGoogle !== true) {
    throw new Error("Claude via Antigravity uses Google quota. Choose --runtime claude with a separate handle, use Claude Desktop MCP, or explicitly pass --allow-claude-via-google.");
  }
  return { runtime: rt, provider: providers.get(rt), handle: id, resume,
    ...(adapter.auth ? { auth: adapter.auth } : {}),
    model: model || remembered || "client default", viaGoogle,
    googleCreditGuard: rt === "antigravity" && !viaConversationService ? `useG1Credits=${allowG1Credits === true} requested` : "not applicable",
    claudeWebAccess: rt === "claude" ? (allowClaudeWeb === true ? "WebSearch/WebFetch requested" : "not requested") : "not applicable",
    stripKeys: adapter.kind === "community" || pureSubscription };
}

// Regular turns can share a room, but only one can drive each native session.
// Blind intake and edits hold the room's turn lease exclusively until completion.
// This is separate from the short store lock, so manual posts and reads still work.
// A worker holds an exclusive lease until every branch has published or
// stopped. Probe it without blocking, trusting PID files or creating state.
export function turnBusy(store, roomId) {
  const file = path.join(store.roomDir(roomId), ".turns.sqlite");
  if (!fs.existsSync(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("SELECT count(*) FROM sqlite_schema;");
    return false;
  } catch (error) {
    if (/locked|busy/i.test(error.message)) return true;
    throw error;
  } finally { db.close(); }
}

export async function withTurnLease(store, roomId, handle, task) {
  const leases = [];
  function acquire(file, shared = false) {
    const db = new DatabaseSync(path.join(store.roomDir(roomId), file));
    leases.push(db);
    try {
      db.exec(shared ? "BEGIN; SELECT count(*) FROM sqlite_schema;" : "BEGIN EXCLUSIVE;");
    } catch (e) {
      if (!/locked|busy/i.test(e.message)) throw e;
      throw new Error(leases.length === 1 ? "A conflicting turn is in progress in this room."
        : "@" + handle + " already has a turn in progress.");
    }
  }
  try {
    acquire(".turns.sqlite", Boolean(handle));
    if (handle) acquire(".turn-" + normalizeHandle(handle) + ".sqlite");
    return await task();
  } finally {
    for (const db of leases.reverse()) db.close();
  }
}

const fileFor = (store, id) => path.join(store.roomDir(id), "attempts.jsonl");
export function trackAttempt(store, id, plan) {
  const attemptId = randomUUID();
  const write = (event) => store.withRoomLock(id, () => {
    const row = { attemptId, at: new Date().toISOString(), ...event };
    fs.appendFileSync(fileFor(store, id), JSON.stringify(row) + "\n", { mode: 0o600 });
  });
  write({ state: "started", ...plan });
  return { attemptId, finish: state => write({ state }) };
}

export function roomUsage(store, id, messages = store.readMessages(id, { limit: 0 })) {
  store.loadRoom(id);
  const routes = new Map();
  const attempts = new Map();
  let unreadableRows = 0;
  const file = fileFor(store, id);
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const a = JSON.parse(line);
        attempts.set(a.attemptId, { ...attempts.get(a.attemptId), ...a });
      } catch { unreadableRows++; }
    }
  }
  const receipts = [];
  let unmetered = 0;
  let savedBytes = 0;
  for (const msg of messages) {
    const p = msg.provenance ?? {};
    if (p.attemptId) attempts.delete(p.attemptId);
    if (!msg.usage && !p.attemptId && p.promptBytes == null) {
      if (msg.from !== "human") unmetered++;
      continue;
    }
    const provider = p.provider || providers.get(p.runtime) || p.vendor || "unknown";
    const model = p.model || "unknown";
    const key = JSON.stringify([provider, model, msg.from]);
    const row = routes.get(key) || { provider, model, handle: msg.from, turns: 0, metered: 0,
      fresh: 0, cached: 0, output: 0, promptBytes: 0, savedBytes: 0 };
    row.turns++;
    row.promptBytes += p.promptBytes ?? 0;
    row.savedBytes += p.savedBytes ?? 0;
    savedBytes += p.savedBytes ?? 0;
    if (msg.usage) {
      row.metered++;
      row.fresh += msg.usage.uncachedInputTokens ?? 0;
      row.cached += msg.usage.cachedInputTokens ?? 0;
      row.output += msg.usage.outputTokens ?? 0;
    }
    receipts.push({ seq: msg.seq, at: msg.ts, provider, model, handle: msg.from,
      resumed: p.resumed ?? null, promptBytes: p.promptBytes ?? null,
      savedBytes: p.savedBytes ?? null, guard: p.googleCreditGuard ?? null, claudeWebAccess: p.claudeWebAccess ?? null,
      fresh: msg.usage?.uncachedInputTokens ?? null, cached: msg.usage?.cachedInputTokens ?? null,
      output: msg.usage?.outputTokens ?? null });
    routes.set(key, row);
  }
  return { roomId: id, receipts, routes: [...routes.values()], unmeteredPeerPosts: unmetered, savedBytes,
    unpublished: [...attempts.values()], unreadableRows, credits: null,
    note: "Published CLI turns only. External sessions, failed attempts and actual credit debits are not measured." };
}

// Keep long per-turn histories out of model and browser payloads.
export function usageSummary(store, id, messages) {
  const {receipts, unpublished, ...summary} = roomUsage(store, id, messages);
  return { ...summary, unpublishedCount: unpublished.length };
}
