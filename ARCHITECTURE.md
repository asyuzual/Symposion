# Symposion architecture

Node.js 22.13+ runs the CLI and stdio MCP server without runtime packages. Both use the same local store and adapter registry. Running [the executable](./bin/symposion.mjs) without arguments prints help.

## Entry points

| Request | Path through the system |
| --- | --- |
| Independent review | CLI `ask` or a room invitation → [discussion adapters](./src/adapters/index.mjs) → client processes and room receipts |
| Parallel tasks | CLI `team` or MCP `symposion_team` → [plan validation](./src/team-plan.mjs) → [scheduler](./src/team.mjs) → [team turns](./src/adapters/team-turn.mjs) and the host inbox |
| A single goal | MCP `symposion_auto` → [local routing](./src/adaptive.mjs) → a local result, previous work, a proposed team plan or a return to the host |
| Local methods and continuity | CLI `lab`, `replay`, `wake`, `chat` or the corresponding MCP operations → workspace-scoped records and checks |

The CLI uses [agent-cli.mjs](./src/agent-cli.mjs) for previews, JSON reports and execution of `ask` and `team`. Both default to preview. The stdio [server](./src/mcp-server.mjs) publishes 17 named tools in full mode. The [compact profile](./src/compact-mcp.mjs) groups these into `symposion_work`, `symposion_room` and `symposion_invite`. It validates the operation against its group and the inner arguments against the full schema before dispatch. Omitting `args` requests help. Compact invitations default to preview. Full invitations launch by default unless the host sets `SYMPOSION_MCP_PREVIEW=1` or the caller sends `dry_run: true`.

At startup the [registry](./src/adapters/registry.mjs) loads built-ins, host commands in `SYMPOSION_AGENTS`, the npm entry point for the [DeepSeek Harness guest](./src/adapters/dsh.mjs) and [personal guest executables](./ADAPTERS.md), in that order. A personal executable cannot shadow another client. Guest registration runs no guest programs. The personal directory is independent of the project and room store. External guests run with local user permissions. Prompts and client access flags cannot enforce filesystem isolation.

## Team workflow

[Team planning](./src/team-plan.mjs) validates a bounded acyclic graph, file fingerprints, routes and limits before dispatch. The immutable plan is saved alongside the room and its digest is attached to each team receipt. [The scheduler](./src/team.mjs) takes an exclusive turn lease, starts independent clients within a shared budget and schedules direct dependents as soon as their inputs exist. No worker instructs the scheduler to create additional calls. Only the hosting chat handles host tasks. A peer can send a request only to a declared direct successor.

[Team turns](./src/adapters/team-turn.mjs) use a smaller response schema, fresh read-only sessions and no discussion history. Completed messages and usage pass through the original journal. Each file is a separate projection of the recorded body. Interrupted publication can be repaired from the journal and a missing artifact can be rematerialized without a call. The host checks existing artifacts against the transcript before reuse. A failed attempt without a published reply may already have used quota.

With a [v1 specification over MCP](./protocol/MCP.md), the host checks the mapping from the original goal to numbered criteria and tasks. A launch needs `run: true` and the reviewed plan revision. The result revision binds the room, plan and ordered deliveries. The host reviews those deliveries and supplies evidence against that revision. Missing evidence can remain `unknown`. Revisions detect stale writes within the local trust boundary. They grant no permissions.

The [portable v1 interface](./protocol/README.md) exchanges one JSON request and reply per process. Native clients receive a prompt rendering of the task. Risks and directed requests travel separately from the summary and body. Host expectations remain local. [Review logic](./src/team-review.mjs) checks JSON observations, evidence structure and gap handling. The host must verify free-text claims and decide whether the criteria cover the goal. Skipping a conditional reviewer creates no vote or receipt.

## Execution and recovery

[Team MCP](./src/team-mcp.mjs) holds up to 16 preview drafts per connection for ten minutes. A draft can expire or disappear on disconnect. A launched room persists in the store. The stdio server can fork a [worker](./src/team-worker.mjs) that owns the client pipes and exclusive lease, publishes results and exits when no more client work can run. While it holds the lease, only the launching connection can submit host work. Other connections can observe the same room. There is no unsolicited push into a chat.

