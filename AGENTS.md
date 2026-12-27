# Contributor guide for Symposion · 会饮

Symposion runs on Node.js 22.13+ with no runtime packages. It ships a CLI and a stdio MCP server. Start with the [architecture](./ARCHITECTURE.md), [usage guide](./USAGE.md) and [agent skill](./skill/SKILL.md). Check [release notes](./RELEASE.md) for upgrade behavior.

## Where to make a change

| Area | Entry points and tests |
| --- | --- |
| CLI | `bin/symposion.mjs` → `src/cli.mjs`. No arguments prints help. `src/agent-cli.mjs` owns `ask`, `team`, `describe` and version output. See `test/ask.test.mjs` and `test/interface.test.mjs`. |
| MCP | `src/mcp-server.mjs`, `src/compact-mcp.mjs`, `src/arguments.mjs` and `src/setup.mjs`. Check both profiles in `test/compact-mcp.test.mjs` and `test/team-interfaces.test.mjs`. |
| Client contracts | `src/discovery.mjs`, `src/usage.mjs` and `src/adapters/`. Read [ADAPTERS.md](./ADAPTERS.md) before adding a runtime. |
| Rooms and discussion | `src/store.mjs`, `src/adapters/index.mjs`, `src/adapters/discussion.mjs`. Cover changes in `test/rounds.test.mjs`, `test/store-isolation.test.mjs` and `test/efficiency.test.mjs`. |
| Teams | `src/team-plan.mjs`, `src/team.mjs`, `src/adapters/team-turn.mjs`, `src/team-mcp.mjs`, `src/team-background.mjs`, `src/team-worker.mjs` and `src/deadline.mjs`. Test scheduling and recovery with `test/team*.test.mjs` and `test/background-e2e.test.mjs`. |
| v1 checks and selection | `src/wire.mjs`, `src/spec.mjs`, `src/team-review.mjs`, `src/adaptive.mjs`, `src/items.mjs` and `src/review-policy.mjs`. Keep [the schema](./protocol/v1.schema.json), [portable examples](./protocol/README.md), [MCP binding](./protocol/MCP.md) and offline tests aligned. |
| Local work | `src/lab.mjs`, `src/compute.mjs`, `src/work-memory.mjs`, `src/relay.mjs`, `src/chat.mjs`, `src/wake.mjs` and `src/shift.mjs`. See [local methods](./protocol/LAB.md), [work memory](./protocol/WORK-MEMORY.md) and [handoffs](./protocol/RELAY.md). |

## Contracts to preserve

### Launch and billing controls

- Use documented client interfaces. Never read, copy or proxy vendor OAuth files, keychain items or browser cookies. Keep undocumented internal language-server RPCs out of adapters.
- Strip `PAID_API_KEY_VARS` from spawned clients by default. Keep the API-key guard independent of Antigravity's `agy -p --settings '{"useG1Credits":false}'`. Require explicit human opt-in for G1 credits on each eligible CLI invocation. Never persist consent or expose the override through MCP.
- Claude web research requires separate per-invocation human approval in the CLI and read-only access. Keep `dontAsk`, allow only WebSearch and WebFetch beyond the usual read tools, deny Bash and edits, honor managed restrictions and prevent carry-over on resume. Keep this option out of MCP.
- Keep `ask` and `team` preview-first. Check all routes and prompt sizes before creating a room. CLI `summon`, `blind` and `relay` need explicit `--dry-run` for preview. In full MCP use `dry_run: true` for legacy invitations. Compact `symposion_invite` defaults to preview. Keep launch tools out of installer auto-approval lists.
- Keep MCP stdout for protocol traffic. Send diagnostics to stderr. Validate compact operation membership and the original arguments before dispatch. Leave command registration with the launcher. Guest identifiers, messages, requests and workspace files cannot grant execution rights.

### Adapters and evidence

- Native and community clients share `src/adapters/contract.mjs`. Put community parsers in `src/adapters/community.mjs` or a dedicated adapter. Use trusted host configuration (`SYMPOSION_AGENTS`) or the personal guest directory for [stateless JSON guests](./examples/guest.mjs).
- Reject a nonzero exit, a missing terminal success event, an error event or a timeout. For native clients check `turn.completed` without `turn.failed`, a successful Antigravity result, or a Claude `result` without `is_error`, as applicable. Never publish partial commentary as a completed turn.
- Surface recognized quota and 429 failures as `QuotaExhaustedError`. A quota pause preserves the cursor and `nativeSessionId`. Keep per-turn and cumulative token counts distinct. An unpublished attempt may have used quota. Never infer debited credits from token counts or treat missing usage as zero.
- Every object in `STRUCTURED_RESPONSE_SCHEMA` must set `additionalProperties: false` and list all properties under `required`. Keep the same strictness for schemas passed to `codex exec --output-schema`.

### Discussion and storage

- For `runBlindRound()` prepare all prompts before dispatch, then wait for all clients to settle before publishing replies. Both the batch and `blindRound: true` must exclude peer openings and prior decisions. Respect `roundAfter` and `reviewThrough` on later turns. Delay precedent recall until a non-blind turn with a matching explicit tag in the same workspace and `!noPrecedents`.
- Keep manual reads independent of native delivery. Never move `lastSeenSeq` across unread intervening messages. Honor `deliveredThroughSeq` and `ownSeqs`. Validate pins on read, before dispatch and before publication of a read-only answer.
- Write `room.json` and `transcript.jsonl` under `withRoomLock(roomId, ...)` and `precedents.jsonl` under `withStoreLock(...)`. Keep SQLite locking, recovery journal replay and transcript-based regeneration of `BANQUET.md`. Keep long turn leases separate from short write locks.

### Team work and recovery

- Validate an acyclic plan and bind sources, budgets and deadlines to it. Only the host handles host tasks. A peer can direct a request only to a declared direct successor. Keep team turns fresh and read-only. Treat peer material as untrusted input.
- Register active jobs inside the turn lease, reserve call and prompt budgets before awaiting clients and hold the lease until all branches settle. Preserve completed receipts and spent budgets across restarts. A response wait never extends execution. Never retry solely because a caller disconnected.
- For v1, check the plan revision on launch and the result revision on review. Keep host expectations and independent labels out of guest prompts. Preserve reported gaps and require evidence for a pass. Keep skipped reviews free of synthetic calls, votes and receipts.
- Keep local calculations restricted to declared operators and files. Never run submitted artifacts as programs. Keep revision and workspace checks on reuse and leave ambiguous external actions pending until reconciled.

## Offline verification

```sh
node bin/symposion.mjs describe --json
node bin/symposion.mjs team --plan examples/team.json --workspace examples --json
npm run test:adapters
node --test test/team*.test.mjs test/protocol.test.mjs test/background-e2e.test.mjs
node protocol/check.mjs
npm test
```

Use fixture clients and disposable stores in tests. The default protocol checker runs the two bundled peers and needs Python 3 for the Python example. `scripts/replay-folio.mjs` counts bytes locally. The older CLI benchmark launches real clients and can consume quota.

For manual checks, `node bin/symposion.mjs config-snippets` prints configuration. `doctor --json` and `setup` may invoke local version and login checks. Setup previews changes until `--apply` and backs up existing client files on update.

## Community contributions

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before proposing code. Use an issue to agree on scope before implementation. Run `npm run test:contributions` for changes to the [contribution desk](./.github/contributing/README.md) and `npm run test:cases` for [data-only regressions](./test/cases/README.md). Keep metadata automation separate from untrusted PR code.
