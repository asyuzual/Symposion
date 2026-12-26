# AGENTS.md — Contributor Guide for AI Coding Agents

Welcome to **Symposion** (*Save a seat for Socrates.*). This file gives AI coding agents everything needed to understand, test, and safely extend the repository without prior conversation context.

For running independent reviews, see [the agent skill](./skill/SKILL.md) and [the CLI and stdio MCP reference](./USAGE.md). The preview and execution contract lives in [src/agent-cli.mjs](./src/agent-cli.mjs) and [test/ask.test.mjs](./test/ask.test.mjs). For the optional static guides, see [test/guide.test.mjs](./test/guide.test.mjs) and [the release checklist](./RELEASE.md).

---

## Repository Map

```text
symposion/
├── bin/symposion.mjs             # Executable CLI entrypoint (defaults to `open`)
├── src/
│   ├── store.mjs                 # SymposionStore: rooms, kernel SQLite lock, WAL journal,
│   │                             #   delta cursors, typed cruxes, precedents, BANQUET.md
│   ├── discovery.mjs             # Local CLI & macOS Desktop-app discovery, quota & policy checks
│   ├── setup.mjs                 # Idempotent MCP setup & uninstall with timestamped backups
│   ├── mcp-server.mjs            # Zero-dep stdio MCP server (14 tools, resources, prompt)
│   ├── ui-server.mjs             # Loopback-only HTTP + SSE server (DNS-rebinding guarded)
│   ├── ui-page.mjs               # Assemble the local page and hash its script
│   ├── salon.html                # Quiet page template
│   ├── salon.css                 # Responsive styles and embedded font
│   ├── salon.js                  # Browser events and loopback API calls
│   ├── arguments.mjs             # Shared input checks for client launches and setup
│   ├── cli.mjs                   # CLI router and human/JSON formatters
│   └── adapters/
│       ├── discussion.mjs        # Visibility bounds for openings and peer review
│       ├── index.mjs             # Delta prompt composer, Blind Round, Delayed Precedents, Relay
│       ├── antigravity.mjs       # `agy -p --conversation <id>` + ConversationService fallback
│       ├── codex.mjs             # `codex exec` / `codex exec resume` (thread-cumulative tokens)
│       └── claude.mjs            # `claude -p` / `--resume` (stream-json)
├── scripts/
│   └── bench-delta-vs-full.mjs   # Controlled A/B delta-resume vs stateless-full benchmark
├── skill/SKILL.md                # Universal Agent Skill for Symposion
└── test/symposion.test.mjs       # Baseline automated tests (Node built-in test runner)
```

---

## Adapter contributions

See [ADAPTERS.md](./ADAPTERS.md). Native and community clients share the contract in `src/adapters/contract.mjs`. For stateless JSON guests, use the personal guest directory or `SYMPOSION_AGENTS` and [the example](./examples/guest.mjs). Client-specific parsers belong in `src/adapters/community.mjs`. Keep the shared fixtures offline and run `npm run test:adapters` before the full suite.

## Turn handling

- `src/usage.mjs` checks client routes, separates read turns from blind intake and edits and joins local attempts to published message receipts.
- `test/efficiency.test.mjs` exercises these behaviors offline. Never use a real client in a unit test.
- `scripts/replay-folio.mjs` counts bytes locally. The older CLI benchmark makes real model calls.
- Do not restore automatic MCP approval for tools that launch clients. Keep native delivery independent of manual reads.
- Never infer debited credits from input or output counts.

## Non-Negotiable Invariants

1. **Pure-Subscription & Compliance First:**
   - Never read, copy, or proxy vendor OAuth files (`~/.codex/auth.json`, Keychain, browser cookies).
   - Keep `PAID_API_KEY_VARS` stripped by default on all summoned CLIs and preserve `--settings '{"useG1Credits":false}'` on `agy -p` unless the human explicitly opts in via the Salon or CLI for that invocation. Default off; never persist consent or expose credit opt-in through MCP. Keep the API-key guard independent.
   - Claude web research is read-only and per invocation, explicitly authorized by the human in Salon or CLI. Keep dontAsk, grant only WebSearch/WebFetch in addition to the existing read tools, deny Bash/editing tools for that research invocation, and do not bypass managed deny rules or expose opt-in through MCP.
   - Never invoke undocumented internal Language Server RPCs.
2. **Concurrency & Crash Recovery (`src/store.mjs`):**
   - All writes to `room.json` / `transcript.jsonl` must execute inside `withRoomLock(roomId, ...)` (OS kernel `node:sqlite` `BEGIN EXCLUSIVE`).
   - All writes to `precedents.jsonl` must execute inside `withStoreLock(...)`.
   - Never advance `lastSeenSeq` across unread intervening peer messages; always respect `deliveredThroughSeq` and `ownSeqs`.
3. **Strict Adapter Failure Handling:**
   - Reject non-zero exit codes, missing terminal events (`turn.completed`, `status === "SUCCESS"`, `type === "result"`), and `turn.failed` / `is_error`. Never post partial commentary as a valid turn.
   - Surface 429/usage-limit failures as `QuotaExhaustedError` so `paused_quota` preserves cursor and `nativeSessionId`.
4. **Anti-Anchoring Guarantee:**
   - `runBlindRound()` and `blindRound: true` must **never** leak peer Round 1 messages or inject prior precedents.
   - Delayed Precedent Recall runs *only* on post-blind turns when `!noPrecedents` and an explicit tag matches in the same workspace.
5. **OpenAI JSON Schema Strictness (`STRUCTURED_RESPONSE_SCHEMA`):**
   - Every object in `STRUCTURED_RESPONSE_SCHEMA` must have `additionalProperties: false` and list all properties in `required`, or `codex exec --output-schema` will reject the turn.
6. **Hybrid Security:** Only enable hosted CORS with explicit `--hybrid`; exact configured origin, loopback Host validation, expiring one-use pairing code and in-memory bearer required for every hosted data/action request. Never add wildcard CORS, bind publicly, put tokens in URLs/storage, or auto-deploy Pages. Treat the configured origin as privileged.
7. **Client-Side UI Safety (`src/ui-page.mjs`):**
   - Keep client logic in salon.js and styles in salon.css. The renderer hashes the exact embedded script and `test/symposion.test.mjs` validates the extracted `<script>` with `new Function(...)`.
   - Keep the HTTP server bound strictly to `127.0.0.1` with `isAllowedHostHeader()` enforcement.

---

## Commands for Development & Verification

```bash
# Run full automated test suite (note: loopback HTTP test requires local bind permission)
node --test test/*.test.mjs

# Inspect discovered local CLIs and subscription safety
node bin/symposion.mjs doctor --json

# Dry-run MCP config changes (safe, no disk edits)
node bin/symposion.mjs setup
```
