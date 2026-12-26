# Incremental context for a host

The local orchestrator holds a bounded working set of named JSON values with declared dependencies. Send updates from your data pipeline directly to the CLI or MCP service. Passing a long file through an LLM before submitting the update defeats the purpose. This feature cannot edit or suppress the conversation history, system prompts, tools, or cached input of a third-party client.

Use `symposion_work` with `{"op":"auto","args":REQUEST}`, or `symposion lab request.json`. A first request might look like this.

```json
{"goal":"Summarize current test failures","workspace":".","lab":{
  "op":"context","name":"ci","check":"Keep every failure ID. Never assume a missing result passed.",
  "put":[{"id":"suite","value":{"ok":90,"broken":["A"]}},
         {"id":"diagnosis","needs":["suite"],"value":"Inspect A"},
         {"id":"manual","value":"See the current build runbook"}]
}}
```

- Repeat the exact goal and acceptance check. A changed contract requires a new name. Keys are scoped to a real workspace and private local store. Values must be safe to store on disk, may be visible to other callers with the same store, and must be treated as untrusted data. Never include secrets, raw session logs or authorization.
- Read with no edits. Update with the last `rev`, e.g. `"put":[{"id":"suite","value":{"ok":91,"broken":[]}}]`. Use `drop` to remove IDs. Every changed or dropped input invalidates transitive derived blocks until explicitly supplied again. If a replaced derived value and dependencies are identical, its consumers stay valid. Inspect `blocked` on every response. Refresh required conclusions before acting. Unlisted dependencies cannot be detected.
- A cold client requests a snapshot. A program holding the exact materialized view may send its `view` as `since`. Apply a delta only when `base` matches. Remove `drop` IDs and upsert `put` records before saving the new view. A snapshot always replaces the view. Only the previous fingerprint set is retained. Lost state, changed focus, old cursors or cheaper snapshots lead to complete snapshots. The current goal, check, blocked list and revision travel with every response. A fresh model must receive a self-contained snapshot or relevant projection, never a bare patch.
- `focus:["diagnosis"]` includes all declared supporting inputs. Unavailable focus fails. `max_bytes` caps the JSON result before transport framing. Overflow rejects the entire transaction. Limits are 256 live plus invalidated names and 1 MiB of state. A successful mutation is durable. If delivery is uncertain, read before retrying. This does not grant authority to execute code or certify the submitted facts.
- `symposion meter --session FILE --turn ID --budget 100000` reads numerical counters only. The budget is for the selected host turn including cache. `history` estimates the next input from the last increase. At `checkpoint`, save current state, stop routine polling, and hand a focused snapshot to a fresh client if appropriate. At `stop`, the measured budget is exhausted. These indications cannot block the desktop client. Fallback counter-only logs lack per-response estimates. `ledger` includes explicitly supplied other callers. Do not sum it again with the host.
