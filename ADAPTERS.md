# Invite an agent · 邀请 Agent

## DeepSeek Harness (DSH) guest · 邀请 DSH

在 macOS 或 Linux 上安装官方 npm 包 `@deepseek-ai/dsh`，确保启动会饮的进程能在 PATH 中找到 `dsh`。已运行的 MCP 服务需要重启。在项目根目录运行以下命令，先查看可用客户端，再预览一次提问。

On macOS or Linux, put the official `@deepseek-ai/dsh` npm command on PATH and restart any running MCP server. From the package root, list the adapters and preview a question for DSH and Claude Code.

```sh
node bin/symposion.mjs adapters
node bin/symposion.mjs ask --workspace examples --guests dsh,claude --goal "In retry.mjs, could retrying a request after a lost reply charge twice?" --json
```

**看到名字，说明找到了程序。** 真正提问前，请确认 [DSH 无界面模式](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.zh.md#credentials)能用。它默认不沿用桌面登录。会饮不转交终端里的 API 密钥，DSH 自己仍会读取工作目录或 `$DSH_HOME` 下的 `.env`，可能产生费用。确认后给上面的 `ask` 加 `--run`。

**Detection leaves authentication unchecked.** The [headless profile](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md#credentials) normally uses separate credentials. Symposion filters inherited API keys. DSH itself can load a workspace or `$DSH_HOME` `.env` and incur charges. Use a trusted workspace. Add `--run` only after checking both clients. DSH chooses the model, gets read-only access with approvals disabled and can resume in the same workspace. Tested with DSH 0.3.0-rc.4 on Node 24.22.3 using a local simulated provider.

## Other agents · 其他 Agent

能用命令行或 MCP 的 Agent 可以直接[向会饮提问](./USAGE.md#agent-cli)。要让会饮邀请它回答，放一个支持下文 JSON 格式的可信可执行文件到 `~/.symposion/guests/`。文件名就是席位名，比如 `critic`。普通聊天程序需要适配。新启动的 CLI 会自动发现，已运行的 MCP 服务需要重启。

Agents can [call Symposion](./USAGE.md#agent-cli) through the CLI or MCP. To accept invitations, install a trusted executable that speaks the JSON protocol below in `~/.symposion/guests/`. Its filename is the ID. Restart long-running hosts. Project directories and `--home` never supply executables.

On macOS and Linux, use a lowercase ID starting with a letter, up to 40 letters, digits or hyphens. Use regular files owned by you. Keep the directories and programs writable only by you. Symlinks and conflicting names are ignored. For fixed arguments or other platforms, use the explicit registration below.

## Try a guest offline · 离线试跑

This example installs a guest in a temporary home. The first question previews the request. The second runs the example without calling a model.

在解压目录里试一次。示例装进临时目录，只在括号内生效。先预览，再让它回一句话，不调用模型。

```sh
(
  set -eu
  export HOME="$(mktemp -d)"
  export SYMPOSION_HOME="$HOME/rooms-demo"
  unset SYMPOSION_AGENTS
  mkdir -p "$HOME/.symposion/guests"
  install -m 700 examples/guest.mjs "$HOME/.symposion/guests/critic"
  node bin/symposion.mjs ask --guests critic --goal "Can you hear me?" --json
  node bin/symposion.mjs ask --guests critic --goal "Can you hear me?" --json --run
)
```

## Connect a guest · 接入自己的程序

Set `SYMPOSION_AGENTS` in the process that starts the CLI or stdio MCP server. Restart long-running hosts. Use the absolute path to a trusted executable, followed by fixed arguments. Use absolute paths for scripts too, since the child runs in the room’s workspace.

把下面的 JSON 设为启动会饮时的环境变量 `SYMPOSION_AGENTS`。将路径换成自己的绝对路径，重启已运行的 MCP 服务。配置好后，`research` 就能像 `codex` 一样出现在 `--guests` 里。

```json
{"research":["/opt/agents/research"],"critic":["/usr/bin/python3","/opt/agents/critic.py"]}
```

Use a unique lowercase ID beginning with a letter, at most 40 letters, digits or hyphens. `describe --json` reports adapters, their `enabled` status and `guestProtocol`. In full MCP mode, inspect the `runtime` field of `symposion_summon` via `tools/list`.

For a peer that accepts [v1 tasks](./protocol/README.md), register `{"demo":{"v":1,"command":["/absolute/path/to/node","/absolute/path/to/protocol/peer.mjs"]}}` instead. Use it with a [v1 team plan](./protocol/MCP.md) and omit the model ID. The following request and response format applies to guests registered with a command array or a personal executable.

| Channel | JSON over UTF-8 |
| --- | --- |
| stdin | One request per process. `schemaVersion` is `1`, `access` is `"read"`. Send `prompt` to your agent. `handle` identifies the seat. `model` and `effort` may be null. `schema` describes a structured answer. |
| stdout | Exit successfully with one object, e.g. `{"status":"complete","text":"Retry A after a lost reply. The ledger should record A once and still accept B."}`. For a structured answer, serialize the object matching `schema` into the `text` string. Optional fields include `model` and per-turn `usage`. |
| Errors | Return `{"status":"quota"}` to pause, or `{"status":"failed"}` on failure. Keep logs on stderr. Extra stdout, incomplete JSON, blank answers and nonzero exits cannot publish a reply. |

程序每轮启动一次，从标准输入读 JSON，把 `prompt` 交给自己的 Agent。标准输出只写一个 JSON 对象，例如 `{"status":"complete","text":"请求 A 的回复丢失后重试，账本应只记一次 A，另一个请求 B 仍应入账。"}`。日志写到标准错误。追问由会饮附上这次允许看到的上下文。

The host selects commands. Rooms and model replies can only name configured guests. The launcher runs without a shell, filters inherited variables and limits time and output. This protocol is stateless. No native session is resumed. Use a smaller room if the visible transcript exceeds 200 messages.

**Trust the executable before registering it.** Read access is a protocol request. The program still runs with your local permissions, can use its saved login and may send data to a provider. Keep secrets out of command arguments and configuration.

**只登记可信程序。** 只读是双方的约定，程序仍拥有本机进程权限，也可能使用已登录的账号和额度。请勿把密钥写进启动参数或配置。

## Custom CLI adapters

If a CLI needs its own output parser or native session resumption, a reviewed JavaScript adapter can translate its protocol. The rest of this guide covers that path.

## Try a complete turn offline

From the extracted package directory, use Node.js 22.13+ or Node 24. No install or provider login is required. In a macOS or Linux shell, run the following group. Only this subshell opts in to the example. Its room is created under a fresh temporary directory.

```sh
(
  set -eu
  export SYMPOSION_ADAPTERS=echo
  demo=$(mktemp -d)
  cli() { node bin/symposion.mjs "$@" --home "$demo"; }
  cli adapters
  cli host sample --goal "Check the handoff."
  cli summon sample --runtime echo --dry-run
  cli summon sample --runtime echo
  cli post sample --message "One new question"
  cli summon sample --runtime echo --compact
  cli usage sample --json
)
```

The second turn prints `delta_resumed` and the same thread ID. Echo simulates the session protocol and counts the input bytes. It performs no inference, stores no model memory and reports no token estimate.

## Add a read-only adapter

1. Copy [the example adapter](./examples/echo/adapter.mjs) to `examples/myagent/adapter.mjs`. Rename its export and ID to `myagent`. Choose a unique lowercase identifier, a vendor name and a provider label. Label a multi-provider client by the route you can establish. Leave the actual billing source unverified if you cannot establish it.
2. Replace the example command with the trusted executable. Return an argv array from `args()`. Use the client's documented noninteractive read-only options. Accept the prompt on stdin. Keep credentials, user text, model choices and session IDs out of shell fragments. Implement `parse()` with the client's own terminal events.
3. In [the registration file](./src/adapters/community.mjs), add a static import and include your export in the array.

```js
import { echo } from "../../examples/echo/adapter.mjs";
import { myagent } from "../../examples/myagent/adapter.mjs";

export const community = [echo, myagent];
```

4. Write `examples/myagent/fixtures.json` using the [example fixture](./examples/echo/fixtures.json) as a guide. From a source checkout, run `npm run test:adapters` and `npm test`. The shared suite discovers every registered specification, including disabled ones. It replaces the process launcher with a function that feeds the fake stdout to your parser. Integration tests run only local examples and offline fixtures.
5. To preview a reviewed adapter, set `SYMPOSION_ADAPTERS=myagent` in the process launching the CLI or MCP server, then restart it. Multiple IDs use commas. Run `node bin/symposion.mjs adapters --json` to inspect registration. Enabled means allowed to run. It does not check installation, login or quota. Native discovery remains separate.

For an existing room, preview `summon`, `blind` or `relay` with `--dry-run`. Omitting this flag launches clients. In [stdio MCP](./USAGE.md#stdio-mcp), use `dry_run: true` to preview an invitation in either profile.

## Interface

| Field | Contract |
|---|---|
| id, vendor, provider | Unique runtime ID, vendor tag and display name |
| command | Fixed executable string. Use an absolute path if executable search is ambiguous |
| resume | True only for clients that support continuing a specific session |
| args({ sessionId, model, effort, schemaFile }) | Return string arguments. A null session starts fresh. Pass optional client options only when supported |
| parse(stdout) | Synchronous, side-effect-free decoder for one complete stdout stream |

Return one of these objects.

```js
{ status: "complete", text: "Hello", sessionId: "s1", model: "demo" }
{ status: "quota", resetAt: "2030-01-01T12:00:00Z" }
{ status: "failed" }
```

Use a nonempty string for `text`. A JSON string matching the [response schema](./src/adapters/index.mjs) also carries objections, handoffs and decisions. Never return partial text as a completed turn. Reject a stream with an error event even when it contains a plausible answer. With resume enabled, return the actual session ID on every success. A changed ID during a resumed call fails the turn. With resume disabled, no session is retained. Rooms longer than 200 messages require a smaller handoff or a resumable client.

When telemetry is available, include `usage: { inputTokens, cachedInputTokens, outputTokens }` and `usageScope` (`turn_delta` or `thread_cumulative`). All values are nonnegative integers. Input includes cached reads and cache writes. Use cumulative counters only with a stable session ID. Omit usage when unknown. Never convert token counts to subscription credits.

## Fixture checklist

| Key | Required simulated stdout |
|---|---|
| success | A successful reply with text Hello and, for resumable clients, thread s1 |
| partial | Progress without a terminal event |
| failed | A terminal failure, ideally including plausible draft text |
| quota | A structured usage-limit error, decoded as quota |
| resumeArg | For resumable clients, a distinct flag such as --resume with s1 as a separate argument |

Submit sanitized examples only. In your pull request, identify the tested client version and OS, the official interface, evidence for read-only behavior, login and billing assumptions, and which runs were simulated. Leave live status unverified if nobody has tried the real client. A maintainer without a subscription can review the protocol and run the offline suite.

## Trust and limitations

The static imports run at process startup, including for disabled adapters. Review source before adding it. Opt-in controls calls. JavaScript modules and client binaries run with local permissions. No room can supply an executable path through the runtime selector. The common launcher uses no shell, passes a small environment allowlist, bounds output and enforces a timeout. These controls do not sandbox a binary or override saved client credentials. Real calls can consume quota and send data to a provider. Never put secrets in fixtures, model names, handles or failure messages.
