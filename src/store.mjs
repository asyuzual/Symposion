import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROOM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const INTENTS = new Set([
  "proposal",
  "critique",
  "question",
  "answer",
  "decision",
  "handoff",
  "fyi",
]);

export const OBJECTION_STATUSES = new Set([
  "open",
  "agreed",
  "probed",
  "verified",
  "accepted_risk",
  "rejected",
]);

const SECRET_PATTERNS = [
  { name: "openai_key", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{30,45}\b/g },
  { name: "github_token", re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { name: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "bearer_jwt", re: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  {
    name: "private_key",
    re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
];

const ACTIVE_IN_PROCESS_LOCKS = new Set();

export function scrubSecrets(text) {
  if (typeof text !== "string" || !text) {
    return { text: text ?? "", hits: [] };
  }
  let clean = text;
  const hits = [];
  for (const { name, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    let count = 0;
    clean = clean.replace(re, () => {
      count += 1;
      return `[REDACTED:${name}]`;
    });
    if (count > 0) hits.push({ pattern: name, count });
  }
  return { text: clean, hits };
}

export function defaultBaseDir(cwd = process.cwd()) {
  if (process.env.SYMPOSION_HOME) return path.resolve(process.env.SYMPOSION_HOME);
  if (process.env.AGORA_HOME) return path.resolve(process.env.AGORA_HOME);
  const localSymp = path.join(path.resolve(cwd), ".symposion");
  if (fs.existsSync(localSymp)) return localSymp;
  return path.join(os.homedir(), ".symposion");
}

export function validateRoomId(roomId) {
  if (!roomId || !ROOM_ID_RE.test(roomId)) {
    throw new Error(
      `Invalid banquet id "${roomId}". Use lowercase letters, digits, '-' or '_' (max 64 chars).`
    );
  }
  return roomId;
}

export function slugifyGoal(goal) {
  const base = String(goal || "banquet")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  const suffix = crypto.randomBytes(2).toString("hex");
  return `${base || "banquet"}-${suffix}`;
}

export function normalizeHandle(handle) {
  if (!handle || typeof handle !== "string") {
    throw new Error("Participant handle is required.");
  }
  const clean = handle.trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,47}$/.test(clean)) {
    throw new Error(
      `Invalid handle "${handle}". Use lowercase letters, digits, '.', '-', '_' (max 48 chars).`
    );
  }
  return clean;
}

export function normalizeObjectionStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  // Backward-compatible mapping: conversational "resolved" maps to honest "agreed" (O2)
  if (s === "resolved") return "agreed";
  if (OBJECTION_STATUSES.has(s)) return s;
  return "agreed";
}

export function extractMentions(text) {
  if (typeof text !== "string") return [];
  const matches = new Set();
  const re = /(?:^|[\s(])@([a-z0-9][a-z0-9._-]{0,47})\b/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    matches.add(m[1].toLowerCase());
  }
  return [...matches];
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function atomicWriteText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, filePath);
}

function nextLedgerNumber(items, prefix) {
  let max = 0;
  for (const item of items ?? []) {
    const m = String(item?.id || "").match(new RegExp(`^${prefix}(\\d+)$`));
    if (m) max = Math.max(max, Number.parseInt(m[1], 10));
  }
  return max + 1;
}

function pinDigest(content) {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 12);
}

function nextPinId(room, prefix) {
  const number = nextLedgerNumber(room.pins, "(?:pin|art)-");
  return `${prefix}-${String(number).padStart(2, "0")}`;
}

function addPin(room, pin) {
  // Explicitly pinning a new version retires stale references to this path.
  // Multiple line ranges on the current version can still coexist.
  if (pin.absPath) {
    room.pins = room.pins.filter((p) => p.kind === "note" || p.sha256 === pin.sha256 ||
      path.resolve(room.workspace, p.absPath || p.relPath || "") !== pin.absPath);
  }
  room.pins.push(pin);
}

const words = new Intl.Segmenter("zh", { granularity: "word" });

// Match whole tags, including Chinese phrases and hyphenated filenames.
function topic(text) {
  const tokens = [];
  for (const word of words.segment(text.toLowerCase().replace(/[._-]+/g, " "))) {
    if (word.isWordLike) tokens.push(word.segment);
  }
  return tokens.join(" ");
}

function upgradeRoomShape(room) {
  if (!room.ledger) room.ledger = { objections: [], questions: [], decisions: [], cruxes: [] };
  if (!Array.isArray(room.ledger.objections)) room.ledger.objections = [];
  for (const o of room.ledger.objections) {
    if (o && o.status === "resolved") o.status = "agreed";
  }
  if (!Array.isArray(room.ledger.questions)) room.ledger.questions = [];
  if (!Array.isArray(room.ledger.decisions)) room.ledger.decisions = [];
  if (!Array.isArray(room.ledger.cruxes)) room.ledger.cruxes = [];
  if (!Array.isArray(room.pins)) room.pins = [];
  if (!Array.isArray(room.claims)) room.claims = [];
  if (!room.participants) room.participants = {};
  if (!room.recalledPrecedents) room.recalledPrecedents = [];
  if (!room.conclusion) room.conclusion = null;
  if (!room.phase) room.phase = room.seq === 0 ? "blind_intake" : "deliberation";
  return room;
}

export class SymposionStore {
  constructor(baseDir = defaultBaseDir()) {
    this.baseDir = path.resolve(baseDir);
    this.roomsDir = path.join(this.baseDir, "rooms");
  }

  roomDir(roomId) {
    validateRoomId(roomId);
    return path.join(this.roomsDir, roomId);
  }

  roomFile(roomId) {
    return path.join(this.roomDir(roomId), "room.json");
  }

  lockFile(roomId) {
    return path.join(this.roomDir(roomId), ".room.lock.sqlite");
  }

  storeLockFile() {
    return path.join(this.baseDir, ".store.lock.sqlite");
  }

  precedentsFile() {
    return path.join(this.baseDir, "precedents.jsonl");
  }

  precedentsMarkdownFile() {
    return path.join(this.baseDir, "PRECEDENTS.md");
  }

  journalFile(roomId) {
    return path.join(this.roomDir(roomId), ".pending-tx.json");
  }

  transcriptFile(roomId) {
    return path.join(this.roomDir(roomId), "transcript.jsonl");
  }

  markdownFile(roomId) {
    return path.join(this.roomDir(roomId), "BANQUET.md");
  }

  artifactsDir(roomId) {
    return path.join(this.roomDir(roomId), "artifacts");
  }

  roomExists(roomId) {
    return fs.existsSync(this.roomFile(roomId));
  }

