# Connect a CLI to Symposion

A community adapter is a small, reviewed JavaScript module. It translates one command and its final answer. Symposion supplies the prompt, handles the room and keeps the delivery receipt. Contributions use the existing Node runtime and test runner.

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

4. Write `examples/myagent/fixtures.json` using the [example fixture](./examples/echo/fixtures.json) as a guide. Run `npm run test:adapters` and `npm test`. The shared suite discovers every registered specification, including disabled ones. It replaces the process launcher with a function that feeds the fake stdout to your parser. Only the bundled local example runs an actual child CLI during integration tests.
5. To preview a reviewed adapter, set `SYMPOSION_ADAPTERS=myagent` in the process launching the CLI, local UI or MCP server, then restart it. Multiple IDs use commas. Run `node bin/symposion.mjs adapters --json` to inspect registration. Enabled means allowed to run. It does not check installation, login or quota. Native discovery remains separate.

In a room, use **Invite** or **Blind review**. In the terminal, use `summon`, `blind` or `relay`. The MCP server advertises enabled runtimes in `symposion_summon`. The default home picker stays focused on native clients.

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
