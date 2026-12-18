# Symposion 0.3.2 · Usage and routing

See [Community adapters](./ADAPTERS.md) for opt-in clients and offline tests.

## Try it beside v0.2

Extract this archive to a new directory. Keep your original project and configuration. From the extracted directory, start a separate local server on a free port.

```sh
node --version
node bin/symposion.mjs open --port 4322 --home .trial
```

Select no guests to create a room without model calls. The local doctor can still run installed clients' version, login and quota queries. To see previous rooms, omit `--home .trial` or pass `--home "$HOME/.symposion"` explicitly. Avoid simultaneous writers from different releases. Back up the store before using a new release with real rooms. No migration is needed for v0.2 rooms.

The old MCP configuration still points at the original code until updated. To switch, keep this copy in a permanent location, inspect `node bin/symposion.mjs setup`, then use `setup --apply` if appropriate and restart the client. Setup backs up changed config files. New Codex setup no longer requests automatic approval for summon or blind-round tools. Existing host approval policies may differ.

## Inspect without generating

```sh
node bin/symposion.mjs host trial --goal "Review the proposed migration" --home .trial
node bin/symposion.mjs blind trial --guests codex,claude --dry-run --home .trial
node bin/symposion.mjs summon trial --runtime claude --compact --dry-run --home .trial
node bin/symposion.mjs usage trial --home .trial --json
```

Previews compose the prompt locally and show requested client, model hint, thread reuse, byte count and guard settings. A preview does not authenticate the CLI or predict the eventual model, tokens, cost or remaining plan allowance. Relay previews show one current input per roster entry. Future turns depend on replies.

## Inviting a guest

| Route | Expected client | What to check |
|---|---|---|
| `--runtime codex` | OpenAI Codex | Active Codex login and plan |
| `--runtime claude` | Claude Code | Active Claude login. Claude Desktop can instead join as a live MCP peer |
| `--runtime antigravity` or `agy` | Google Antigravity | Google account, client default model and applicable quota |

A known Claude model, handle or resumed Claude thread on the Google route requires a separate confirmation in the Salon or the CLI switch `--allow-claude-via-google`. This permission applies to the invocation, including its relay turns, and keeps the no-overage request enabled. MCP has no override. Model detection is name-based. Unspecified defaults, aliases and provider-side changes cannot be identified reliably before execution. Specify the model when that matters. Choose a distinct handle when switching clients.

The following examples make real calls. Choose only the one you need.

```sh
node bin/symposion.mjs blind trial --guests codex,claude --home .trial
node bin/symposion.mjs summon trial --runtime claude --compact --max-prompt-bytes 16000 --home .trial
node bin/symposion.mjs relay trial --between codex,claude --turns 2 --directed --compact --home .trial
```

* `--directed` starts with the first guest, then follows explicit handoffs within the named roster. Missing, self, human and outside handoffs stop the relay. Default relay retains round-robin behavior. A handoff is a request to speak, not a private message.
* `--max-prompt-bytes N` limits each composed UTF-8 prompt. It excludes CLI overhead, tool calls, provider context and output. The blind command previews all guests against the cap before calling any and rechecks on each call. A relay may have completed earlier turns before reaching a cap.
* `--compact` is optional. It references identical bodies within one payload while preserving speaker, sequence, revisions, resolutions and distinct statements. On resume it shortens recurring instructions and can omit the same ledger and precedent list when the previous delivery receipt matches the native session. Changed pin lists are re-sent. If native context has been lost, use a full turn with `--no-resume`. No LLM is used to summarize.
* Blind intake starts fresh and supplies the goal, pins and explicit directive. It withholds prior posts, the folio path, ledger and precedents. Shared workspace access is not isolation. Avoid pinning another guest's answer or granting access to unrelated private files.
* Manual reading and CLI delivery track progress separately. A v0.2 room with a recorded non-blind delivery watermark can reuse it. Otherwise the first resume may resend context to avoid skipping messages. Same-handle concurrent calls are refused.
* MCP supports `dry_run` and `max_prompt_bytes` on both launch tools, plus `compact` and `blind_round` on summon. Use `symposion_status` for the report.

## Interpreting usage