`wait_ms` bounds a single response wait. A client’s [execution deadline](./src/deadline.mjs) stays fixed in the saved plan. A disconnected host can reconnect using the room ID and read published results with `symposion_continue`. A client timeout consumes a call and discards partial output. A worker crash releases the SQLite lease and may leave an unpublished attempt. Check receipts and usage before any retry.

## Local decisions and reuse

- [Adaptive routing](./protocol/ADAPTIVE.md) compares authorized clients using workspace observations and task constraints. Policy 2 enumerates affordable pairs and uses shared errors only from jointly graded observations. Matching votes can still carry a gap for the host to resolve. Routing scores and token targets are estimates. The provider determines actual usage and billing.
- [Incremental review](./protocol/INCREMENTAL.md) maps independently verified claims back to their original positions. Labels stay outside guest prompts. Reuse requires matching scope and valid evidence. Changes to undeclared external state require the host to request fresh work.
- [Local checks](./src/local-checks.mjs), [allocation](./src/allocation.mjs) and [local methods](./protocol/LAB.md) run without model calls. The lab uses restricted JSON operators and workspace-scoped, revision-pinned programs. It serializes writes under the store lock and replaces records atomically. Only the CLI meter takes explicit paths to host session logs.
- [Work memory](./protocol/WORK-MEMORY.md) records steps, leases and pending effects. A host reconciles uncertain external actions before proceeding. A [named handoff](./protocol/RELAY.md) can save a preview locally. Its delivery cursor advances only on an acknowledgement or a checked native reply. The [terminal chat](./protocol/CHAT.md) can retrieve earlier work in the same workspace and store.

## What can a discussion guest see?

[discussion.mjs](./src/adapters/discussion.mjs) selects the messages and ledger entries for a turn. The complete transcript stays on disk. Native delivery uses the last successful session receipt. Reading the same handle manually advances a separate cursor.

- An opening prompt contains the goal, workspace, pins, role and directive. The client starts fresh. A blind batch prepares every prompt before launching any client and waits for all clients to settle before posting successful replies.
- The first follow-up can include material posted by a person before intake. Repeating a blind batch sets a new lower bound (`roundAfter`). A manual blind post cannot erase that bound. A guest returning from an earlier round starts a new thread.
- In review and debate, a pass has an upper bound (`reviewThrough`). If Alice critiques Bob first, Bob sees Alice’s opening when he critiques her. Her critique reaches him on the following pass. Freeform and directed handoffs use the latest discussion.
- Follow-ups may recall active decisions from other rooms in the same workspace if an explicit tag matches the goal or a pin label. `--no-precedents` skips lookup. A resumed client can still remember its earlier inputs.

Files are shared. The store checks pinned content at read time, before dispatch and before publishing a read-only response. These checks detect changes at those moments. They cannot prevent a client from seeing a temporary change or an unpinned file. Use separate working directories for experiments that require filesystem isolation.

## What can run at the same time?

[usage.mjs](./src/usage.mjs) uses Node’s built-in SQLite locks. Different rooms have separate files. Ordinary readers share the room’s turn lease and hold an exclusive lease on their own handle. Blind batches, edits and team runs take the exclusive turn lease. A conflicting launch fails before dispatch. People can still read and post during a client call.

[store.mjs](./src/store.mjs) holds a separate short lock for each write. A message and the next room state go into a recovery journal before the transcript append and state replacement. Recovery replays a missing message by sequence number. A guest’s successful delivery receipt travels with that message. The store regenerates `BANQUET.md` from the room and transcript. A batch has one commit per successful answer. A crash during publication can leave a partial batch.

An attempt log records launches without prompts. An interrupted attempt can lack a published reply. Check `usage` before retrying. A quota pause preserves the session and delivery position.

## Where to verify it

See the [client contract](./ADAPTERS.md), [usage guide](./USAGE.md) and [source tests](https://github.com/asyuzual/Symposion/tree/v0.5.0/test). Run `npm test` in the source checkout. The suite covers round visibility, pins, cursors, launch checks, scheduling, worker recovery and v1 review.
