# Symposion / 会饮 · CLI and MCP reference

Use Node.js 22.13 or newer. Run the examples from the package root, or replace `node bin/symposion.mjs` with `symposion` when the executable is on PATH. Running the CLI with no arguments prints help. Use `describe --json` to inspect commands and guest adapters without starting a client.

[Local chat](#local-chat) · [Team MCP](#one-chat-team-work) · [Agent CLI](#agent-cli) · [Offline Echo](#offline-echo-walkthrough) · [Existing rooms](#work-in-an-existing-room) · [MCP](#stdio-mcp) · [Quota](#usage-and-quota) · [Upgrades](#try-a-new-version-alongside-an-older-one)

## Local chat

Run `chat` for an interactive Chinese-language session, or supply text for a single request. Use `--json` only with a single request. These examples inspect local state without launching a model.

```sh
node bin/symposion.mjs chat '/帮助' --workspace .
node bin/symposion.mjs chat '/继续' --workspace . --json
node bin/symposion.mjs wake --workspace .
```

The [chat commands](./protocol/CHAT.md) are also available through `symposion_auto` with `{"workspace":"/project","goal":"resume","chat":{"text":"/继续"}}`. For a new question, select a client with `--guest codex` and optional files with `--files a,b`. Use `--dir DATASET` for a registered local method. Review the preview before authorizing one model call with `/确认 REV`. Use `/继续` to recover the answer without relaunching. [Named handoffs](./protocol/RELAY.md) use a separate `/派发 NAME REV` authorization.

Use `wake [NAME] --workspace DIR` to recover [work memory](./protocol/WORK-MEMORY.md). It reads local progress without dispatching a guest. Reuse the same store and workspace across sessions.

## Adaptive work

Use [lab and replay](./protocol/LAB.md) to qualify local methods and repeat computations. Use `meter --session FILE` for an explicit Codex host receipt. Only select sessions and rooms with disjoint usage. [Source slices](./protocol/SLICES.md) and [empirical review exits](./protocol/REVIEW-POLICY.md) are available through auto.

For [compact MCP and incremental reviews](./protocol/INCREMENTAL.md) use `node bin/symposion.mjs mcp --compact`. `setup --compact` previews this profile. `config-snippets --compact` shows the launch arguments. The full mode below remains available without the flag.

Use [symposion_auto](./protocol/ADAPTIVE.md) for a single goal. It adds local JSON checks, guest ranking, conditional review, measured feedback and reuse. Use the team tools below to preassign separate deliverables.

## One chat, team work

The person talks to one assistant. That assistant is the **host**. It can be Codex, Claude or Antigravity. It plans the work, takes assignments from peers, verifies the deliverables and returns one answer. The optional MCP prompt `symposion_work` takes a goal and workspace.

For checkable tasks use the [v1 MCP workflow](./protocol/MCP.md). It adds literal goal coverage, conditional reviews, portable JSONL peers, incremental peer summaries and evidence bound to the result revision. Plans without `spec` keep the workflow below.

Suppose the [in-memory ledger](./examples/retry.mjs) records request A but the reply gets lost. Could retrying A charge someone twice? Send A, retry A, then send a separate request B. With the request ID check enabled, the ledger should contain exactly `["A","B"]`. The product owner still decides how long to make a customer wait before showing a pending status. The [sample discussion](./examples/BANQUET.md) tracks both questions.

To preview the work from a Codex host, pass this request to `symposion_team`. Replace the workspace with the absolute path to your `examples` directory.

```json
{
  "room_id": "retry-fix",
  "workspace": "/absolute/path/to/Symposion/examples",
  "goal": "Fix the in-memory ledger so retrying the same request records one charge and a different request still succeeds. Use only the local simulation.",
  "tasks": [
    {"id":"retry.mjs","guest":"claude","task":"Return the corrected module. Preserve the ledger API and check request IDs by default. Ask for one verification.","files":["retry.mjs"],"inlineFiles":true,"delegateTo":"verify"},
    {"id":"retry.test.mjs","guest":"antigravity","task":"Write a node:test regression for a lost reply to A, a retry of A and a separate request B. Ask for one verification.","files":["retry.mjs"],"inlineFiles":true,"delegateTo":"verify"},
    {"id":"baseline","guest":"host","task":"Reproduce the failure locally and record entries() after A, A, B.","files":["retry.mjs"]},
    {"id":"verify","guest":"host","needs":["baseline","retry.mjs","retry.test.mjs"],"task":"Inspect the fix and tests. Test both versions and report the recorded request IDs."}
  ],
  "max_calls": 3,
  "wait_ms": 0
}
```

1. Check the plan locally. The default is preview. Only set `run: true` when the team, workspace, data sharing and provider quota are authorized. Specify a stable room ID to guard against duplicate requests.
2. With `wait_ms: 0`, the host can reproduce the bug while two guests work. A running snapshot may already have an `inbox`. Match its input IDs to `tasks` for summaries and paths. Complete ready tasks in this conversation. Use the original connection to submit host work while other branches run. A reconnected host can read results immediately and submit once the worker releases the lease. Send a result via `symposion_continue` with `room_id`, `run: true` and `answers`. Each answer contains `id`, a concise `summary` (up to 240 characters), and a nonempty `body` (up to 1 MiB). If the task has `delegateTo`, include one `request` of 1–399 characters. A peer cannot add clients, grant access or change the graph.
3. To read progress, use `symposion_continue` with just `room_id` and optionally `wait_ms: 20000`. A positive wait of up to 30000 ms avoids busy polling. The initial response waits up to 10 seconds by default after launch. A running stdio job lives in a detached local worker. It publishes the replies and advances authorized branches even after disconnect. Status reads on a live job return immediately by default. When the host is needed, process the `inbox` rather than asking the user to relay. If the wait expires while the job is still running, read the same room again. For example, `{"room_id":"retry-fix","wait_ms":20000}` waits up to 20 seconds without restarting the job or extending its execution deadline. A host must still verify deliveries.
4. To retrieve only one result, call `symposion_continue` with `{"room_id":"retry-fix","read_task":"retry.mjs"}`. Use `offset: nextOffset` for another chunk of up to 4096 Unicode characters. This read never launches a client. Check the content before using it, especially code and commands.
5. Finish every requested deliverable. A `complete` status means all replies were recorded. Verification still belongs to the host. Preserve disagreements and report incomplete work honestly. The room's `BANQUET.md` contains the record, and `artifacts/team/` contains separate deliverables. The orchestrator does not apply patches to the project or run model-generated code.

### Task contract

- A plan holds 1–32 tasks. Each `id` is a unique filename of up to 64 ASCII letters, digits, dots, underscores and hyphens, starting with a letter or digit. Names without a dot gain `.md`. A `guest` is an enabled runtime or `handle:runtime[:model]`. Reserve `host` for the calling conversation. The same handle runs sequentially.
- Use `needs` to name immediate dependencies. Tasks start as soon as prerequisites succeed and a slot opens. `delegateTo` names one direct successor that lists the sender in `needs`. That successor alone receives the sender's concrete request in its task input. Ordinary messages, unrelated branches, older sessions and precedents stay out of task prompts. Shared files are still accessible to the clients.
- `context` defaults to `auto`. A direct output up to 1024 UTF-8 bytes can be sent in full. Larger results use a summary and path. If needed, auto retries prompt construction with summaries before making any call. Use `summary` for concise references or `full` to require the entire direct input. A guest may be unable to open a path outside its workspace. Use `full` for exact code or data dependencies. Over-budget required inputs fail explicitly.
- `files` lists relative input paths within the workspace. They are hashed and checked on resume, before dispatch and at publication. Paths guide clients and do not enforce filesystem isolation. `inlineFiles: true` sends those UTF-8 files in the task prompt to skip separate reads. Only enable it for approved, non-sensitive text, up to 16 KiB total per task and within the prompt limit. Common secrets are scrubbed but detection is incomplete.
- Each client starts fresh in read mode. Claude team calls narrow built-in tools to Read, Glob and Grep and omit external MCP servers and slash commands. Codex team calls use ephemeral mode with subagents and web search disabled. Antigravity keeps its sandbox and the no-G1-credit request. No automatic fallback or change to launch approval settings occurs. External JSON guests must return the requested JSON object as the text of their terminal event.
- Default concurrency is 3, maximum 8. Each client has an adaptive execution time of 90–1200 seconds, shown as deadline.ms in the preview. A fixed timeout_seconds overrides it. The shared call cap defaults to twice the number of client tasks, allowing room for explicit retries. Each dispatch attempts any given task at most once. Set `max_calls` to the number of client tasks for no extra calls. The default `max_prompt_bytes` is 16384 per prompt and `max_total_bytes` is 65536 cumulatively, including failed dispatch attempts. An inbox also checks its inputs against the per-prompt cap. Preview measures the base prompts and a minimum with handoff framing. Actual sizes depend on peer results. These limits cover composed prompts, excluding provider context, tool activity, output and the host chat.
- `stats.calls` and `promptBytes` refer to the current run. `totalCalls` and `totalPromptBytes` include earlier attempts. Token figures sum published client receipts across this plan. Inspect `meteredCalls` before comparing `fresh`, `cached` and `output`. A host answer is not a new client call. The provider's credit charge is unknown.

### Continuation and CLI

A failed task blocks its descendants. Independent tasks keep running. Inspect the incomplete room and its usage. After a quota reset, clear the pause with `symposion_resume`. A manual plan can retry eligible failures within its original limits via `symposion_continue` with the same room ID and `run: true`. Timed-out tasks stay stopped. Check usage before explicitly starting a fresh plan. Automatic plans never retry failed branches. A continuation that submits answers skips previously failed client tasks. Published results are reused. An unacknowledged call may have consumed quota. If declared sources, the plan or the deliverables changed, review them before starting another room. Clients and the room store run locally. There is no always-on service.

The CLI uses the same engine. The [three-client example](./examples/team.json) previews three separate assignments and returns acceptance work to the host on execution. CLI plan limits use `maxCalls`, `maxPromptBytes`, `maxTotalBytes` and `concurrency`. The CLI timeout uses `--timeout`. The MCP timeout uses `timeout_seconds`. Use MCP for plans with `spec` or conditional reviewers.

```sh
node bin/symposion.mjs team --workspace examples --plan examples/team.json --id retry-team --json
node bin/symposion.mjs team --help
```

Add `--run` to the preview to dispatch. Continue with `team --resume --id retry-team` and optional `--answers answers.json`. Include `--run` to save and continue. A CLI run exits 0 on completion, 1 for unfinished work including a host inbox, and 2 on request error. Previews exit 0 for valid requests.


## Agent CLI

```sh
node bin/symposion.mjs --version --json
node bin/symposion.mjs describe --json
node bin/symposion.mjs ask --help
printf '%s\n' 'In retry.mjs, could retrying A after a lost reply charge twice? Show a minimal in-memory test that also checks a separate request B.' | \
  node bin/symposion.mjs ask --goal - --guests codex,critic:claude \
    --id retry-review --workspace examples --max-prompt-bytes 16000 --timeout 180 --json
```

These commands launch no clients and create no rooms. `--version --json` reports `name` and `version`. `describe` returns JSON with those fields plus `schemaVersion`, `adapters` and `commands`. Inspect `commands.ask` for options, defaults, effects, output fields and exit codes. An enabled adapter may still lack an executable, login, model access or quota.

Use an enabled ID from `adapters` in `--guests` or MCP’s `runtime` field. IDs marked `wireVersion: 1` require a [v1 MCP team plan](./protocol/MCP.md). On macOS and Linux, Symposion detects the npm command for DeepSeek Harness (`dsh`) on PATH. It uses DSH’s headless profile with read-only permissions and no approval prompts. The profile selects the model. Check headless credentials and billing first. [Other guests](./ADAPTERS.md) can use the JSON protocol in `guestProtocol` through a personal executable or `SYMPOSION_AGENTS`.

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
node bin/symposion.mjs read retry-review --json
node bin/symposion.mjs usage retry-review --json
node bin/symposion.mjs summon retry-review --runtime claude --as critic --compact \
  --instruction "Which test would catch a fix that also blocks a separate request B?" --dry-run --json
```

Remove `--dry-run` for one authorized follow-up. If a client paused on quota, wait for a reset and clear that pause with `node bin/symposion.mjs resume retry-review --as critic`. This preserves the cursor and thread without submitting another request. To retry only a missing independent answer, preview `summon` with `--blind --dry-run` first.

## Offline Echo walkthrough

This POSIX shell example uses a fresh temporary store. Echo simulates two guests, with no provider calls or model inference. The second `ask` saves their simulated replies. The final `summon` previews a follow-up.

```sh
(
  set -eu
  unset SYMPOSION_AGENTS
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

See [Community adapters](./ADAPTERS.md) for the Echo protocol and offline fixtures. For a scripted review, run `node examples/demo.mjs`. The demo checks the in-memory ledger with real assertions. It sends no payment requests and makes no model calls.

## Work in an existing room

Use `host` when you need to pin material before the first review. These commands create a local room, pin a source file and preview three ways to invite clients.

```sh
node bin/symposion.mjs host trial --goal "Could retrying a request after a lost reply charge twice in this in-memory ledger?" --home .trial
node bin/symposion.mjs pin trial examples/retry.mjs --home .trial
node bin/symposion.mjs blind trial --guests codex,claude --dry-run --home .trial --json
node bin/symposion.mjs summon trial --runtime claude --compact --dry-run --home .trial --json
node bin/symposion.mjs relay trial --between codex,claude --turns 2 --directed --dry-run --home .trial --json
```

**`blind`, `summon` and `relay` launch clients by default.** Keep `--dry-run` for previews. Remove it only from the specific command approved for live use. These commands have their own response formats and exit behavior. Check for `paused_quota` even on exit 0.

- `blind` starts fresh, read-only sessions with the goal, pins and directive. Replies stay private until every call has returned, paused or failed. Check both `results` and `errors`. Starting another blind round keeps the old record available to people and excludes earlier turns from model follow-ups.
- In `review` and `debate`, each opening guest critiques the same set of replies. The next pass starts when a guest speaks again. Use `freeform`, `handoff` or `relay --directed` for immediate responses. Directed relays stop on missing, self, human and outside handoffs.
- `summon` can resume a guest's native session. Manual reads have a separate cursor. A room can run ordinary read turns for different handles concurrently. A blind round or an edit needs the room to itself. Other rooms remain available.
- Follow-ups can recall decisions saved in the same workspace only when an explicit tag matches the goal or a pin label. Untagged decisions stay in the archive. Add `--no-precedents` to skip that lookup. This cannot erase prior conversation from a running client.
- If a pinned file changes, inspect it and repeat `pin` before continuing. `summon` and `relay` default to read access. Explicit `--access edit` can change files with supported clients. Blind turns require read access. Use a separate working copy for a truly independent experiment. Clients that share a directory can read the same files.
- `--max-prompt-bytes N` limits each composed prompt, excluding CLI overhead, tool calls, provider context and output. Blind rounds check all guests against this cap first. Relays can reach the cap after earlier turns have finished. Antigravity also enforces a 100 KiB prompt limit.
- `--compact` on `summon` or `relay` references repeated bodies while preserving speakers, sequence, revisions and resolutions. On resume it can shorten instructions and omit an unchanged ledger or precedent list when delivery receipts match. Changed pin lists are sent again. No model summarizes the content. If native context was lost, use `summon --no-resume`.

## DeepSeek Harness Web

在 DSH Web 里用会饮，运行下面的安装命令，再重启 DSH Web。已配置同名 `symposion` MCP 服务时，请勿重复安装。

To use Symposion in DSH Web, run the install command and restart DSH Web. Skip this step if you already have an MCP server named `symposion`.

```sh
dsh plugin --profile web add symposion
```

试着说「用会饮邀请 Claude 和 Codex 一起评审这个项目。先给我看邀请名单和工作目录，等我确认再发。」

Try “Invite Claude and Codex to review this project with Symposion. Show me the guests and workspace first, then wait for my approval.”

插件按需加载工具，单人邀请和盲评默认先预览。实际调用可能向服务商发送项目内容并消耗额度。卸载插件后，本地讨论记录仍会保留。

The plugin loads tools on demand. `symposion_summon` and `symposion_blind_round` preview by default. Passing `dry_run: false` can send project content to providers and use quota. Removing the plugin leaves local discussions intact.

```sh
dsh plugin --profile web remove symposion
```

## Stdio MCP

Use `mcp` for the full set of named tools or `mcp --compact` for [three tools with on-demand schemas](./protocol/INCREMENTAL.md). Choose the matching profile when you generate configuration or run setup.

```sh
node bin/symposion.mjs config-snippets --json
node bin/symposion.mjs setup --client claude-desktop
```

The first command prints host configuration with absolute Node, script and store paths. The second previews configuration changes and can run client version and login checks. To write the reviewed changes, repeat the setup command with `--apply` and restart the host. Setup backs up changed files. `--client` accepts `codex`, `antigravity`, `claude-desktop` or `claude-code`. The last writes a project `.mcp.json` and must be selected explicitly. Preview removal with `uninstall --client claude-desktop` and add `--apply` to remove the entry, keeping room history.

Your MCP host starts `node bin/symposion.mjs mcp` with an optional `--home DIR`. Stdout carries protocol messages. Diagnostics go to stderr. After initialization, use `tools/list` for schemas. In full mode, `symposion_summon` and `symposion_blind_round` **launch guests by default**. To make these tools preview by default, set `SYMPOSION_MCP_PREVIEW=1` in the server environment before startup. In compact mode, `symposion_invite` always defaults to preview. In either profile, use `dry_run: true` for a preview and `dry_run: false` for an authorized launch.

Full-mode `setup --client codex --apply` also configures automatic approval for discovery and room operations, including posts, pins and conclusions. It leaves client launches subject to host policy. Compact setup adds no automatic approvals. See the [exact list](./src/setup.mjs) before applying.

### Room operations in full mode

1. Create a room with `symposion_create_room` or find one with `symposion_list_rooms`. Set an absolute `workspace` when creating a room.
2. A peer can `symposion_join`, inspect a `symposion_pin` via `symposion_read_pin`, then use `symposion_post` with `blind_round: true` before reading peers.
3. Preview `symposion_blind_round` for an existing room in the same store. Check the workspace, providers and guest handles before launch.

```json
{"room_id":"retry-review","guests":["codex","critic:claude"],"dry_run":true,"max_prompt_bytes":16000}
```

Use `symposion_summon` for one follow-up. It also accepts `compact` and `blind_round`. It requests read access by default. Explicit `access: "edit"` permits edits on supported non-blind turns. Check `symposion_read` for replies and `symposion_status` for usage, objections and decisions. See [agent instructions](./skill/SKILL.md) for revisions and conclusions.

## Usage and quota

| Route | Client and access |
| --- | --- |
| `codex` | OpenAI Codex CLI with an active login |
| `claude` | Claude Code CLI with an active login. Claude Desktop joins separately via MCP. |
| `antigravity` or `agy` | Google Antigravity CLI with a Google account. Check the default model and applicable quota. |

A known Claude model, handle or resumed Claude thread on Antigravity uses Google quota. To authorize this route, pass `--allow-claude-via-google` on a CLI room command. This switch alone keeps the no-overage request enabled. Detection relies on names and can miss aliases, default models and provider changes. Specify a model when it matters and use a new handle when changing clients.

`usage <room> --json` groups published turns by route, handle and reported model. The JSON includes timestamps and receipts without message bodies. Fresh input includes reported Claude cache creation. Cache reads are separate. Outputs exclude separate thinking counters. Client conventions vary. Counter resets, missing usage and partial Antigravity telemetry can leave turns unmeasured. A turn can involve several inference requests.

Each room stores launch metadata in `attempts.jsonl` without prompt text. Published messages complete matching attempts. Check `unpublished` for missing results. A started attempt may still be running or have crashed. Some attempts fail before launch. Failed, paused, external or interrupted calls may incur costs. Totals exclude external host turns and unmetered peer posts. Actual credit debits remain unknown.

### Per-invocation permissions

The following CLI switches apply to `summon`, `blind` and `relay`, including all relevant turns of a bounded invocation. Keep them off unless the user explicitly authorizes that effect. MCP launch tools cannot opt in.

- The child environment strips known API keys and provider overrides by default. For native clients, `--allow-api-fallback` relaxes this filtering and can incur charges. Community adapters keep their environment allowlist.
- Antigravity requests `useG1Credits=false` by default. To allow G1 credits, pass `--allow-g1-credits`. The setting resets after each request and leaves API-key filtering and global settings unchanged. The legacy ConversationService path cannot convey the protection and is unavailable by default. Saved logins, host apps and account billing remain outside Symposion's control.
- For read-only Claude Code research, `--allow-claude-web` requests WebSearch and WebFetch in `dontAsk` mode. It denies Bash, Edit, Write and NotebookEdit. Shell network permissions, API keys and settings files stay unchanged. External services may receive queries and URLs. Keep private information out. Managed policies, client settings, regional limits and site restrictions can still prevent retrieval.

## Try a new version alongside an older one

Extract into a separate directory and run `node bin/symposion.mjs rooms --home .trial --json`. This reads an isolated store without launching clients. To test a full exchange offline, use the [Echo walkthrough](#offline-echo-walkthrough).

Back up the original store and avoid simultaneous writers from different releases. Omit `--home .trial` or specify the original path to see existing rooms. v0.2 rooms need no migration. A recorded non-blind delivery watermark can be reused. Otherwise the first resume may resend context to avoid skipping messages.

Existing MCP hosts keep using the previous copy until reconfigured. Place the new source in a permanent location, preview setup, apply the desired changes and restart the host. New Codex setup leaves launch tools subject to host approval. Existing policies can differ.

## Offline verification

```sh
node examples/demo.mjs
node scripts/replay-folio.mjs examples/BANQUET.md
```

The replay script reads Markdown without executing it. It sums visible usage labels and simulates same-handle follow-ups. Historical ledger snapshots, client internals and exact delivery receipts are unavailable. Compare only simulated prompt bytes. This cannot establish performance, quality or credit savings.

From a source checkout, run `node --test test/*.test.mjs` for the offline test suite. The separate `bench-delta-vs-full` script uses live clients and can consume quota.
