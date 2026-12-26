// Execution time only. Client startup and generation are included. Polling,
// retry decisions, and any stricter caller-supplied cap belong to the scheduler.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { classify } from "./decision.mjs";
import { checkGuests } from "./arguments.mjs";
import { parseGuestSpec } from "./adapters/index.mjs";
import { normalizeHandle } from "./store.mjs";

const validDuration = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const newest = (a, b) => b.time - a.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Separate explicitly selected models and short ballots from open-ended work.
// Changing a participant handle alone does not change the underlying client.
function route(plan, task) {
  checkGuests([task.guest]);
  const guest = parseGuestSpec(task.guest);
  const runtime = guest.runtime.toLowerCase().replace(/^agy$/, "antigravity");
  const checks = plan.spec?.filter(c => c.by.includes(task.id)) ?? [];
  const bounded = Boolean(plan.adaptive?.votes || (checks.length && checks.every(c => c.expect?.id === task.id)));
  const key = JSON.stringify([runtime, guest.model, bounded]);
  return { key, runtime, handle: normalizeHandle(guest.handle), model: guest.model, bounded, checks };
}

function read(file, maxBytes) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("Invalid timing source.");
    const data = Buffer.alloc(stat.size);
    if (fs.readSync(fd, data, 0, stat.size) !== stat.size) throw new Error("Incomplete timing source.");
    return data.toString("utf8");
  } finally { fs.closeSync(fd); }
}

function rows(file, maxBytes) {
  const text = read(file, maxBytes);
  if (text && !text.endsWith("\n")) throw new Error("Partial timing log.");
  return text.split("\n").filter(Boolean).map(line => JSON.parse(line));
}

// A matching plan, attempt and published receipt establish a completed call,
// not the quality of its answer. Never inspect peer text, files or error prose.
function roomEvents(dir, room, keys) {
  const plan = JSON.parse(read(path.join(dir, "team.json"), 256 * 1024));
  if (plan.workspace !== room.workspace || !Array.isArray(plan.tasks) || plan.tasks.length > 32 ||
      createHash("sha256").update(JSON.stringify(plan)).digest("hex") !== room.teamHash) return [];
  const routes = new Map();
  for (const t of plan.tasks) {
    if (t.guest === "host") continue;
    const info = route(plan, t);
    if (keys.has(info.key)) routes.set(t.id, info);
  }
  if (!routes.size) return [];
  const starts = new Map(), terminal = new Map(), receipts = new Map();
  for (const a of rows(path.join(dir, "attempts.jsonl"), 128 * 1024)) {
    if (typeof a.attemptId !== "string" || !a.attemptId) continue;
    const map = a.state === "started" ? starts : terminal;
    if (map.has(a.attemptId)) return [];
    map.set(a.attemptId, a);
  }
  for (const m of rows(path.join(dir, "transcript.jsonl"), 512 * 1024)) {
    const id = m.provenance?.attemptId;
    if (!starts.has(id)) continue;
    if (receipts.has(id)) return [];
    receipts.set(id, m);
  }
  const events = [];
  for (const [id, a] of starts) {
    const r = routes.get(a.team?.id);
    const time = Date.parse(a.at);
    if (!r || a.team.planHash !== room.teamHash || a.runtime !== r.runtime || a.handle !== r.handle ||
        (a.model && a.model !== (r.model || "client default")) || !Number.isFinite(time) ||
        new Date(time).toISOString() !== a.at) continue;
    const m = receipts.get(id), end = terminal.get(id);
    if (end) {
      // A timeout is a lower bound, never a latency sample. Older generic
      // failures, quota pauses and interrupted starts provide neither.
      if (!m && end.state === "timed_out" && validDuration(a.timeoutMs))
        events.push({ id, time, key: r.key, timeout: a.timeoutMs });
    } else if (m && m.from === r.handle && m.provenance.runtime === r.runtime &&
        m.provenance.team?.planHash === room.teamHash && m.provenance.team.id === a.team.id &&
        Number.isSafeInteger(m.seq) && m.seq > 0 && m.seq <= room.seq && validDuration(m.latencyMs)) {
      events.push({ id, time, key: r.key, latency: m.latencyMs });
    }
  }
  return events;
}

