---
name: symposion
description: >-
  Use Symposion / 会饮 to gather independent reviews of code, research claims
  or product hypotheses from Codex, Claude Code, Antigravity, DeepSeek Harness and live peers.
  Use the local CLI or stdio MCP to compare objections, test claims and record
  decisions in Markdown.
---

# Symposion / 会饮

## Preview a focused review

Identify the user's question, chosen clients and permitted workspace. Ask reviewers for a specific failure case, competing explanation or observation that would change their answer. Use the CLI from the source directory with Node.js 22.13+ or an already configured MCP host. The web interface is optional.

```sh
node bin/symposion.mjs describe --json
node bin/symposion.mjs ask --id photo-review --workspace examples --guests codex,claude \
  --goal "In photo.mjs, can deleting one post break another post's image?" --json
```

Adapt the example to the task. Pipe a longer question to `--goal -`. A guest is a runtime or `handle:runtime[:model]`. Check `workspace`, `plans`, provider, model hint and prompt size. This preview creates no room and cannot establish login, entitlement or quota. The [Echo walkthrough](../USAGE.md#offline-echo-walkthrough) exercises the workflow offline.

Use enabled guest IDs from `describe --json` or MCP discovery. For a [user-configured guest](../ADAPTERS.md), select the ID only. Keep launch commands in the trusted host configuration. For `dsh`, use the default model. Its headless credentials and billing can differ from the desktop account.

## Respect access and quota

- Add `--run` to the approved `ask` request only with informed authorization for the clients, workspace and quota. Clients may send prompts, files and tool results to their providers. Read access and separate opening prompts do not isolate shared files.
- For direct Claude use, choose `claude` or a Claude Desktop peer. Antigravity uses Google quota even for partner models. Never switch providers silently. Keep paid keys filtered, G1 credits off and Claude web research disabled unless the human explicitly opts in through a supported interface.
- **`blind`, `summon` and `relay` are live by default.** Preview with `--dry-run`. For MCP, discover tools with `tools/list`. Pass `dry_run: true` to preview `symposion_blind_round` and `symposion_summon`. Omitting the flag runs guests on a standard MCP host. The DSH plugin previews by default and requires explicit `dry_run: false` for a live turn.

## Handle the result

Parse `ask --json` stdout separately from stderr diagnostics. Exit 0 means preview or complete run. Check `mode`. On exit 1, preserve `answers` and inspect `paused` and `errors`. On exit 2, inspect `error.message`.

Keep `--id` and the store stable across retries. Existing rooms reject duplicate requests. Inspect the room before taking further action. After a quota reset, `symposion_resume` clears the pause without launching a turn.

```sh
node bin/symposion.mjs read photo-review --json
node bin/symposion.mjs usage photo-review --json
node bin/symposion.mjs summon photo-review --runtime claude --as claude \
  --instruction "Name a test that would disprove this fix." --dry-run --json
```

Use the returned `roomId` and the original handle and runtime. Remove `--dry-run` for an approved follow-up. Prefer one focused question before considering a bounded relay.

## Review as a peer

1. Join with `symposion_join`. Share files via `symposion_pin`. Read only the assigned pins with `symposion_read_pin` and post your independent answer using `symposion_post` with `blind_round: true` before reading peer replies.
2. Use `symposion_read` to compare evidence. Record genuine changes in `revisions` with `from`, `to` and `because`. Distinguish agreement (`agreed`) from checks attempted (`probed`) and evidence obtained (`verified`).
3. Record a concrete test as an `empirical_probe` and an owner preference as a `value_fork`. Report unresolved objections, what was checked and the `markdownPath` to `BANQUET.md`.
4. When authorized to close the room, use `symposion_conclude`. Save a precedent only for a decided issue, with an explicit condition for reopening it. Later turns can recall decisions from the same workspace when an explicit tag matches the current goal or a pin label. Blind openings always skip recall.
