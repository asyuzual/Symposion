# Symposion / 会饮 · CLI and MCP reference

Use Node.js 22.13 or newer from the source directory. The CLI and stdio MCP server work without the Salon. For automation, always supply a command. Running the CLI with no arguments starts the local web interface.

[Agent CLI](#agent-cli) · [Offline Echo](#offline-echo-walkthrough) · [Existing rooms](#work-in-an-existing-room) · [MCP](#stdio-mcp) · [Quota](#usage-and-quota) · [Upgrades](#try-a-new-version-alongside-an-older-one)

## Agent CLI

```sh
node bin/symposion.mjs --version --json
node bin/symposion.mjs describe --json
node bin/symposion.mjs ask --help
printf '%s\n' 'What evidence would disprove the need for an undo window?' | \
  node bin/symposion.mjs ask --goal - --guests codex,critic:claude \
    --id undo-review --workspace examples --max-prompt-bytes 16000 --timeout 180 --json
```

These commands launch no clients and create no rooms. `--version --json` reports `name` and `version`. `describe` returns JSON with those fields plus `schemaVersion`, `adapters` and `commands`. Inspect `commands.ask` for options, defaults, effects, output fields and exit codes. An enabled adapter may still lack an executable, login, model access or quota.

Use an enabled ID from `adapters` in `--guests` or MCP’s `runtime` field. On macOS and Linux, Symposion detects the npm command for DeepSeek Harness (`dsh`) on PATH. It uses DSH’s headless profile with read-only permissions and no approval prompts. The profile selects the model. Check headless credentials and billing first. [Other guests](./ADAPTERS.md) can use the JSON protocol in `guestProtocol` through a personal executable or `SYMPOSION_AGENTS`.

### Request

`ask` prepares one independent opening round with read access. Use each flag once.

| Flag | Meaning |
| --- | --- |
| `--goal TEXT` | Required question. Use `--goal -` for piped UTF-8 text. |
| `--guests LIST` | Required comma-separated list. Each entry is `runtime`, `handle:runtime` or `handle:runtime:model`. Handles must be distinct. |
| `--workspace DIR` | Existing directory for the clients to read. Defaults to the current directory. |
| `--home DIR` | Local store. Otherwise Symposion checks `SYMPOSION_HOME`, legacy `AGORA_HOME`, an existing `./.symposion`, then `~/.symposion`. |
| `--id ID` | New room identifier. Use 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. Omit for an auto-generated ID. |
| `--max-prompt-bytes N` | Reject the roster before creating a room if any opening prompt exceeds this many UTF-8 bytes. |
| `--timeout N` | Per-client timeout of 1–2,147,483 seconds. Defaults to 180. |
| `--dry-run` | Explicit preview, also the default. |
| `--run` | Create a room and call the selected clients after preview checks. Incompatible with `--dry-run`. |
| `--json` | Emit one JSON document on stdout, including on handled errors. |

**Before adding `--run`**, confirm the question, workspace, selected providers and permission to use their quota. Clients can send prompts, files and tool results to providers. The preview checks routing and prompt size locally. It cannot authenticate clients, predict actual model choice or determine costs. `ask` offers no editing, paid-key fallback, G1 credit or Claude web research switches.

### Response and recovery

Parse stdout separately from stderr. Diagnostics, including Node warnings, can appear on stderr even on success. In text mode, `ask` also reports failures and pauses there. For `ask --json`, inspect the document even when the exit status is nonzero.

| Exit | JSON response for schema version 1 |
| --- | --- |
| `0` | `ok: true`. A `preview` or a `run` with one answer per guest. |
| `1` | `ok: false`. An incomplete `run`. Keep any answers and inspect `paused` and `errors`. |
| `2` | Request failure, such as invalid flags or an existing ID. Read `{"schemaVersion":1,"ok":false,"error":{"message":"…"}}`. |

A round report contains `schemaVersion`, `ok`, `mode`, the resolved `workspace`, `roomId`, `markdownPath` and four arrays. In a preview, both room fields are `null` and only `plans` has entries. A run returns the room ID and path to its `BANQUET.md`.

- `plans` lists each requested `handle`, `runtime`, `provider`, `model` hint, `promptBytes`, `blindRound`, `resume` and guard settings.
- `answers` contains published replies with `handle`, `seq`, `summary`, `body` and the model when available.
- `paused` contains `handle`, `reason` and `resetAt` when known.
- `errors` contains `message` and, for guest-specific failures, `guest`.

**Retries** — Choose a stable `--id` before the first run. If the caller loses the response, inspect `read` and `usage` in the same store. Keep the same `--id` on a retry. If the room already exists, `ask` rejects the duplicate without starting another round. It does not replay the original result. A new ID can spend quota again.

For the example above, after an approved run, inspect the results and preview a follow-up with the same handle and runtime.

```sh
node bin/symposion.mjs read undo-review --json
node bin/symposion.mjs usage undo-review --json
node bin/symposion.mjs summon undo-review --runtime claude --as critic --compact \
  --instruction "Which observation would change your recommendation?" --dry-run --json
```

Remove `--dry-run` for one authorized follow-up. If a client paused on quota, wait for a reset and clear that pause with `node bin/symposion.mjs resume undo-review --as critic`. This preserves the cursor and thread without submitting another request. To retry only a missing independent answer, preview `summon` with `--blind --dry-run` first.

## Offline Echo walkthrough

This POSIX shell example uses a fresh temporary store. Echo simulates two guests, with no provider calls or model inference. The second `ask` saves their simulated replies. The final `summon` previews a follow-up.

```sh
(
  set -eu
  export SYMPOSION_ADAPTERS=echo
  store=$(mktemp -d)
  export SYMPOSION_HOME="$store"
  node bin/symposion.mjs ask --id sample --goal "Check the handoff." --guests echo,second:echo --json
  node bin/symposion.mjs ask --id sample --goal "Check the handoff." --guests echo,second:echo --run --json
  node bin/symposion.mjs read sample --json
  node bin/symposion.mjs usage sample --json
  node bin/symposion.mjs summon sample --runtime echo --as second --instruction "Name one test." --dry-run --json
)
```

See [Community adapters](./ADAPTERS.md) for the Echo protocol and offline fixtures. For a scripted review with real local assertions, run `node examples/demo.mjs`.

## Work in an existing room

Use `host` when you need to pin material before the first review. These commands create a local room, pin a source file and preview three ways to invite clients.

```sh
node bin/symposion.mjs host trial --goal "Can a post lose its shared photo?" --home .trial
node bin/symposion.mjs pin trial examples/photo.mjs --home .trial
node bin/symposion.mjs blind trial --guests codex,claude --dry-run --home .trial --json
node bin/symposion.mjs summon trial --runtime claude --compact --dry-run --home .trial --json
node bin/symposion.mjs relay trial --between codex,claude --turns 2 --directed --dry-run --home .trial --json
```

**`blind`, `summon` and `relay` launch clients by default.** Keep `--dry-run` for previews. Remove it only from the specific command approved for live use. These commands have their own response formats and exit behavior. Check for `paused_quota` even on exit 0.

- `blind` starts fresh, read-only sessions with the goal, pins and directive. Replies stay private until every call has returned, paused or failed. Check both `results` and `errors`. Starting another blind round keeps the old record available to people and excludes earlier turns from model follow-ups.
- In `review` and `debate`, each opening guest critiques the same set of replies. The next pass starts when a guest speaks again. Use `freeform`, `handoff` or `relay --directed` for immediate responses. Directed relays stop on missing, self, human and outside handoffs.
- `summon` can resume a guest's native session. Manual reads have a separate cursor. A room can run ordinary read turns for different handles concurrently. A blind round or an edit needs the room to itself. Other rooms remain available.
- Follow-ups can recall decisions saved in the same workspace only when an explicit tag matches the goal or a pin label. Untagged decisions stay in the archive. Add `--no-precedents` to skip that lookup. This cannot erase prior conversation from a running client.
- If a pinned file changes, inspect it and repeat `pin` before continuing. An explicit `summon --access edit` can change a file and keeps its reply. Use a separate working copy for a truly independent experiment. Clients that share a directory can read the same files.
- `--max-prompt-bytes N` limits each composed prompt, excluding CLI overhead, tool calls, provider context and output. Blind rounds check all guests against this cap first. Relays can reach the cap after earlier turns have finished. Antigravity also enforces a 100 KiB prompt limit.
- `--compact` on `summon` or `relay` references repeated bodies while preserving speakers, sequence, revisions and resolutions. On resume it can shorten instructions and omit an unchanged ledger or precedent list when delivery receipts match. Changed pin lists are sent again. No model summarizes the content. If native context was lost, use `summon --no-resume`.

## Stdio MCP

[DeepSeek Harness (DSH) plugin](./DSH.md) · [中文 README](./README.zh-CN.md)

The DSH plugin alone sets `SYMPOSION_MCP_PREVIEW=1`. With this setting `symposion_summon` and `symposion_blind_round` preview if `dry_run` is omitted. They run clients only with explicit `dry_run: false`. The examples below describe standard MCP hosts.

```sh
node bin/symposion.mjs config-snippets --json
node bin/symposion.mjs setup --client claude-desktop
```

The first command prints host configuration with absolute Node, script and store paths. The second previews configuration changes and can run client version and login checks. To write the reviewed changes, repeat the setup command with `--apply` and restart the host. Setup backs up changed files. `--client` accepts `codex`, `antigravity`, `claude-desktop` or `claude-code`. The last writes a project `.mcp.json` and must be selected explicitly. Preview removal with `uninstall --client claude-desktop` and add `--apply` to remove the entry, keeping room history.

Your MCP host starts `node bin/symposion.mjs mcp` with an optional `--home DIR`. Stdout carries protocol messages. Diagnostics go to stderr. After initialization, use `tools/list` for schemas.

1. Create a room with `symposion_create_room` or find one with `symposion_list_rooms`. Set an absolute `workspace` when creating a room.
2. A peer can `symposion_join`, inspect a `symposion_pin` via `symposion_read_pin`, then use `symposion_post` with `blind_round: true` before reading peers.
3. For automated CLI guests, **both launch tools run live by default**. Preview with `dry_run: true` and inspect the routes. For example, pass these arguments to `symposion_blind_round` for an existing room in the same store.

```json
{"room_id":"undo-review","guests":["codex","critic:claude"],"dry_run":true,"max_prompt_bytes":16000}
```

Use `symposion_summon` for one follow-up. It also accepts `compact` and `blind_round`. Only switch off `dry_run` after approval. Check `symposion_read` for replies and `symposion_status` for usage, objections and decisions. See [agent instructions](./skill/SKILL.md) for revisions and conclusions.

## Usage and quota

| Route | Client and access |
| --- | --- |
| `codex` | OpenAI Codex CLI with an active login |
| `claude` | Claude Code CLI with an active login. Claude Desktop joins separately via MCP. |
| `antigravity` or `agy` | Google Antigravity CLI with a Google account. Check the default model and applicable quota. |

A known Claude model, handle or resumed Claude thread on Antigravity uses Google quota. This route requires separate confirmation in the Salon or `--allow-claude-via-google` on a room command. It keeps the no-overage request enabled. Detection relies on names and can miss aliases, default models and provider changes. Specify a model when it matters and use a new handle when changing clients.

The Salon's **Usage by client** panel and `usage <room> --json` group published turns by route, handle and reported model. The JSON includes timestamps and receipts without message bodies. Fresh input includes reported Claude cache creation. Cache reads are separate. Outputs exclude separate thinking counters. Client conventions vary. Counter resets, missing usage and partial Antigravity telemetry can leave turns unmeasured. A turn can involve several inference requests.

Each room stores launch metadata in `attempts.jsonl` without prompt text. Published messages complete matching attempts. Check `unpublished` for missing results. A started attempt may still be running or have crashed. Some attempts fail before launch. Failed, paused, external or interrupted calls may incur costs. Totals exclude external host turns and unmetered peer posts. Actual credit debits remain unknown.

### Per-invocation permissions

The following CLI switches apply to `summon`, `blind` and `relay`, including all relevant turns of a bounded invocation. Keep them off unless the user explicitly authorizes that effect. MCP launch tools cannot opt in.

- The child environment strips known API keys and provider overrides by default. CLI-only `--allow-api-fallback` relaxes this filtering and can incur charges.
- Antigravity requests `useG1Credits=false` by default. To allow G1 credits, pass `--allow-g1-credits` or confirm **Allow Antigravity to use G1 credits** in the Salon. The setting resets after each request and leaves API-key filtering and global settings unchanged. The legacy ConversationService path cannot convey the protection and is unavailable by default. Saved logins, host apps and account billing remain outside Symposion's control.
- For read-only Claude Code research, `--allow-claude-web` or **Allow Claude web research** in the Salon requests WebSearch and WebFetch in `dontAsk` mode. It denies Bash, Edit, Write and NotebookEdit. Shell network permissions, API keys and settings files stay unchanged. External services may receive queries and URLs. Keep private information out. Managed policies, client settings, regional limits and site restrictions can still prevent retrieval.

## Optional Salon

Start `node bin/symposion.mjs open` for the local interface. Under **Invite a guest → More options**, opening the model picker or switching clients reads the catalog. **Refresh models** bypasses the short memory cache. **Default** lets the client choose. **Enter model ID** accepts unlisted models. Listing sends no prompt and cannot verify entitlement or quota.

- Antigravity uses `agy models` and preserves effort-specific slugs.
- Codex uses app-server `model/list`. The list may be cached or bundled.
- Claude Code can use the optional Agent SDK's `supportedModels()` with the installed CLI and empty streaming input. For dynamic listing, run `npm install --no-save --package-lock=false --omit=optional @anthropic-ai/claude-agent-sdk` from the project. Otherwise the picker shows unverified aliases. Fable may consume Anthropic usage credits in headless mode.
- Community clients offer default or manual IDs unless they provide a catalog.

Discovery does not retrieve OAuth tokens or enable API keys or G1 credits. The Salon renders a local Markdown subset with tables, headings, lists, quotes, code and HTTP(S) links. Wide tables scroll within messages. Raw HTML appears as text and remote images are never fetched by the renderer. Exports preserve the underlying record.

## Try a new version alongside an older one

Extract into a separate directory and run `node bin/symposion.mjs open --port 4322 --home .trial`. Select no guests to avoid model calls. Client discovery can still run version, login and quota queries.

Back up the original store and avoid simultaneous writers from different releases. Omit `--home .trial` or specify the original path to see existing rooms. v0.2 rooms need no migration. A recorded non-blind delivery watermark can be reused. Otherwise the first resume may resend context to avoid skipping messages.

Existing MCP hosts keep using the previous copy until reconfigured. Place the new source in a permanent location, preview setup, apply the desired changes and restart the host. New Codex setup leaves launch tools subject to host approval. Existing policies can differ.

## Offline verification

```sh
node --test test/*.test.mjs
node scripts/replay-folio.mjs examples/BANQUET.md
```

The replay script reads Markdown without executing it. It sums visible usage labels and simulates same-handle follow-ups. Historical ledger snapshots, client internals and exact delivery receipts are unavailable. Compare only simulated prompt bytes. This cannot establish performance, quality or credit savings. The older `bench-delta-vs-full` script uses live clients and can consume quota.
