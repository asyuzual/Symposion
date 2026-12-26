# Symposion architecture

Node.js 22.13+ runs the CLI, stdio MCP server and local Salon with no runtime packages. Each entry point validates its own wire format. All three use the same prompt builder and room store. The CLI loads the web UI and MCP server only when selected.

```text
CLI / ask          MCP server          Salon HTTP
    └──────────────────┼───────────────────┘
                       │
            adapters/index.mjs  ─── registry ─── client processes
                       │
         ┌─────────────┼────────────────┐
   discussion.mjs   usage.mjs       store.mjs
   prompt scope     leases          room and transcript
                    receipts        pins and decisions
```

At startup the registry loads built-ins, host commands in `SYMPOSION_AGENTS`, the npm entry point for [DSH](./src/adapters/dsh.mjs) and [personal guest executables](./ADAPTERS.md), in that order. A personal executable cannot shadow another client. No guest launches during discovery. The personal directory is independent of the project and room store. CLI, Salon and MCP select IDs from the same registry. Both DSH and JSON guests share the community launcher.

## What can a guest see?

[discussion.mjs](./src/adapters/discussion.mjs) selects the messages and ledger entries for a turn. The complete transcript stays on disk. Native delivery uses the last successful session receipt. Reading the same handle manually advances a separate cursor.

- An opening prompt contains the goal, workspace, pins, role and directive. The client starts fresh. A blind batch prepares every prompt before launching any client and waits for all clients to settle before posting successful replies.
- The first follow-up can include material posted by a person before intake. Repeating a blind batch sets a new lower bound (`roundAfter`). A manual blind post cannot erase that bound. A guest returning from an earlier round starts a new thread.
- In review and debate, a pass has an upper bound (`reviewThrough`). If Alice critiques Bob first, Bob sees Alice’s opening when he critiques her. Her critique reaches him on the following pass. Freeform and directed handoffs use the latest discussion.
- Follow-ups may recall active decisions from other rooms in the same workspace if an explicit tag matches the goal or a pin label. `--no-precedents` skips lookup. A resumed client can still remember its earlier inputs.

Files are shared. The store checks pinned content at read time, before dispatch and before publishing a read-only response. These checks detect changes at those moments. They cannot prevent a client from seeing a temporary change or an unpinned file. Use separate working directories for experiments that require filesystem isolation.

## What can run at the same time?

[usage.mjs](./src/usage.mjs) uses Node’s built-in SQLite locks. Different rooms have separate files. Ordinary readers share the room’s turn lease and hold an exclusive lease on their own handle. A blind batch or edit takes the exclusive turn lease. A conflicting launch fails before dispatch. People can still read and post during a client call.

[store.mjs](./src/store.mjs) holds a separate short lock for each write. A message and the next room state go into a recovery journal before the transcript append and state replacement. Recovery replays a missing message by sequence number. A guest’s successful delivery receipt travels with that message. The store regenerates `BANQUET.md` from the room and transcript. A batch has one commit per successful answer. A crash during publication can leave a partial batch.

An attempt log records launches without prompts. An interrupted attempt can lack a published reply. Check `usage` before retrying. A quota pause preserves the session and delivery position. The Salon associates pending requests with their room, so delayed results cannot clear another draft.

## Where to verify it

[Round visibility](./test/rounds.test.mjs) · [Pins, cursors and decisions](./test/store-isolation.test.mjs) · [Launch validation](./test/interface.test.mjs) · [Salon races](./test/ui-state.test.mjs) · [Client contract](./ADAPTERS.md) · [Usage and routing](./USAGE.md)
