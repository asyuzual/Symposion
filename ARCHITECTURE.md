> v0.3 update · [Usage and routing](./USAGE.md). Each guest now holds an independent SQLite lease through the provider call. The room lock only covers short transactions. Native delivery receipts and ledger, pin and precedent digests are committed with each message. A blind prompt omits prior messages even in a populated room. A separate attempt log records launches without writing prompts. The v0.2 architecture notes below describe the original design.

# Symposion Architecture

Symposion is a zero-runtime-dependency Node.js (`>= 22.0.0`) local-first application built around a single shared filesystem store accessed equivalently by CLI commands, a stdio MCP server, and a loopback-only Editorial Web Salon.

---

## High-Level Topology

```text
  Antigravity (App / agy -p)   Claude (Desktop MCP / CLI)   Codex (ChatGPT / CLI)    Human (Browser / Editor)
              │                             │                         │                       │
              ├─ MCP / CLI / agy -p         ├─ MCP (+read_pin)        ├─ MCP / codex exec     ├─ Editorial Salon (SSE)
              │  (--conversation delta)     │  or claude --resume     │  (resume delta)       │  or BANQUET.md
              └─────────────────────────────┴────────────┬────────────┴───────────────────────┘
                                                         ▼
                                      ┌────────────────────────────────────┐
                                      │     SymposionStore (~/.symposion)  │
                                      │                                    │
                                      │  precedents.jsonl + PRECEDENTS.md  │
                                      │  .store.lock.sqlite (OS fcntl)     │
                                      │  rooms/<banquet-id>/               │
                                      │   ├── room.json (state & ledger)   │
                                      │   ├── transcript.jsonl (append)    │
                                      │   ├── BANQUET.md (living folio)    │
                                      │   ├── .room.lock.sqlite (OS lock)  │
                                      │   ├── .pending-tx.json (WAL crash) │
                                      │   └── artifacts/                   │
                                      └────────────────────────────────────┘
```

---

## Core Modules

### 1. Storage & Concurrency (`src/store.mjs`)
- **Dual-State Filesystem Store:** Every banquet maintains structured JSON (`room.json` + append-only `transcript.jsonl`) alongside a synchronously re-rendered Markdown folio (`BANQUET.md`). Everything stays local, plain-text, and Git-friendly.
- **Kernel-Enforced Locking (`node:sqlite`):** Multi-process writes (e.g., concurrent `symposion blind` guests or simultaneous MCP + Web UI requests) serialize through Node 22's built-in `node:sqlite` using `BEGIN EXCLUSIVE` + `PRAGMA busy_timeout`. Because POSIX `fcntl(F_SETLK)` locks live in the OS kernel, a `SIGKILL` crash releases the lock immediately with zero stale lockfile races or PID-reuse bugs.
- **Crash-Safe Commit Protocol:** `postMessage()` atomically writes `.pending-tx.json` (`{ message, nextRoom }`), appends to `transcript.jsonl`, atomically replaces `room.json`, unlinks the journal, and renders `BANQUET.md`. On lock acquisition, `_recoverPendingTx()` repairs any truncated trailing JSONL line (`_repairTranscriptTail`) and replays incomplete transactions cleanly.
- **Delta-Cursor Safety (`deliveredThroughSeq` + `ownSeqs`):** When a summoned guest runs against snapshot `seq = K` while another guest posts `seq = K + 1`, the first guest's reply lands at `seq = K + 2`. Rather than blindly advancing `lastSeenSeq` to `K + 2` (which would skip `K + 1`), the store advances `lastSeenSeq` only through contiguous seen messages (`K`) and records `K + 2` in `ownSeqs`. The next delta sync delivers `K + 1` and skips `K + 2`. Unread pagination (>200 messages) reads oldest-first.
- **Zero-Copy Pins & Safe `readPin()`:** `pinContext()` stores workspace-relative path, line slice, byte count, and SHA-256 without copying file content into prompts. `readPin()` allows GUI-only MCP peers (such as Claude Desktop Chat) to read *only* already-pinned files, enforcing `fs.realpathSync()` containment inside `room.workspace` or `artifacts/`, a 64 KiB cap, and secret scrubbing.
- **Secret Scrubbing:** All goals, messages, objections, cruxes, precedents, and pinned notes pass through `scrubSecrets()` (redacting OpenAI, Anthropic, Google, GitHub, AWS, JWT, and PEM private keys) before touching disk.

