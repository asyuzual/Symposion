# Named handoffs

Use `symposion_work` with `op: "auto"`. In full MCP mode the same arguments go to `symposion_auto`. A relay belongs to the real workspace path and a name. It never reads another chat, a native session log or a workspace file for evidence. The host supplies the blocks and their dependencies.

## Preview a local handoff

```json
{
  "op": "auto",
  "args": {
    "workspace": "/path/to/project",
    "goal": "Review release readiness",
    "relay": {
      "name": "release",
      "action": "plan",
      "receiver": "review-session-1",
      "check": "Identify blockers and cite evidence",
      "ask": "Check packaging",
      "put": [
        {"id":"rule","kind":"rule","value":"Require a successful test run."},
        {"id":"log","kind":"evidence","value":"Two packaging tests failed."},
        {"id":"packaging","kind":"task","value":"Review the package.","needs":["log"]},
        {"id":"design","kind":"task","value":"Review typography."}
      ]
    }
  }
}
```

The result contains `status: "preview"`, `rev`, `packet`, `hidden`, `decision`, `delivery`, and `calls: 0`. A preview saves local state. It does not advance the delivery cursor. A packet includes goal, check, current ask, view, put and drop. Replace the receiver's entire view on a snapshot. For a delta, require an exact match to `packet.base`, remove the listed IDs, then replace or add each block in put by ID. If that base is missing, request another plan with `compacted: true` and review the replacement snapshot.

For subsequent calls use the same workspace and `goal: "resume"`. Each row gives the inner relay object. Substitute values from the actual preview.

| Operation | Relay object |
|---|---|
| Recover a preview or poll a worker | `{"name":"release","action":"read"}` |
| Read a retained block without acknowledging | `{"name":"release","action":"fetch","id":"design"}` |
| Confirm a local view after applying the packet | `{"name":"release","action":"ack","rev":"REV","receiver":"review-session-1","view":"VIEW"}` |
| Preview a follow-up | `{"name":"release","action":"plan","rev":"REV","receiver":"review-session-1","ask":"Check packaging","correction":"Require the full test suite."}` |

Every new plan needs the latest revision. Launches and acknowledgements leave that revision unchanged. Changing the contract requires a new name. Use a unique receiver ID per local session and repeat it on each local plan. An omitted ID, unacknowledged preview, receiver change, failed turn or non-beneficial patch causes a snapshot. Use `all: true` for an unpruned snapshot, including archives.

## Native delivery

Replace receiver with `guest` in a plan to select a native client, for example `claude`, `codex` or `gemini:antigravity:gemini-4-carbon-medium`. Subsequent plans inherit the guest unless a new guest or local receiver is supplied. Review the packet, selected client and deadline. Only after explicit approval of that preview submit the following relay object with the same workspace and `goal: "resume"`.

```json
{"name":"release","action":"run","rev":"REV"}
```

This spends subscription quota. Approval expires ten minutes after preview. A detached worker reserves one revision under the store lock, releases the lock, calls the client and records the result in a separate transaction. A duplicate run returns the current status. Poll with read after disconnecting. A missing receipt becomes a failed attempt after the deadline and 30 seconds of grace. Verify client status before approving a new plan. There is no automatic retry.

Only a persistent Claude text turn can resume natively. Its session identifier and private receipt stay local to the launcher and its store. The initial prompt contains a random receipt. A delta omits it. The worker checks the returned receipt and session before publication. A missing or mismatched receipt invalidates the attempt. An acknowledgement only establishes continuity. Independently check the answer and any assumptions. Codex and Antigravity start fresh. Local ack cannot approve or acknowledge a native turn.

Read returns the latest answer, timing and usage when available, plus up to 64 attempt summaries. Missing usage stays unknown. A new preview keeps the previous answer available locally via `read.previous`. A progress reference indicates whether it still matches the stored context. Explicit `carry: true` adds that current answer as a visible, one-turn evidence block named `previous`. A change in stored evidence or correction requires host revalidation before supplying a replacement. No prior answer is automatically copied into a new packet by the relay API. A resumed native session may remember earlier turns. To require isolation, choose a fresh snapshot. The chat shortcut can request carry for a current follow-up.

## Selection and limits

- Stable names and block IDs match `[A-Za-z][A-Za-z0-9_-]{0,63}`. Block values are nonempty strings. Optional tags are literal phrases. Use `needs` for direct dependencies. Keep `previous` reserved and use `correction` for the latest verbatim change.
- Rules, pending items, failures, corrections and all their dependencies remain visible. Task matching uses literal IDs, tags, words and Han bigrams. Weak or broad requests keep non-archive blocks. Explicit references and transitive dependencies can restore archives. Hidden blocks remain available through fetch. Inspect the selection when coverage matters.
- Replacing a dependency requires resupplying derived blocks in the same plan, even when hidden or unchanged. Missing dependencies, cycles, stale derivations, detected secrets and over-budget snapshots abort the edit. Inputs and context are each bounded to 1 MiB, with at most 256 blocks and 4 MiB of total persisted relay state. Native snapshot prompts are limited to 100 KiB.
- `decision.savings` is a heuristic score. The planner estimates one token per three UTF-8 prompt bytes. It uses available input and output usage for the prior window and otherwise accumulates estimates. The default limit is 128,000 estimated tokens and the default remaining horizon is two turns. Supply `limit` and `remaining` to refine them.
- Compaction, incompatibility or reaching 90% of the full window with the next patch triggers a snapshot. A change in selected tasks or `boundary: true` also invites an economic check. This requires three previous turns, two remaining turns, at least half the window used and no current correction. The score excludes estimated unavoidable first-turn overhead, discounts cache hits, assumes warm prefixes after the first turn and includes cold-start and snapshot margins. A positive score favors switching. Scores do not measure token debits or guarantee that the provider's actual context fits.