  _withKernelLock(lockPath, fn, { timeoutMs = 15_000, onAcquired = null } = {}) {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    if (ACTIVE_IN_PROCESS_LOCKS.has(lockPath)) {
      return fn();
    }

    const timeout = Math.max(0, Math.floor(Number(timeoutMs) || 0));
    const db = new DatabaseSync(lockPath, { timeout });
    let inTx = false;
    try {
      db.exec(`PRAGMA busy_timeout = ${timeout};`);
      db.exec("BEGIN EXCLUSIVE;");
      inTx = true;
      ACTIVE_IN_PROCESS_LOCKS.add(lockPath);
      if (onAcquired) onAcquired();
      const result = fn();
      db.exec("COMMIT;");
      inTx = false;
      return result;
    } catch (err) {
      if (inTx) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // ignore
        }
      }
      if (/database is locked|SQLITE_BUSY/i.test(String(err?.message || err))) {
        throw new Error(`Timed out acquiring lock (${path.basename(lockPath)}) after ${timeout}ms.`);
      }
      throw err;
    } finally {
      ACTIVE_IN_PROCESS_LOCKS.delete(lockPath);
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Cross-process OS kernel-enforced exclusive lock using Node 22's built-in
   * `node:sqlite` (`BEGIN EXCLUSIVE` + `busy_timeout`), acquiring a real POSIX
   * `fcntl(F_SETLK)` exclusive lock in the OS kernel (auto-released on SIGKILL).
   */
  withRoomLock(roomId, fn, { timeoutMs = 15_000 } = {}) {
    const dir = this.roomDir(roomId);
    fs.mkdirSync(dir, { recursive: true });
    return this._withKernelLock(this.lockFile(roomId), fn, {
      timeoutMs,
      onAcquired: () => this._recoverPendingTx(roomId),
    });
  }

  withStoreLock(fn, { timeoutMs = 15_000 } = {}) {
    fs.mkdirSync(this.baseDir, { recursive: true });
    return this._withKernelLock(this.storeLockFile(), fn, { timeoutMs });
  }

  _repairTranscriptTail(roomId) {
    const file = this.transcriptFile(roomId);
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, "utf8");
    if (!raw) return [];

    const lines = raw.split("\n");
    const validMsgs = [];
    const validLines = [];
    let needsRewrite = !raw.endsWith("\n");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) {
        if (i < lines.length - 1) needsRewrite = true;
        continue;
      }
      try {
        const parsed = JSON.parse(line);
        validMsgs.push(parsed);
        validLines.push(JSON.stringify(parsed));
      } catch {
        needsRewrite = true;
      }
    }

    if (needsRewrite) {
      atomicWriteText(file, validLines.length ? validLines.join("\n") + "\n" : "");
    }
    return validMsgs;
  }

  _recoverPendingTx(roomId) {
    const jPath = this.journalFile(roomId);
    if (fs.existsSync(jPath)) {
      const tx = JSON.parse(fs.readFileSync(jPath, "utf8"));
      let existing = this._repairTranscriptTail(roomId);

      if (tx.message && !existing.some((m) => m.seq === tx.message.seq)) {
        fs.appendFileSync(this.transcriptFile(roomId), JSON.stringify(tx.message) + "\n", { mode: 0o600 });
        existing = this._readAllMessagesRaw(roomId);
        if (!existing.some((m) => m.seq === tx.message.seq)) {
          throw new Error(`Journal recovery verification failed: seq ${tx.message.seq} missing after replay.`);
        }
      }

      if (tx.nextRoom) {
        const upgraded = upgradeRoomShape(tx.nextRoom);
        atomicWriteJson(this.roomFile(roomId), upgraded);
        this.renderMarkdown(roomId, upgraded, existing);
      }

      fs.unlinkSync(jPath);
    }

    if (fs.existsSync(this.roomFile(roomId))) {
      const room = upgradeRoomShape(JSON.parse(fs.readFileSync(this.roomFile(roomId), "utf8")));
      const msgs = this._readAllMessagesRaw(roomId);
      const maxTranscriptSeq = msgs.reduce((acc, m) => Math.max(acc, Number(m.seq) || 0), 0);
      if (maxTranscriptSeq > (room.seq ?? 0)) {
        room.seq = maxTranscriptSeq;
        atomicWriteJson(this.roomFile(roomId), room);
        this.renderMarkdown(roomId, room, msgs);
      }
    }
  }

  _readAllMessagesRaw(roomId) {
    const file = this.transcriptFile(roomId);
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, "utf8").trim();
    if (!raw) return [];
    const out = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // ignore malformed trailing line
      }
    }
    return out;
  }

  draftRoom({
    id,
    goal,
    mode = "debate",
    workspace = process.cwd(),
    maxAutoTurns = 8,
    createdBy = "human",
  }) {
    if (!goal || !String(goal).trim()) {
      throw new Error("A question or goal is required to host a banquet.");
    }
    if (!["freeform", "debate", "review", "handoff"].includes(mode)) {
      throw new Error(`Unsupported mode "${mode}". Use debate, review, handoff, or freeform.`);
    }

    const now = new Date().toISOString();
    const { text: cleanGoal } = scrubSecrets(String(goal).trim());
    const cleanId = id ? validateRoomId(id) : slugifyGoal(cleanGoal);
    return upgradeRoomShape({
      schemaVersion: 3,
      id: cleanId,
      goal: cleanGoal,
      mode,
      status: "open",
      phase: "blind_intake",
      workspace: path.resolve(workspace),
      maxAutoTurns,
      createdAt: now,
      updatedAt: now,
      createdBy: normalizeHandle(createdBy),
      seq: 0,
      floor: null,
      participants: {},
      pins: [],
      ledger: {
        objections: [],
        questions: [],
        decisions: [],
        cruxes: [],
      },
      claims: [],
      recalledPrecedents: [],
      conclusion: null,
    });
  }

  createRoom(options, { teamPlan = null } = {}) {
    const room = this.draftRoom(options);
    const cleanId = room.id;
    return this.withRoomLock(cleanId, () => {
      if (this.roomExists(cleanId)) {
        throw new Error(`Banquet "${cleanId}" already exists at ${this.roomDir(cleanId)}.`);
      }

      fs.mkdirSync(this.artifactsDir(cleanId), { recursive: true });
      if (teamPlan) {
        // Publish the immutable plan before the room becomes visible.
        room.teamHash = crypto.createHash("sha256").update(JSON.stringify(teamPlan)).digest("hex");
        atomicWriteJson(path.join(this.roomDir(cleanId), "team.json"), teamPlan);
      }
      atomicWriteJson(this.roomFile(cleanId), room);
      fs.writeFileSync(this.transcriptFile(cleanId), "", { mode: 0o600 });
      this.renderMarkdown(cleanId, room, []);
      return room;
    });
  }

  loadRoom(roomId) {
    validateRoomId(roomId);
    const file = this.roomFile(roomId);
    if (!fs.existsSync(file)) {
      throw new Error(`Banquet "${roomId}" does not exist in ${this.roomsDir}.`);
    }
    return upgradeRoomShape(JSON.parse(fs.readFileSync(file, "utf8")));
  }

  listRooms() {
    if (!fs.existsSync(this.roomsDir)) return [];
    const entries = fs.readdirSync(this.roomsDir, { withFileTypes: true });
    const rooms = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const rf = path.join(this.roomsDir, ent.name, "room.json");
      if (!fs.existsSync(rf)) continue;
      try {
        const r = upgradeRoomShape(JSON.parse(fs.readFileSync(rf, "utf8")));
        const objs = r.ledger?.objections ?? [];
        const qs = r.ledger?.questions ?? [];
        const cruxes = r.ledger?.cruxes ?? [];
        rooms.push({
          id: r.id,
          goal: r.goal,
          mode: r.mode,
          status: r.status,
          phase: r.phase,
          workspace: r.workspace,
          seq: r.seq,
          floor: r.floor,
          participants: Object.keys(r.participants ?? {}),
          openObjections: objs.filter((o) => o.status === "open").length,
          openQuestions: qs.filter((q) => q.status === "open").length,
          openCruxes: cruxes.filter((c) => c.status === "open").length,
          decisions: (r.ledger?.decisions ?? []).length,
          updatedAt: r.updatedAt,
          markdownPath: this.markdownFile(r.id),
        });
      } catch {
        // skip corrupted directory
      }
    }
    return rooms.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  }

  joinParticipant(
    roomId,
    {
      handle,
      vendor = "other",
      runtime = "peer",
      model = "unknown",
      surface = "cli",
      role = "participant",
      subscriptionMode = "native-peer",
      nativeSessionId = null,
    }
  ) {
    const id = normalizeHandle(handle);
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const now = new Date().toISOString();
      const existing = room.participants[id];
      if (existing?.nativeSessionId && runtime !== existing.runtime) {
        throw new Error("This handle already has a native thread. Choose another handle.");
      }
      room.participants[id] = {
        handle: id,
        vendor,
        runtime,
        model: existing?.nativeSessionId ? existing.model : model || existing?.model || "unknown",
        surface,
        role: role || existing?.role || "participant",
        subscriptionMode,
        nativeSessionId: nativeSessionId ?? existing?.nativeSessionId ?? null,
        lastSeenSeq: existing?.lastSeenSeq ?? 0,
        ownSeqs: Array.isArray(existing?.ownSeqs) ? existing.ownSeqs : [],
        turns: existing?.turns ?? 0,
        quotaState: existing?.quotaState ?? { status: "ok", pausedAt: null, resetAt: null, reason: null },
        threadCumulativeUsage: existing?.threadCumulativeUsage ?? null,
        delivery: existing?.delivery ?? null,
        usage: existing?.usage ?? { inputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0, outputTokens: 0 },
        joinedAt: existing?.joinedAt ?? now,
        lastActiveAt: now,
      };
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return room.participants[id];
    });
  }

  updateParticipantSession(roomId, handle, { nativeSessionId, model, surface, subscriptionMode }) {
    const id = normalizeHandle(handle);
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const p = room.participants[id];
      if (!p) throw new Error(`Participant "@${id}" is not in banquet "${roomId}".`);
      if (nativeSessionId) p.nativeSessionId = nativeSessionId;
      if (model) p.model = model;
      if (surface) p.surface = surface;
      if (subscriptionMode) p.subscriptionMode = subscriptionMode;
      p.lastActiveAt = new Date().toISOString();
      room.updatedAt = p.lastActiveAt;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return p;
    });
  }

  readMessages(roomId, { since = 0, limit = 200, fromOldest = true } = {}) {
    validateRoomId(roomId);
    const msgs = this._readAllMessagesRaw(roomId).filter((m) => m.seq > since);
    if (limit && msgs.length > limit) {
      return fromOldest ? msgs.slice(0, limit) : msgs.slice(-limit);
    }
    return msgs;
  }

  readDeltaForParticipant(roomId, handle, { advanceCursor = true, limit = 200 } = {}) {
    const id = normalizeHandle(handle);

    const execute = () => {
      const room = this.loadRoom(roomId);
      const p = room.participants[id];
      const prevCursor = p?.lastSeenSeq ?? 0;
      const ownSet = new Set(Array.isArray(p?.ownSeqs) ? p.ownSeqs : []);

      const allAfter = this._readAllMessagesRaw(roomId).filter((m) => m.seq > prevCursor);
      const unreadPeerMessages = [];
      let contiguousCursor = prevCursor;
      let hasMore = false;

      for (const m of allAfter) {
        if (m.from === id || ownSet.has(m.seq)) {
          if (!hasMore) contiguousCursor = m.seq;
          continue;
        }
        if (limit && unreadPeerMessages.length >= limit) {
          hasMore = true;
          break;
        }
        unreadPeerMessages.push(m);
        contiguousCursor = m.seq;
      }

      if (advanceCursor && p && contiguousCursor > prevCursor) {
        p.lastSeenSeq = contiguousCursor;
        p.ownSeqs = (p.ownSeqs ?? []).filter((s) => s > contiguousCursor);
        p.lastActiveAt = new Date().toISOString();
        atomicWriteJson(this.roomFile(roomId), room);
      }

      return {
        room: this.roomSummary(room),
        handle: id,
        previousCursor: prevCursor,
        newCursor: contiguousCursor,
        hasMore,
        messages: unreadPeerMessages,
      };
    };

    return advanceCursor ? this.withRoomLock(roomId, execute) : execute();
  }

  pinContext(roomId, { kind = "file", target, label, lines = null, note = null, pinnedBy = "human" }) {
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const now = new Date().toISOString();
      const id = nextPinId(room, "pin");

      let pin;
      if (kind === "file") {
        const resolved = path.resolve(room.workspace, target);
        const relPath = path.relative(room.workspace, resolved) || path.basename(resolved);
        const content = this._readPinSource(room, { id, absPath: resolved, relPath });
        const sha256 = pinDigest(content);
        const totalLines = content.toString("utf8").split("\n").length;
        pin = {
          id,
          kind: "file",
          label: label || relPath,
          relPath,
          absPath: resolved,
          lines: lines || `1-${totalLines}`,
          bytes: content.length,
          totalLines,
          sha256,
          pinnedBy: normalizeHandle(pinnedBy),
          pinnedAt: now,
        };
      } else {
        const { text: cleanNote } = scrubSecrets(note ?? target ?? "");
        const sha256 = pinDigest(cleanNote);
        pin = {
          id,
          kind: "note",
          label: label || `Note ${id}`,
          content: cleanNote,
          bytes: Buffer.byteLength(cleanNote, "utf8"),
          sha256,
          pinnedBy: normalizeHandle(pinnedBy),
          pinnedAt: now,
        };
      }

      addPin(room, pin);
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return pin;
    });
  }

  _readPinSource(room, pin) {
    const targetPath = pin.absPath || path.resolve(room.workspace, pin.relPath || "");
    if (!fs.existsSync(targetPath)) {
      throw new Error(`Pinned file not found: ${pin.relPath || pin.id}`);
    }
    const realTarget = fs.realpathSync(targetPath);
    const allowedRoots = [room.workspace, this.artifactsDir(room.id)]
      .filter((r) => r && fs.existsSync(r))
      .map((r) => fs.realpathSync(r));
    const insideAllowed = allowedRoots.some(
      (root) => realTarget === root || realTarget.startsWith(root + path.sep)
    );
    if (!insideAllowed) {
      throw new Error(`Refused to read pinned file outside banquet workspace: ${pin.id}`);
    }
    if (!fs.statSync(realTarget).isFile()) throw new Error(`Pinned target is not a regular file: ${pin.id}`);
    return fs.readFileSync(realTarget);
  }

  _readPinnedFile(room, pin) {
    const content = this._readPinSource(room, pin);
    if (pinDigest(content) !== pin.sha256) {
      throw new Error(`Pinned file changed (${pin.id}): ${pin.relPath}. Review and re-pin the file before continuing.`);
    }
    return content;
  }

  assertPinsUnchanged(room) {
    for (const pin of room.pins) {
      if (pin.kind !== "note") this._readPinnedFile(room, pin);
    }
  }

  readPin(roomId, pinId, { startLine = null, endLine = null, maxBytes = 65536 } = {}) {
    const room = this.loadRoom(roomId);
    const pin = (room.pins || []).find((p) => p.id === pinId);
    if (!pin) {
      throw new Error(`Pin "${pinId}" not found in banquet "${roomId}".`);
    }
    if (pin.kind === "note") {
      return {
        pin: { id: pin.id, kind: pin.kind, label: pin.label, bytes: pin.bytes, sha256: pin.sha256 },
        truncated: false,
        content: pin.content || "",
      };
    }
    const allLines = this._readPinnedFile(room, pin).toString("utf8").split("\n");
    const totalLines = allLines.length;
    const s = Math.max(1, Number.isFinite(Number(startLine)) && Number(startLine) > 0 ? Number(startLine) : 1);
    const e = Math.min(
      totalLines,
      Number.isFinite(Number(endLine)) && Number(endLine) >= s ? Number(endLine) : totalLines
    );
    let sliced = allLines.slice(s - 1, e).join("\n");
    let truncated = false;
    if (Buffer.byteLength(sliced, "utf8") > maxBytes) {
      sliced = Buffer.from(sliced, "utf8").subarray(0, maxBytes).toString("utf8");
      truncated = true;
    }
    const { text: clean } = scrubSecrets(sliced);
    return {
      pin: {
        id: pin.id,
        kind: pin.kind,
        label: pin.label,
        relPath: pin.relPath,
        lines: pin.lines,
        bytes: pin.bytes,
        sha256: pin.sha256,
      },
      startLine: s,
      endLine: e,
      totalLines,
      truncated,
      content: clean,
    };
  }

  saveArtifact(roomId, { name, content, createdBy = "human", description = "" }) {
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const safeName = name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const dest = path.join(this.artifactsDir(roomId), safeName);
      const { text: cleanContent, hits } = scrubSecrets(content);
      atomicWriteText(dest, cleanContent);
      const sha256 = pinDigest(cleanContent);
      const artifact = {
        id: nextPinId(room, "art"),
        kind: "artifact",
        label: description || safeName,
        relPath: path.join("artifacts", safeName),
        absPath: dest,
        bytes: Buffer.byteLength(cleanContent, "utf8"),
        sha256,
        secretRedactions: hits,
        pinnedBy: normalizeHandle(createdBy),
        pinnedAt: new Date().toISOString(),
      };
      addPin(room, artifact);
      room.updatedAt = artifact.pinnedAt;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return artifact;
    });
  }

  claimPath(roomId, { handle, pattern, note = "", release = false }) {
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const id = normalizeHandle(handle);
      const now = new Date().toISOString();
      if (release) {
        room.claims = room.claims.filter((c) => !(c.handle === id && c.pattern === pattern));
      } else {
        const conflict = room.claims.find((c) => c.pattern === pattern && c.handle !== id);
        if (conflict) {
          throw new Error(
            `Path "${pattern}" is already claimed by @${conflict.handle} (since ${conflict.claimedAt}).`
          );
        }
        room.claims = room.claims.filter((c) => !(c.handle === id && c.pattern === pattern));
        room.claims.push({ handle: id, pattern, note, claimedAt: now });
      }
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return room.claims;
    });
  }

  /**
   * Update an objection's epistemic lifecycle state (open -> agreed -> probed -> verified).
   */
  updateObjectionState(roomId, objectionId, { status, note = "", by = "human" }) {
    const targetId = String(objectionId || "").trim().toUpperCase();
    const normStatus = normalizeObjectionStatus(status);
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const obj = room.ledger.objections.find((o) => o.id === targetId);
      if (!obj) throw new Error(`Objection "${targetId}" not found in banquet "${roomId}".`);
      const now = new Date().toISOString();
      obj.status = normStatus;
      obj.resolution = {
        by: normalizeHandle(by),
        seq: room.seq,
        note: scrubSecrets(String(note || normStatus)).text,
        at: now,
      };
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return obj;
    });
  }

  /**
   * Record or resolve a typed Crux: `value_fork` (human taste/priority choice)
   * or `empirical_probe` (concrete command/query/test that collapses disagreement).
   */
  recordCrux(
    roomId,
    {
      kind = "value_fork",
      title,
      detail = "",
      probe = null,
      owner = "human",
      options = [],
      raisedBy = "human",
    }
  ) {
    if (!["value_fork", "empirical_probe"].includes(kind)) {
      throw new Error(`Invalid crux kind "${kind}". Use "value_fork" or "empirical_probe".`);
    }
    if (!title || !String(title).trim()) {
      throw new Error("Crux title is required.");
    }
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const now = new Date().toISOString();
      const id = `X${nextLedgerNumber(room.ledger.cruxes, "X")}`;
      const crux = {
        id,
        kind,
        title: scrubSecrets(String(title).trim()).text,
        detail: scrubSecrets(String(detail || "").trim()).text,
        probe: probe ? scrubSecrets(String(probe).trim()).text : null,
        owner: owner ? normalizeHandle(owner) : "human",
        options: Array.isArray(options) ? options.map((o) => scrubSecrets(String(o)).text) : [],
        status: "open",
        resolution: null,
        raisedBy: normalizeHandle(raisedBy),
        seq: room.seq,
        createdAt: now,
      };
      room.ledger.cruxes.push(crux);
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return crux;
    });
  }

  resolveCrux(roomId, cruxId, { status = null, resolution, by = "human" }) {
    const targetId = String(cruxId || "").trim().toUpperCase();
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const crux = room.ledger.cruxes.find((c) => c.id === targetId);
      if (!crux) throw new Error(`Crux "${targetId}" not found in banquet "${roomId}".`);
      const now = new Date().toISOString();
      const nextStatus = status || (crux.kind === "empirical_probe" ? "probed" : "decided");
      crux.status = nextStatus;
      crux.resolution = {
        by: normalizeHandle(by),
        note: scrubSecrets(String(resolution || nextStatus)).text,
        at: now,
      };
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return crux;
    });
  }

  pauseParticipantQuota(roomId, handle, { reason, resetAt = null, runtime = null, vendor = null, community = false } = {}) {
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const id = normalizeHandle(handle);
      const now = new Date().toISOString();
      if (!room.participants[id]) {
        room.participants[id] = {
          handle: id,
          vendor: vendor || "other",
          runtime: runtime || "peer",
          model: "unknown",
          surface: community ? "community-cli" : "official-cli",
          role: "participant",
          subscriptionMode: community ? "community (billing unverified)" : "official-subscription",
          nativeSessionId: null,
          lastSeenSeq: 0,
          ownSeqs: [],
          turns: 0,
          quotaState: { status: "ok", pausedAt: null, resetAt: null, reason: null },
          threadCumulativeUsage: null,
          usage: { inputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0, outputTokens: 0 },
          joinedAt: now,
          lastActiveAt: now,
        };
      }
      const p = room.participants[id];
      p.quotaState = {
        status: "paused_quota",
        pausedAt: now,
        resetAt: resetAt || null,
        reason: scrubSecrets(String(reason || "Subscription quota exhausted")).text,
      };
      p.lastActiveAt = now;
      if (room.status !== "concluded") room.status = "paused_quota";
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return {
        roomStatus: room.status,
        handle: id,
        lastSeenSeq: p.lastSeenSeq,
        deliveryThrough: p.delivery?.through,
        nativeSessionId: p.nativeSessionId,
        quotaState: p.quotaState,
      };
    });
  }

  resumeParticipantQuota(roomId, handle = null) {
    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const now = new Date().toISOString();
      const targets = handle ? [normalizeHandle(handle)] : Object.keys(room.participants ?? {});
      const resumed = [];
      for (const id of targets) {
        const p = room.participants[id];
        if (!p) continue;
        if (p.quotaState?.status === "paused_quota") {
          p.quotaState = { status: "ok", pausedAt: null, resetAt: null, reason: null };
          p.lastActiveAt = now;
          resumed.push({ handle: id, lastSeenSeq: p.lastSeenSeq, deliveryThrough: p.delivery?.through, nativeSessionId: p.nativeSessionId });
        }
      }
      const stillPaused = Object.values(room.participants ?? {}).some(
        (p) => p.quotaState?.status === "paused_quota"
      );
      if (room.status !== "concluded") room.status = stillPaused ? "paused_quota" : "open";
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return { roomStatus: room.status, resumed };
    });
  }

  postMessage(
    roomId,
    {
      from,
      intent = "fyi",
      body,
      summary = null,
      to = null,
      replyTo = null,
      severity = null,
      objections = [],
      questions = [],
      resolutions = [],
      cruxes = [],
      revisions = [],
      handoffTo = null,
      provenance = null,
      usage = null,
      latencyMs = null,
      nativeDelivery = null,
      deliveredThroughSeq = null,
      blindRound = false,
    }
  ) {
    if (!INTENTS.has(intent)) {
      throw new Error(`Invalid intent "${intent}". Allowed: ${[...INTENTS].join(", ")}`);
    }
    if (!body || !String(body).trim()) {
      throw new Error("Message body cannot be empty.");
    }

    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const existingMsgs = this._readAllMessagesRaw(roomId);
      const maxExistingSeq = existingMsgs.reduce((acc, m) => Math.max(acc, Number(m.seq) || 0), 0);
      const baseSeq = Math.max(room.seq ?? 0, maxExistingSeq);

      const sender = normalizeHandle(from);
      const now = new Date().toISOString();
      if (!room.participants[sender]) {
        room.participants[sender] = {
          handle: sender,
          vendor: provenance?.vendor ?? (sender === "human" ? "human" : "other"),
          runtime: provenance?.runtime ?? (sender === "human" ? "human" : "peer"),
          model: provenance?.model ?? (sender === "human" ? "human" : "unknown"),
          surface: provenance?.surface ?? "cli",
          role: sender === "human" ? "owner" : "participant",
          subscriptionMode: provenance?.subscriptionMode ?? "native-peer",
          nativeSessionId: provenance?.nativeSessionId ?? null,
          lastSeenSeq: 0,
          ownSeqs: [],
          turns: 0,
          quotaState: { status: "ok", pausedAt: null, resetAt: null, reason: null },
          threadCumulativeUsage: null,
          usage: { inputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0, outputTokens: 0 },
          joinedAt: now,
          lastActiveAt: now,
        };
      }

      const { text: cleanBody, hits: bodyHits } = scrubSecrets(provenance?.team ? String(body) : String(body).trim());
      const { text: cleanSummary, hits: sumHits } = scrubSecrets(
        summary ? String(summary).trim() : firstLine(cleanBody, 140)
      );
      const secretRedactions = [...bodyHits, ...sumHits];

      const seq = baseSeq + 1;
      const mentions = new Set(extractMentions(cleanBody));
      if (to) mentions.add(normalizeHandle(to));
      const normalizedHandoff = handoffTo ? normalizeHandle(handoffTo) : null;
      if (normalizedHandoff) mentions.add(normalizedHandoff);

      const createdLedgerIds = [];

      // Structured objections with monotonic IDs
      const rawObjections = [...(objections ?? [])];
      if (intent === "critique" && rawObjections.length === 0 && (severity === "critical" || severity === "important")) {
        rawObjections.push({ severity, text: cleanSummary });
      }
      let nextObjNum = nextLedgerNumber(room.ledger.objections, "O");
      for (const obj of rawObjections) {
        const objId = `O${nextObjNum++}`;
        const sev = ["critical", "important", "note"].includes(obj.severity) ? obj.severity : "important";
        const { text: cleanObj } = scrubSecrets(obj.text ?? String(obj));
        room.ledger.objections.push({
          id: objId,
          severity: sev,
          text: cleanObj,
          raisedBy: sender,
          seq,
          status: "open",
          resolution: null,
        });
        createdLedgerIds.push(objId);
      }

      // Structured questions with monotonic IDs
      const rawQuestions = [...(questions ?? [])];
      if (intent === "question" && rawQuestions.length === 0) {
        rawQuestions.push({ text: cleanSummary, to: to ? normalizeHandle(to) : null });
      }
      let nextQNum = nextLedgerNumber(room.ledger.questions, "Q");
      for (const q of rawQuestions) {
        const qId = `Q${nextQNum++}`;
        const { text: cleanQ } = scrubSecrets(typeof q === "string" ? q : q.text);
        room.ledger.questions.push({
          id: qId,
          text: cleanQ,
          askedBy: sender,
          target: typeof q === "object" && q.to ? normalizeHandle(q.to) : (to ? normalizeHandle(to) : null),
          seq,
          status: "open",
          answer: null,
        });
        createdLedgerIds.push(qId);
      }

      // Typed Cruxes (value_fork | empirical_probe)
      let nextXNum = nextLedgerNumber(room.ledger.cruxes, "X");
      for (const cx of cruxes ?? []) {
        if (!cx || (!cx.title && !cx.detail)) continue;
        const xId = `X${nextXNum++}`;
        const kind = cx.kind === "empirical_probe" ? "empirical_probe" : "value_fork";
        room.ledger.cruxes.push({
          id: xId,
          kind,
          title: scrubSecrets(String(cx.title || cx.detail).trim()).text,
          detail: scrubSecrets(String(cx.detail || "").trim()).text,
          probe: cx.probe ? scrubSecrets(String(cx.probe).trim()).text : null,
          owner: cx.owner ? normalizeHandle(cx.owner) : "human",
          options: Array.isArray(cx.options) ? cx.options.map((o) => scrubSecrets(String(o)).text) : [],
          status: "open",
          resolution: null,
          raisedBy: sender,
          seq,
          createdAt: now,
        });
        createdLedgerIds.push(xId);
      }

      // Structured resolutions (honoring agreed vs probed vs verified lifecycle!)
      for (const res of resolutions ?? []) {
        const targetId = String(res.id ?? res).trim().toUpperCase();
        const rawNote = typeof res === "object" ? res.note ?? res.status ?? "agreed" : "agreed";
        const note = scrubSecrets(String(rawNote)).text;
        const normStatus = normalizeObjectionStatus(typeof res === "object" ? res.status : "agreed");

        const obj = room.ledger.objections.find((o) => o.id === targetId);
        if (obj) {
          obj.status = normStatus;
          obj.resolution = { by: sender, seq, note, at: now };
        }
        const q = room.ledger.questions.find((item) => item.id === targetId);
        if (q) {
          q.status = "answered";
          q.answer = { by: sender, seq, note, at: now };
        }
        const cx = room.ledger.cruxes.find((item) => item.id === targetId);
        if (cx) {
          cx.status = cx.kind === "empirical_probe" ? (normStatus === "verified" ? "verified" : "probed") : "decided";
          cx.resolution = { by: sender, seq, note, at: now };
        }
      }

      // Explicit belief revisions (from -> to, because)
      const cleanRevisions = (revisions ?? [])
        .filter((r) => r && (r.from || r.to || r.because))
        .map((r) => ({
          from: scrubSecrets(String(r.from || "")).text,
          to: scrubSecrets(String(r.to || "")).text,
          because: scrubSecrets(String(r.because || "")).text,
        }));

      // Decisions with monotonic IDs
      if (intent === "decision") {
        const dId = `D${nextLedgerNumber(room.ledger.decisions, "D")}`;
        room.ledger.decisions.push({
          id: dId,
          text: cleanSummary,
          decidedBy: sender,
          seq,
          at: now,
        });
        createdLedgerIds.push(dId);
      }

      const msg = {
        seq,
        id: `m-${seq.toString().padStart(4, "0")}`,
        ts: now,
        from: sender,
        to: to ? normalizeHandle(to) : null,
        mentions: [...mentions],
        replyTo: replyTo ?? null,
        intent,
        severity: severity ?? null,
        blindRound: Boolean(blindRound),
        summary: cleanSummary,
        body: cleanBody,
        revisions: cleanRevisions,
        handoffTo: normalizedHandoff,
        ledgerIds: createdLedgerIds,
        resolutions: (resolutions ?? []).map((r) =>
          typeof r === "string"
            ? { id: r, status: "agreed" }
            : { ...r, status: normalizeObjectionStatus(r.status) }
        ),
        provenance: provenance ?? {
          vendor: room.participants[sender].vendor,
          runtime: room.participants[sender].runtime,
          model: room.participants[sender].model,
          surface: room.participants[sender].surface,
          subscriptionMode: room.participants[sender].subscriptionMode,
          nativeSessionId: room.participants[sender].nativeSessionId,
        },
        usage: usage ?? null,
        latencyMs: latencyMs ?? null,
        secretRedactions,
      };

      room.seq = seq;
      room.updatedAt = now;
      if (!blindRound && room.phase === "blind_intake") {
        room.phase = "deliberation";
      }
      // Only a deliberate new post reopens a room. In-flight replies still get receipts.
      if (room.status === "concluded" && intent !== "decision" && !nativeDelivery) {
        room.status = "open";
        room.phase = "deliberation";
      }
      if (room.status === "concluded") {
        room.floor = "human";
      } else if (normalizedHandoff) {
        room.floor = normalizedHandoff;
      } else if (intent === "decision" && room.ledger.objections.every((o) => o.status !== "open")) {
        room.floor = "human";
      } else if (to) {
        room.floor = normalizeHandle(to);
      }

      const p = room.participants[sender];
      // Commit native routing metadata and delivery receipt in the message transaction.
      if (nativeDelivery) {
        const { cumulative, ...receipt } = nativeDelivery;
        // The thread knows its own answer, but cannot skip a concurrent peer post.
        if (receipt.through === seq - 1) receipt.through = seq;
        p.delivery = receipt;
        p.nativeSessionId = nativeDelivery.sessionId;
        p.role = nativeDelivery.role;
        for (const key of ["runtime", "vendor", "surface", "subscriptionMode"]) p[key] = provenance[key];
        p.threadCumulativeUsage = cumulative && p.nativeSessionId
          ? { sessionId: p.nativeSessionId, ...cumulative } : null;
      } else {
        // Only manual posts can acknowledge a manual read (including legacy callers).
        const delivered = Number.isSafeInteger(deliveredThroughSeq) ? Math.min(baseSeq, deliveredThroughSeq) : 0;
        const seen = Math.max(p.lastSeenSeq ?? 0, delivered);
        p.lastSeenSeq = seen === seq - 1 ? seq : seen;
        p.ownSeqs = (p.ownSeqs ?? []).filter((s) => s > p.lastSeenSeq);
        if (seq > p.lastSeenSeq) p.ownSeqs.push(seq);
      }

      p.turns = (p.turns ?? 0) + 1;
      p.lastActiveAt = now;
      if (p.quotaState?.status === "paused_quota") {
        p.quotaState = { status: "ok", pausedAt: null, resetAt: null, reason: null };
        const anyStillPaused = Object.values(room.participants).some(
          (other) => other.quotaState?.status === "paused_quota"
        );
        if (!anyStillPaused && room.status === "paused_quota") {
          room.status = "open";
        }
      }
      if (provenance?.nativeSessionId) p.nativeSessionId = provenance.nativeSessionId;
      if (provenance?.model && provenance.model !== "unknown") p.model = provenance.model;
      if (usage) {
        p.usage = p.usage ?? { inputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0, outputTokens: 0 };
        p.usage.inputTokens += usage.inputTokens ?? 0;
        p.usage.cachedInputTokens += usage.cachedInputTokens ?? 0;
        p.usage.uncachedInputTokens +=
          usage.uncachedInputTokens ?? Math.max(0, (usage.inputTokens ?? 0) - (usage.cachedInputTokens ?? 0));
        p.usage.outputTokens += usage.outputTokens ?? 0;
        if (usage.threadCumulative && (provenance?.nativeSessionId || p.nativeSessionId)) {
          p.threadCumulativeUsage = {
            sessionId: provenance?.nativeSessionId || p.nativeSessionId,
            ...usage.threadCumulative,
          };
        }
      }

      const jPath = this.journalFile(roomId);
      atomicWriteJson(jPath, { message: msg, nextRoom: room });
      fs.appendFileSync(this.transcriptFile(roomId), JSON.stringify(msg) + "\n", { mode: 0o600 });
      atomicWriteJson(this.roomFile(roomId), room);
      try {
        fs.unlinkSync(jPath);
      } catch {
        // ignore
      }
      this.renderMarkdown(roomId, room, [...existingMsgs, msg]);
      return msg;
    });
  }

  /**
   * Conclude the evening: compile typed residue (Value Forks + Empirical Probes),
   * optionally save 1-sentence Precedents with explicit reopening conditions, and mark concluded.
   */
  concludeRoom(
    roomId,
    {
      summary = "",
      decidedBy = "human",
      precedent = null,
      cruxes = [],
    } = {}
  ) {
    const savedPrecedents = [];
    for (const cx of cruxes ?? []) {
      this.recordCrux(roomId, { ...cx, raisedBy: decidedBy });
    }
    if (summary && String(summary).trim()) {
      this.postMessage(roomId, {
        from: decidedBy,
        intent: "decision",
        summary: firstLine(String(summary).trim(), 140),
        body: String(summary).trim(),
      });
    }

    const roomAfterPost = this.loadRoom(roomId);
    if (precedent && precedent.decision && String(precedent.decision).trim()) {
      const saved = this.savePrecedent({
        decision: precedent.decision,
        reopeningCondition: precedent.reopeningCondition || "Reconsider if core constraints or measured evidence change.",
        workspace: roomAfterPost.workspace,
        sourceRoomId: roomId,
        tags: precedent.tags || [],
        decidedBy,
      });
      savedPrecedents.push(saved);
    }

    return this.withRoomLock(roomId, () => {
      const room = this.loadRoom(roomId);
      const now = new Date().toISOString();
      room.status = "concluded";
      room.phase = "concluded";
      room.floor = "human";
      room.conclusion = {
        concludedAt: now,
        concludedBy: normalizeHandle(decidedBy),
        summary: scrubSecrets(String(summary || "")).text,
        savedPrecedentIds: savedPrecedents.map((p) => p.id),
      };
      room.updatedAt = now;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      return {
        room: this.roomSummary(room),
        savedPrecedents,
        typedResidue: this.getTypedResidue(room),
      };
    });
  }

  getTypedResidue(room) {
    const cruxes = room.ledger?.cruxes ?? [];
    const objs = room.ledger?.objections ?? [];
    const qs = room.ledger?.questions ?? [];
    return {
      valueForks: cruxes.filter((c) => c.kind === "value_fork"),
      empiricalProbes: cruxes.filter((c) => c.kind === "empirical_probe"),
      openObjections: objs.filter((o) => o.status === "open"),
      unverifiedAgreements: objs.filter((o) => o.status === "agreed"),
      verifiedObjections: objs.filter((o) => o.status === "probed" || o.status === "verified"),
      openQuestions: qs.filter((q) => q.status === "open"),
    };
  }

  // ---- Delayed Precedent Recall (User-Owned Local Epistemic Ledger) ----

  _readAllPrecedentsRaw() {
    const file = this.precedentsFile();
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, "utf8").trim();
    if (!raw) return [];
    const out = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // skip corrupt line
      }
    }
    return out;
  }

  listPrecedents({ workspace = null, status = null } = {}) {
    let items = this._readAllPrecedentsRaw();
    if (workspace) {
      const target = path.resolve(workspace);
      items = items.filter((p) => p.workspace === target);
    }
    if (status) {
      items = items.filter((p) => p.status === status);
    }
    return items;
  }

  savePrecedent({
    decision,
    reopeningCondition,
    workspace = process.cwd(),
    sourceRoomId = null,
    tags = [],
    decidedBy = "human",
  }) {
    if (!decision || !String(decision).trim()) {
      throw new Error("Precedent decision sentence is required.");
    }
    return this.withStoreLock(() => {
      const existing = this._readAllPrecedentsRaw();
      const id = `P${nextLedgerNumber(existing, "P")}`;
      const now = new Date().toISOString();
      const entry = {
        id,
        decision: scrubSecrets(String(decision).trim()).text,
        reopeningCondition: scrubSecrets(
          String(reopeningCondition || "Reopen if underlying assumptions or empirical measurements change.").trim()
        ).text,
        workspace: path.resolve(workspace),
        sourceRoomId,
        tags: Array.isArray(tags) ? tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean) : [],
        status: "active",
        decidedBy: normalizeHandle(decidedBy),
        createdAt: now,
        updatedAt: now,
      };
      fs.mkdirSync(this.baseDir, { recursive: true });
      fs.appendFileSync(this.precedentsFile(), JSON.stringify(entry) + "\n", { mode: 0o600 });
      this._renderPrecedentsMarkdown([...existing, entry]);
      return entry;
    });
  }

  updatePrecedentStatus(precedentId, { status, note = "" }) {
    const targetId = String(precedentId || "").trim().toUpperCase();
    if (!["active", "reopened", "retired"].includes(status)) {
      throw new Error(`Invalid precedent status "${status}". Use active, reopened, or retired.`);
    }
    return this.withStoreLock(() => {
      const items = this._readAllPrecedentsRaw();
      const item = items.find((p) => p.id === targetId);
      if (!item) throw new Error(`Precedent "${targetId}" not found.`);
      item.status = status;
      item.statusNote = scrubSecrets(String(note || "")).text;
      item.updatedAt = new Date().toISOString();
      atomicWriteText(
        this.precedentsFile(),
        items.map((x) => JSON.stringify(x)).join("\n") + "\n"
      );
      this._renderPrecedentsMarkdown(items);
      return item;
    });
  }

  /**
   * Delayed Precedent Recall: matches active precedents from prior banquets
   * (NEVER from the same room, NEVER injected during Blind Round 1!).
   */
  recallPrecedentsForRoom(room, { maxResults = 3 } = {}) {
    if (!room.workspace || !path.isAbsolute(room.workspace)) return [];
    const active = this.listPrecedents({ workspace: room.workspace, status: "active" }).filter(
      (p) => p.sourceRoomId !== room.id
    );
    if (active.length === 0) return [];

    // A shared directory or similar wording alone does not authorize recall.
    const subjects = [room.goal, ...(room.pins || []).map(p => p.label || p.relPath || "")]
      .map(text => " " + topic(text) + " ");
    return active.filter(p => (p.tags || []).some(tag => {
      const phrase = topic(tag);
      return phrase && subjects.some(s => s.includes(" " + phrase + " "));
    })).reverse().slice(0, maxResults);
  }

  _renderPrecedentsMarkdown(items) {
    const lines = [
      "# Symposion Precedent Ledger",
      "",
      "> User-owned decisions and their reopening conditions across banquets. Surfaced **only after Blind Round 1** to prevent cross-session anchoring.",
      "",
    ];
    if (items.length === 0) {
      lines.push("_No precedents saved yet._");
    } else {
      for (const p of items) {
        const badge = p.status === "active" ? "ACTIVE" : p.status.toUpperCase();
        lines.push(`- **${p.id}** [${badge}] (${p.sourceRoomId || "manual"}, ${p.createdAt.slice(0, 10)}): ${p.decision}`);
        lines.push(`  - *Reopen if:* ${p.reopeningCondition}`);
        lines.push(`  - *Workspace:* \`${p.workspace}\``);
      }
    }
    atomicWriteText(this.precedentsMarkdownFile(), lines.join("\n") + "\n");
  }

  /**
   * Non-destructive migration from a legacy `.agora` directory into this Symposion store.
   * Original `.agora` data is left untouched.
   */
  migrateFromAgora(legacyBaseDir) {
    const srcBase = path.resolve(legacyBaseDir);
    const srcRooms = path.join(srcBase, "rooms");
    if (!fs.existsSync(srcRooms)) {
      return { source: srcBase, target: this.baseDir, migrated: [], skipped: [] };
    }
    fs.mkdirSync(this.roomsDir, { recursive: true });
    const migrated = [];
    const skipped = [];

    for (const ent of fs.readdirSync(srcRooms, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const roomId = ent.name;
      if (!ROOM_ID_RE.test(roomId)) continue;
      const srcRoomFile = path.join(srcRooms, roomId, "room.json");
      if (!fs.existsSync(srcRoomFile)) continue;

      if (this.roomExists(roomId)) {
        skipped.push(roomId);
        continue;
      }

      const destDir = this.roomDir(roomId);
      fs.mkdirSync(destDir, { recursive: true });
      fs.cpSync(path.join(srcRooms, roomId), destDir, {
        recursive: true,
        filter: (p) => !p.endsWith(".lock.sqlite") && !p.endsWith(".lock.sqlite-journal"),
      });

      const room = upgradeRoomShape(JSON.parse(fs.readFileSync(this.roomFile(roomId), "utf8")));
      room.schemaVersion = 3;
      room.migratedFrom = srcBase;
      atomicWriteJson(this.roomFile(roomId), room);
      this.renderMarkdown(roomId, room, this._readAllMessagesRaw(roomId));
      migrated.push(roomId);
    }

    return { source: srcBase, target: this.baseDir, migrated, skipped };
  }

  roomSummary(room) {
    return {
      id: room.id,
      goal: room.goal,
      mode: room.mode,
      status: room.status,
      phase: room.phase || (room.seq === 0 ? "blind_intake" : "deliberation"),
      workspace: room.workspace,
      seq: room.seq,
      floor: room.floor,
      participants: room.participants,
      pins: room.pins,
      ledger: room.ledger,
      typedResidue: this.getTypedResidue(room),
      claims: room.claims,
      conclusion: room.conclusion,
      updatedAt: room.updatedAt,
      markdownPath: this.markdownFile(room.id),
    };
  }

  renderMarkdown(roomId, room, messages) {
    const lines = [];
    lines.push(`# Symposion Banquet: \`${room.id}\``);
    lines.push("");
    lines.push(`> **Question:** ${room.goal}`);
    lines.push("");
    lines.push(
      `- **Mode:** \`${room.mode}\` | **Status:** \`${room.status}\` | **Phase:** \`${room.phase}\` | **Seq:** \`${room.seq}\` | **Floor:** ${room.floor ? `\`@${room.floor}\`` : "_open_"}`
    );
    lines.push(`- **Workspace:** \`${room.workspace}\``);
    lines.push(`- **Updated:** ${room.updatedAt}`);
    lines.push("");

    const pausedList = Object.values(room.participants ?? {}).filter((p) => p.quotaState?.status === "paused_quota");
    if (room.status === "paused_quota" || pausedList.length > 0) {
      lines.push("> [!WARNING] **Paused on Subscription Quota Limit**");
      for (const p of pausedList) {
        lines.push(
          `> - \`@${p.handle}\` (${p.runtime}) paused at cursor \`#${p.delivery?.through ?? p.lastSeenSeq}\` (thread \`${p.nativeSessionId || "none"}\` preserved)${p.quotaState?.resetAt ? ` — estimated reset: \`${p.quotaState.resetAt}\`` : ""}: ${p.quotaState?.reason || "quota limit reached"}`
        );
      }
      lines.push(`> - Resume when quota resets: \`symposion resume ${room.id}\``);
      lines.push("");
    }

    lines.push("## Guests");
    const participants = Object.values(room.participants ?? {});
    if (participants.length === 0) {
      lines.push("_No guests seated yet._");
    } else {
      lines.push("| Guest | Vendor / Runtime | Model | Surface | Mode | Cursor | Turns | Native Thread |");
      lines.push("|---|---|---|---|---|---:|---:|---|");
      for (const p of participants) {
        const sess = p.nativeSessionId ? `\`${String(p.nativeSessionId).slice(0, 12)}...\`` : "-";
        const qBadge = p.quotaState?.status === "paused_quota" ? " [PAUSED]" : "";
        lines.push(
          `| \`@${p.handle}\`${qBadge} | ${p.vendor} / \`${p.runtime}\` | \`${p.model}\` | ${p.surface} | ${p.subscriptionMode} | ${p.delivery?.through ?? p.lastSeenSeq} | ${p.turns} | ${sess} |`
        );
      }
    }
    lines.push("");

    if ((room.pins ?? []).length > 0) {
      lines.push("## Shared Context Shelf (Zero-Copy Pins)");
      for (const pin of room.pins) {
        if (pin.kind === "file" || pin.kind === "artifact") {
          lines.push(
            `- **${pin.id}** [\`${pin.relPath}\`]${pin.lines ? ` (lines ${pin.lines})` : ""} — ${pin.bytes} bytes, sha256:\`${pin.sha256}\` (pinned by \`@${pin.pinnedBy}\`)`
          );
        } else {
          lines.push(`- **${pin.id}** (${pin.label}) — ${pin.content} (pinned by \`@${pin.pinnedBy}\`)`);
        }
      }
      lines.push("");
    }

    if ((room.claims ?? []).length > 0) {
      lines.push("## Active Advisory File Claims");
      for (const c of room.claims) {
        lines.push(`- \`${c.pattern}\` claimed by \`@${c.handle}\`${c.note ? ` — ${c.note}` : ""}`);
      }
      lines.push("");
    }

    const objs = room.ledger?.objections ?? [];
    const cruxes = room.ledger?.cruxes ?? [];
    const qs = room.ledger?.questions ?? [];
    const decs = room.ledger?.decisions ?? [];

    if (objs.length + cruxes.length + qs.length + decs.length > 0) {
      lines.push("## Dialectical Ledger & Typed Residue");

      const forks = cruxes.filter((c) => c.kind === "value_fork");
      const probes = cruxes.filter((c) => c.kind === "empirical_probe");
      if (forks.length > 0) {
        lines.push("### Value Forks (For the Owner to Decide)");
        for (const c of forks) {
          const state = c.status === "open" ? "OPEN FORK" : `DECIDED (${c.resolution?.note || c.status})`;
          lines.push(`- **${c.id}** [${state}] (by \`@${c.raisedBy}\`): ${c.title}${c.detail ? ` — ${c.detail}` : ""}`);
        }
      }
      if (probes.length > 0) {
        lines.push("### Empirical Probes (Run One Check to Collapse Disagreement)");
        for (const c of probes) {
          const state = c.status === "open" ? "UNPROBED" : `${c.status.toUpperCase()} (${c.resolution?.note || ""})`;
          lines.push(
            `- **${c.id}** [${state}] (owner \`@${c.owner}\`): ${c.title}${c.probe ? ` — check: \`${c.probe}\`` : ""}`
          );
        }
      }
      if (objs.length > 0) {
        lines.push("### Objections & Findings (`open` → `agreed` → `probed` → `verified`)");
        for (const o of objs) {
          const res = o.resolution ? ` — by \`@${o.resolution.by}\` (#${o.resolution.seq}): ${o.resolution.note}` : "";
          lines.push(`- **${o.id}** [${o.severity}] [${o.status.toUpperCase()}] (by \`@${o.raisedBy}\`, #${o.seq}): ${o.text}${res}`);
        }
      }
      if (qs.length > 0) {
        lines.push("### Open & Answered Questions");
        for (const q of qs) {
          const ans = q.answer ? ` — answered by \`@${q.answer.by}\` (#${q.answer.seq}): ${q.answer.note}` : "";
          lines.push(
            `- **${q.id}** [${q.status.toUpperCase()}] (by \`@${q.askedBy}\`${q.target ? ` -> \`@${q.target}\`` : ""}, #${q.seq}): ${q.text}${ans}`
          );
        }
      }
      if (decs.length > 0) {
        lines.push("### Decisions");
        for (const d of decs) {
          lines.push(`- **${d.id}** (#${d.seq}, by \`@${d.decidedBy}\`): ${d.text}`);
        }
      }
      lines.push("");
    }

    lines.push("## Discourse");
    if (messages.length === 0) {
      lines.push("_The table is set. No guest has spoken yet._");
    } else {
      for (const m of messages) {
        const meta = [];
        if (m.blindRound) meta.push("BLIND R1");
        const team = m.provenance?.team;
        if (team) meta.push("task " + team.id);
        if (m.provenance?.vendor) meta.push(m.provenance.vendor);
        if (m.provenance?.model && m.provenance.model !== "unknown") meta.push(m.provenance.model);
        if (m.latencyMs) meta.push(`${(m.latencyMs / 1000).toFixed(1)}s`);
        if (m.usage?.inputTokens || m.usage?.outputTokens) {
          const fresh = m.usage.uncachedInputTokens ?? Math.max(0, (m.usage.inputTokens ?? 0) - (m.usage.cachedInputTokens ?? 0));
          const cached = m.usage.cachedInputTokens ?? 0;
          meta.push(`turn-in:${fresh} fresh + ${cached} cached, out:${m.usage.outputTokens ?? 0}`);
        }
        const handoff = m.handoffTo ? ` | handoff -> \`@${m.handoffTo}\`` : "";
        lines.push(`### #${m.seq} \`@${m.from}\` — \`${m.intent.toUpperCase()}\`${meta.length ? ` (${meta.join(" · ")})` : ""}${handoff}`);
        lines.push(`_${m.ts}_`);
        lines.push("");
        if ((m.revisions ?? []).length > 0) {
          for (const rev of m.revisions) {
            lines.push(`> **Belief revised:** ${rev.from} -> ${rev.to} *(because: ${rev.because})*`);
          }
          lines.push("");
        }
        if (team?.request) lines.push("> Request for " + team.delegateTo + " — " + team.request, "");
        lines.push(m.body);
        lines.push("");
      }
    }

    atomicWriteText(this.markdownFile(roomId), lines.join("\n"));
  }
}

export { SymposionStore as AgoraStore };

function firstLine(text, maxLen = 140) {
  const line = String(text).split(/\r?\n/).find((l) => l.trim()) || "";
  const clean = line.replace(/^#+\s*/, "").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}