function history(store, workspace, keys) {
  if (!keys.size || !store?.roomsDir) return [];
  let dirs;
  try { dirs = fs.readdirSync(store.roomsDir, { withFileTypes: true }); }
  catch { return []; }
  const candidates = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    try {
      const file = store.roomFile(d.name);
      const stat = fs.lstatSync(file);
      if (stat.isFile()) candidates.push({ id: d.name, time: stat.mtimeMs, file });
    } catch { /* Ignore incomplete or non-room directories. */ }
  }
  const events = [];
  let inspected = 0;
  for (const { id, file } of candidates.sort(newest).slice(0, 192)) {
    try {
      const room = JSON.parse(read(file, 128 * 1024));
      if (room.id !== id || !room.teamHash || room.mode !== "handoff" || room.workspace !== workspace ||
          fs.existsSync(store.journalFile(id))) continue;
      if (++inspected > 48) break;
      events.push(...roomEvents(store.roomDir(id), room, keys));
    } catch { /* Missing, oversized or corrupt evidence cannot set a deadline. */ }
  }
  return events.sort(newest);
}

function estimate(plan, task, route, recent) {
  const { runtime, checks, bounded } = route;
  const check = checks.map(c => c.check).join(" ");
  const text = [plan.goal, task.task, check].join(" ");
  const votes = plan.adaptive?.votes ?? 0;
  const { kind, risk, complex } = classify(plan.goal, task.task, check, Buffer.byteLength(text), votes);
  const fileCount = task.files?.length ?? Object.keys(plan.sources ?? {}).length;
  const hard = complex || risk || task.needs?.length > 1 || fileCount > 1 ||
    checks.length > 3 || ["complex", "high-risk"].includes(plan.adaptive?.reason);
  const deep = /推理|推导|论证|证明|架构|权衡|根因|深度|研究|多步|proof|reasoning|architecture|trade.?off|root cause|in.depth|research|multi.step/iu.test(text);
  const gemini = runtime === "antigravity" || runtime === "gemini";
  const base = bounded ? (gemini ? 180 : 90) : (gemini ? 600 : 210);
  const seconds = base + (kind === "code" || kind === "data" ? 30 : 0)
    + ((hard ? 1 : 0) + (deep ? 1 : 0)) * (gemini ? 180 : 120);
  const latency = recent.map(e => e.latency).filter(Boolean).sort((a, b) => a - b);
  const samples = latency.length;
  const p90 = latency[Math.ceil(samples * 0.9) - 1] ?? 0;
  const timeout = Math.max(0, ...recent.map(e => e.timeout ?? 0));
  // Only shorten a prior after four completions, at most 20%. Reserve startup
  // margin and round up to 15 s. Explicit timeouts never count as completions.
  const prior = seconds * 1000 * (samples >= 4 && !timeout ? 0.8 : 1);
  const target = Math.max(prior, 2 * p90 + 30000, 1.5 * timeout + 30000);
  const ms = Math.max(90000, Math.min(1200000, Math.ceil(target / 15000) * 15000));
  const reason = [bounded ? "bounded" : "open", kind, gemini && "Gemini", hard && "complex",
    deep && "reasoning", p90 && "p90 " + p90 + "ms", timeout && "timeout " + timeout + "ms"].filter(Boolean).join(", ");
  return { ms, reason, samples };
}

export function deadlinesFor(store, plan) {
  const clients = plan.tasks.filter(t => t.guest !== "host").map(task => [task, route(plan, task)]);
  const events = history(store, plan.workspace, new Set(clients.map(([, r]) => r.key)));
  return Object.fromEntries(clients.map(([task, r]) =>
    [task.id, estimate(plan, task, r, events.filter(e => e.key === r.key).slice(0, 16))]));
}
