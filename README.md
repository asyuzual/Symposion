# Symposion · 会饮

[简体中文](./README.zh-CN.md) · [CLI and MCP reference](./USAGE.md) · [MIT license](./LICENSE)

Symposion coordinates Codex, Claude Code and Antigravity on your machine through a **CLI and a stdio MCP server**. Get independent answers to one question or split a job among models without copying messages between chats.

Suppose two posts share a photo. Deleting one breaks the image on the other. Claude can draft a fix while Antigravity writes a regression test. Your current assistant can reproduce the bug, check both contributions and report back in the same conversation.

Symposion 0.5.0 can check JSON rules locally without calling a model. For tasks that need judgment, [adaptive dispatch](./protocol/ADAPTIVE.md) selects from approved clients and adds a reviewer when risk or disagreement warrants it.

## Start with a free preview

Use Node.js 22.13 or newer. Run this in your project directory. The preview needs no model clients or provider quota.

```sh
npm install -g symposion@0.5.0
symposion --version
symposion ask --goal "When can deleting a post remove a shared photo?" \
  --guests codex,claude --workspace . --id photo-review --json
```

Look for `"mode":"preview"` and two entries in `plans`. Each shows the provider and prompt size in bytes. For simulated replies, try the [offline Echo walkthrough](./USAGE.md#offline-echo-walkthrough).

To run the review, install and sign in to the selected CLIs. Add `--run` to the `ask` command only if both clients may read the current directory, send data to their providers and use your quota. Each gets the same question in a fresh session without the other’s answer.

Only a live run creates a **room**, the local record of the review. Open the returned `BANQUET.md` path or inspect replies and usage by room ID.

```sh
symposion read photo-review
symposion usage photo-review
```

## Connect your assistant over MCP

The assistant running the conversation is the **host**. For Codex, preview the change and inspect the generated launch settings.

```sh
symposion setup --client codex
symposion config-snippets --json
```

Run `symposion setup --client codex --apply` to back up and update the configuration, then restart Codex. Other targets include `claude-code` (project `.mcp.json`), `claude-desktop` (macOS) and `antigravity`. For [manual setup](./USAGE.md#stdio-mcp), use the absolute paths in the snippets to launch `symposion mcp` over stdio.

### Split the work in one chat

Open the [sample project](./examples/photo.mjs) in the connected assistant and try this request.

> Use Symposion to investigate the shared photo bug in `photo.mjs`. Show me the plan and files to share, then wait for approval. Reproduce the bug while Claude proposes a fix and Antigravity writes regression tests. Check that the tests fail on the original and pass on the fix. Report any gaps.

In the default MCP profile, the [team workflow](./USAGE.md#one-chat-team-work) starts with a `symposion_team` preview. Once approved, independent tasks run in parallel. The host checks the results when both arrive. If you see `running`, keep the returned `roomId`. Work can continue after a disconnect. Pass that ID as `room_id` to `symposion_continue` to check progress.

From a source checkout, preview a [three-client plan](./examples/team.json) that also asks Codex for extra test cases.

```sh
symposion team --workspace examples --plan examples/team.json --id photo-team
```

Check model IDs and shared files before adding `--run`. Symposion saves outputs under `artifacts/team/` in the room without applying patches or executing generated code. The host reviews the code and runs approved tests.

### Optional compact MCP profile

Print the [compact configuration](./protocol/INCREMENTAL.md) without changing your host settings.

```sh
symposion config-snippets --compact --json
```

Configure the host to run `symposion mcp --compact` using the generated paths, then reconnect. The 17 individual tools become three groups. Use `symposion_work` for `auto`, `team` and `continue`, `symposion_room` for room operations and `symposion_invite` for `summon` and `blind_round`.

Select the operation with `op` and put its parameters in `args`. For example, call `symposion_room` with `{"op":"list_rooms","args":{}}` to list rooms. Omit `args` for help, as in `symposion_work` with `{"op":"team"}`.

## Permissions and limits

- **Check launch defaults.** `ask` and `team` preview by default. For `blind`, `summon` and `relay`, add `--dry-run` to preview. In the full MCP profile, pass `dry_run: true` to `symposion_blind_round` and `symposion_summon` to prevent a live call.
- **Choose the workspace carefully.** Clients may send prompts, files and tool results to providers. A task’s file list does not restrict filesystem access. Keep secrets outside the workspace and protect the local room store.
- **Check [provider usage](./USAGE.md#usage-and-quota).** Symposion is free and open source. Each client’s billing rules apply, even to some failed calls. Token reports may be incomplete. Check your provider’s account records for actual charges.

## Upgrading and resuming work

Running `symposion` with no arguments displays help. Start the [Chinese text interface](./protocol/CHAT.md) with `symposion chat --workspace .`. Review the preview before entering `/确认 REV` with the displayed revision. Use `/继续` to retrieve the result.

To recover tasks saved in [working memory](./protocol/WORK-MEMORY.md) without launching a model, use `symposion wake --workspace .`.

Before upgrading, stop older processes and back up your store (usually `~/.symposion`). Keep the same `--home` path across the CLI and MCP host. If the host points to an older installation, preview and apply setup again, then restart it.

[Adaptive reviews](./protocol/ADAPTIVE.md) · [Verification and handoffs](./protocol/MCP.md) · [Reusable local methods](./protocol/LAB.md) · [Client adapters](./ADAPTERS.md)