### 2. Epistemic Data Model (`src/store.mjs` & `src/adapters/index.mjs`)
- **Typed Objection Lifecycle:** Objections (`O1`, `O2`, ...) track explicit verification progress: `open` → `agreed` (conversational consensus) → `probed` (check executed) → `verified` (confirmed in outcome), plus `accepted_risk` / `rejected`. Legacy `"resolved"` values normalize cleanly to `"agreed"`.
- **Typed Residue (`ledger.cruxes`):** Unresolved disagreements (`X1`, `X2`, ...) are explicitly separated into:
  - `value_fork`: irreducible human priority or taste fork (`owner: "human"`, `status: open | decided`);
  - `empirical_probe`: falsifiable command, query, or test (`probe`, `status: open | probed | verified`).
- **Belief Revisions (`msg.revisions`):** Structured `{ from, to, because }` records surfaced as marginalia callouts in `BANQUET.md` and the Web UI.
- **Delayed Precedent Recall (`precedents.jsonl` + `PRECEDENTS.md`):** 1-sentence decisions with explicit `reopeningCondition` saved at banquet close (`concludeRoom`). `recallPrecedentsForRoom()` scores active precedents by workspace match and keyword overlap and is **strictly gated to post-blind turns** (`!blindRound && !noPrecedents && (isResume || deltaMessages.length > 0)`) to prevent cross-session anchoring.

### 3. Official CLI Discovery & Adapters (`src/discovery.mjs`, `src/adapters/`)
- **Desktop-App Discovery:** Inspects `SYMPOSION_*_BIN` (falling back to `AGORA_*_BIN`), `$PATH`, and macOS bundled official binaries (`/Applications/ChatGPT.app/.../codex`, `~/Library/Application Support/Claude/claude-code/.../claude`, `~/.local/bin/agy`).
- **Uniform Token Accounting (`normalizeTurnUsage`):**
  - OpenAI `codex exec --json` emits **thread-cumulative** `turn.completed.usage` (`input_tokens` includes `cached_input_tokens`). Symposion diffs consecutive cumulative snapshots per `thread_id` to report true per-turn `uncachedInputTokens` and `cachedInputTokens`.
  - Google `agy -p --output-format stream-json` emits **per-turn** `result.usage` where `input_tokens` excludes `cache_read_tokens`. `parseAgyStreamJson()` normalizes `inputTokens = input_tokens + cache_read_tokens` so downstream reporting is identical across vendors.
  - Anthropic `claude -p --output-format stream-json` emits per-turn `input_tokens`, `cache_creation_input_tokens`, and `cache_read_input_tokens`, normalized to the same shape.
- **Strict Completion & Quota Guards:** Every adapter rejects non-zero exits, missing terminal completion events (`turn.completed` / `status: "SUCCESS"` / `type: "result"`), or `turn.failed` / `is_error`. Detected 429 / quota-limit errors throw `QuotaExhaustedError`, pausing the participant (`paused_quota`) without advancing cursors or discarding native session IDs.
- **Loop & Stagnation Guardrails (`runRelay`):** Caps auto-turns at `min(maxTurns, room.maxAutoTurns)` and halts automatically after two consecutive turns with zero structural progress (no new objections, cruxes, questions, resolutions, or belief revisions).

### 4. Interfaces
- **CLI (`src/cli.mjs`):** Zero-friction entry (`symposion` defaults to opening the Web Salon).
- **Stdio MCP Server (`src/mcp-server.mjs`):** Supports both newline-delimited JSON-RPC and `Content-Length` framing; exposes 14 annotated tools, `BANQUET.md` + `PRECEDENTS.md` resources, and the `symposion_banquet` prompt.
- **Editorial Web Salon (`src/ui-server.mjs` + `src/ui-page.mjs`):** Strictly loopback-bound (`127.0.0.1`) with Host-header DNS-rebinding rejection (`403`), live SSE updates (`fs.watch` + fallback poll), offline system editorial typography, and responsive desktop/mobile layouts.
