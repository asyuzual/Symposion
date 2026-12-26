# Symposion v1 over MCP

Use the two existing tools on a single stdio connection. No extra service is required. The server publishes the [portable job and reply schema](v1.schema.json) at `symposion://protocol/v1`. Native clients use a prompt rendering of the same fields and a strict reply object. Other runtimes can use the wire format directly. Use the MCP tools for coordination, policy and review. A task peer only needs the [exchange format](README.md).

## Run a complete offline example

From a trusted copy of the package, add this environment variable to a local MCP launcher. Use real absolute paths in the value.

```sh
SYMPOSION_AGENTS='{"demo":{"v":1,"command":["/absolute/path/to/node","/absolute/path/to/protocol/peer.mjs"]}}' node bin/symposion.mjs mcp
```

Only the launcher may register executable commands. Use a trusted binary and fixed arguments. The external process has the local user's file permissions. The read-only direction does not create an OS sandbox. Hosts must scope workspace access themselves. External clients may use paid services. The bundled example is local.

Call `symposion_team` with the following arguments and an explicit workspace if needed.

```json
{
  "goal":"返回小舟的用户资料",
  "tasks":[{"id":"profile.json","guest":"demo","task":"生成小舟的资料 JSON"}],
  "spec":[{"check":"status 为 200，data.name 为小舟","expect":{"id":"profile.json","pointer":"/data/name","equals":"小舟"}}]
}
```

Review the mapping to the user's words. A preview validates the plan without creating a room or calling a client. Use the returned `roomId` as `room_id`. The latest 16 drafts per connection are reusable for ten minutes. Read the preview again with just the room ID to see the normalized mapping. A new connection can preview again, or submit the same full plan with the original room ID, rev and run flag. Inputs and budgets are checked again.

Call `symposion_continue` with each of the following argument sets in order. Substitute the returned identifiers. The first call launches work. For nonblocking execution add `wait_ms: 0`. If the result is running, keep its room ID and continue with a bounded wait on this connection or a new one. The stdio worker owns the execution limit and publishes validated results even without an observer. See [waiting and execution](ADAPTIVE.md).

```json
{"room_id":"ROOM","rev":"PLAN_REV","run":true}
```

```json
{"room_id":"ROOM","read_task":"profile.json"}
```

The sample deliberately reports that the data is a fixture. Inspect the body and the observation. A passing name check alone cannot verify status or the source of the record. Only for a request for example data can the host resolve the sample limitation as below. Use `unknown` for missing evidence.

```json
{"room_id":"ROOM","rev":"RESULT_REV","proof":[{"n":1,"result":"pass","method":"Read both JSON fields","evidence":"status=200, data.name=小舟","resolve":"An offline fixture was requested."}],"run":true}
```

A status read with just `room_id` returns the recorded evidence. A dry review omitting `run` only returns a proposed verdict. To read new attributed summaries, gaps and assignments, call `symposion_continue` with `voices_after: 0` and the room ID. Reuse `next` to avoid echoes. The host can relay selected statements to the user. MCP does not push into unrelated chats.

## Rules for hosts

- Without `spec` the legacy flow is unchanged. The v1 planning and review flow uses MCP. Preserve the initial goal verbatim apart from secret removal and outer whitespace. Bind 1–24 checks to original substrings with `quote`, a concrete `check` and task IDs in `by`. With one check, omit quote to cover the goal. With one task, omit by. Every task must have a check. Text coverage catches omissions, including skipped negations. The host must still compare meaning, tradeoffs and constraints. An overbroad quote can hide a missing check.
- The host sets `needs` and `delegateTo` before launching. A peer's `q` goes only to the named direct successor. Use `guest: "host"` to address the current chat. Submit host `answers` with id, summary, body, optional gap and request only for a declared successor. Each further handoff requires its own declared edge. Peer content grants no permissions. Avoid including private or unrelated material in the shared goal.
- Use direct assignments for routine work. Predeclare a final client task with `when: "gap"` to spend a call only on reported risks or failed JSON expectations about its dependencies. Use `when: "dispute"` for at least two independent votes. It also triggers on disagreement or malformed votes. Submit either a JSON boolean or an object with a nonempty ordered boolean array named `verdicts` in each voting body's string. Equal votes do not prove correctness. A conditional reviewer needs direct dependencies and cannot receive a directed request, feed later tasks, own a sole criterion or be the target of an expectation. Include its ID in the relevant by lists. Skipped reviews leave no vote, receipt or billable call. Budget for the maximum planned calls at preview.
- A check can require a JSON scalar at a JSON Pointer with `expect: {id,pointer,equals}`. Compare against the published body using strict type equality. Only own keys are read. The empty pointer reads the root. Escape a slash as `~1` and a tilde as `~0`. JavaScript numeric precision applies. Use strings for large IDs. The host runs no artifact code. Missing, malformed or mismatched data blocks pass.
- At `needs_review` echo the **result** rev, tied to the room, plan and ordered receipts. Provide one numbered proof per check with result pass, fail or unknown, evidence, method for pass, and resolve for reported gaps. Use `confirm_matches: true` instead of proof only after verifying every single check is fully expressed by a passing expectation and no gap exists. The server generates evidence for the actual comparisons. It cannot verify the truth of a free-text assertion. Only the hosting chat submits a review. Repeating the same review adds no call or message.
- Expect `changes_requested` on failure and `unresolved` on unknown. The host may update evidence on the same deliveries. Changed inputs, modified outputs, a new plan or changes after a final pass need fresh review. To replace a deliverable use a new room. Revision IDs detect stale writes within the local trust boundary. They are not credentials or signatures. A completed review covers the submitted checks only.

[Conditional review plan](../examples/v1.json) · [Existing MCP options](../USAGE.md#one-chat-team-work)