The Salon's **Usage by client** panel and the CLI **usage** command group published turns by route, handle and reported model. Use `usage <room> --json` to see timestamps and per-turn receipts without the message contents. Fresh input includes Claude cache creation when reported. Cache reads are separate. Outputs exclude separate thinking counters from this display. Usage conventions vary by client version. Counter resets, absent usage and partial Antigravity step telemetry can leave a turn unmeasured. A raw turn is not necessarily a single inference request.

Each room stores launch metadata in `attempts.jsonl` without prompt text. A matching published message completes the attempt. A failed, paused, external or interrupted attempt may still incur costs. A started entry without a result can mean a crash or an in-flight turn. An attempt may also fail before the CLI starts. External host turns and unmetered peer posts are outside these totals. Actual credit debits remain unknown. No conversion rate is assumed.

The child CLI environment drops known API keys and provider overrides by default. An explicit CLI-only `--allow-api-fallback` relaxes environment filtering and may incur charges. Every agy CLI turn requests `useG1Credits=false` by default. To permit G1 credit consumption for one request, select **Allow Antigravity to use G1 credits** in the Salon (Files and options when hosting, Invite a guest, or Independent reviews) and confirm. This resets after each request. CLI users can explicitly pass `--allow-g1-credits` to `summon`, `blind`, or `relay` (applies to all Antigravity turns in that bounded invocation). It does not enable API keys, change global settings, or verify credit charges. MCP agents cannot opt in through MCP launch tools. The legacy ConversationService path is unavailable under default protection because it cannot convey this setting. The host app, saved login, alternate providers and account-level billing settings remain outside Symposion's control.

## Offline verification

```sh
node --test test/*.test.mjs
node scripts/replay-folio.mjs /path/to/BANQUET.md
```

The replay script reads local Markdown without executing its contents. It sums visible usage labels and simulates same-handle follow-ups from exported prose. It omits historical ledger snapshots, client internals and exact delivery receipts. Only compare prompt bytes between the simulated views. No performance, quality or credit savings follow from that comparison. The older bench-delta-vs-full script uses live clients and can consume quota.


### Model picker

In Invite a guest → More options, the model picker reads the selected client's catalog on opening or switching clients. Refresh models bypasses the short in-memory cache. Default leaves model selection to the client; Enter model ID allows unlisted models. Listing does not send a prompt or verify actual entitlement or remaining quota.

- Antigravity: official `agy models`. Effort-specific slugs are preserved.
- Codex: official app-server `model/list` (catalog may be cached or bundled).
- Claude Code: optional official Agent SDK `supportedModels()`, using the installed CLI and empty streaming input. For dynamic Claude model discovery, optionally run `npm install --no-save --package-lock=false --omit=optional @anthropic-ai/claude-agent-sdk` from the project. No installation is performed by Symposion. Without a compatible SDK the selector displays clearly marked, unverified Claude aliases. Fable may consume Anthropic usage credits in headless mode.
- Community clients: default or manual ID unless the adapter offers a listing interface.

Model discovery is local and read-only; it does not retrieve OAuth tokens or enable API keys or G1 credits. Vendor login, model access, and actual billing remain client-controlled.

The Salon displays Markdown tables, headings, lists, quotes, fenced code, inline code, and HTTP(S) links. Wide tables scroll inside the message, not the whole page. Raw HTML is displayed as text; the renderer does not fetch remote images. This is a local Markdown subset, not a complete CommonMark implementation. The underlying transcript and Markdown export are unchanged.

### Claude web research

When inviting Claude Code, select **Allow Claude web research** and confirm; the option is also available when starting an independent round with Claude. CLI users can pass `--allow-claude-web` to `summon`, `blind`, or `relay` with read access. The switch defaults off and is reset after each request. Claude Code stays in `dontAsk` mode; the invocation additionally pre-approves the official WebSearch and WebFetch tools and denies Bash, Edit, Write, and NotebookEdit. No shell network permissions, API keys, or settings files are changed. Search queries and URLs may be transmitted to external services. Do not include private information. Client configuration, managed denies, regional availability and website restrictions may still block research; tool permission is not proof of successful retrieval. The MCP launch tools cannot opt in.
