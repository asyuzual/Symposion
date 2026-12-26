# 会饮自适应调度 · Adaptive dispatch

Use `symposion_auto` for one goal. The host chooses the allowed pool and supplies a concrete acceptance check. No planner model is launched. Keep `symposion_team` for a graph of different deliverables, handoffs and several independent acceptance criteria. Its v1 plans can opt into `lean: true` explicitly.

See [incremental reviews and compact tools](INCREMENTAL.md) for `items` and `base`. For a bounded cost matrix, [allocate](ALLOCATION.md) compares assignments and scenarios locally.

See [local methods, host accounting and break-even](LAB.md), [scoped context](SLICES.md) and [evidence for exiting review](REVIEW-POLICY.md). For complex ballots the paired observations below supersede solo trust. A probe after three successful skips and any contract change can restore independent review.

## 直接核查 · Local checks

```json
{"workspace":"/absolute/project","goal":"检查订单数及总额","local":{"file":"batch.json","rules":[{"pointer":"/orders","op":"count","equals":12},{"pointer":"/orders","op":"sum","field":"/cents","equals":5360},{"pointer":"/orders","op":"unique","field":"/id","equals":true}]}}
```

`local` is immediate and read only. It never calls a model or creates a room. Supply 1–24 predicates on a UTF-8 JSON file under the workspace, at most 1 MiB. No op compares a scalar literally. Use JSON Pointer, with the empty string for the root. Count and unique work on arrays. Sum requires safe integers, including all intermediate sums. Use integer minor units for amounts. Results contain a digest, numbered observations and per-predicate verdicts. Missing or ill-typed input produces null and unresolved. A mismatched value is false. Invalid rules or malformed documents fail without fallback. The host checks whether these rules actually cover the request.

## 选择协作者 · Model routes

```json
{"workspace":"/absolute/project","goal":"检查接口两条兼容性断言","task":"按文件中的顺序判定两条断言。","files":["contract.txt"],"check":"每条都必须按原始约束判定。","votes":2,"pool":["claude","antigravity"],"max_calls":2}
```

Use clients the user authorized. Exclude the current assistant if it already owns the work. Each candidate must have a distinct handle and runtime. Up to 8 allowed candidates and 3 calls. Cold ties for complex or elevated Boolean tasks use the shorter default execution budget first. Remaining ties follow pool order. Use `handle:runtime:model` to pin a particular model. The caller chooses a pool of installed clients, not arbitrary executables.

1. A preview shows the chosen route, ranking and estimated cost. No pool or insufficient budget returns work to the host. An exact recent match can return a previous delivery. For changed external state use `fresh: true`.
2. Start the approved preview via `symposion_continue` with the returned room ID as `room_id`, `rev`, and `run: true`. Optional `wait_ms: 0` returns a snapshot. Read status with the room ID, or `read_task` for the original body. Automatic assignments include small declared files inline. The normal prompt cap is 16 KiB per call. Use a manual plan for larger files.
3. Omit `votes` for prose and creative work. The second client, when selected, critiques the first. For 1–128 ordered Boolean decisions use `votes`. Each body should contain a JSON object with a `verdicts` array of that length. Independent votes never receive previous answers. A tie or malformed response needs host resolution. At most one additional vote is sought. No recursive retry.
4. At `needs_review` verify the result independently. Return numbered proof via `symposion_continue` with the **result** revision. Optionally include `truth` from a separately tested reference for Boolean jobs, or `scores` from a measured rubric for open work. Neither model agreement nor a judge's vote qualifies as verified labels. Supply `resolve` for disagreement, an invalid ballot or a gap. An unresolved item cannot be treated as success.

```json
{"room_id":"ROOM","rev":"RESULT_REV","run":true,"proof":[{"n":1,"result":"pass","method":"Replay reference implementation","evidence":"Both predicates matched on the frozen fixture.","truth":[true,false]}]}
```

For open work, replace truth with e.g. `"scores":[{"id":"lead","passed":19,"total":20}]`. The host owns these measurements. The server validates shape, task membership, bounds, revisions and required evidence. It cannot infer whether an arbitrary external measurement is true.

## 策略边界 · Policy limits

- Routing is local and deterministic. The server groups code, data, writing and general work, keeping Boolean and open tasks separate. It looks at the most recent 96 handoff rooms in that workspace and uses up to 24 observations per guest. Repeated identical task observations are deduplicated. Missing counts are not zero cost. Failed auto attempts reduce reliability. History and reference answers are never appended to guest prompts. A new workspace starts cold.
- Each measured batch contributes at most one outcome to a smoothed score `(2 + sum(credit))/(3 + graded)`. Mean token and latency penalties use weights 0.05 per 15,000 tokens and 0.03 per 30 seconds, each capped at twice its weight. The higher-ranked member of a selected pair leads. Scores are heuristic estimates. When an application changes its default model, pin a new explicit model ID to avoid mixing observations.
- Keywords suggest elevated risk. Use `high_risk: true` whenever the host knows an error would be consequential. High risk requires room for two clients. Complex Boolean tasks require a calibrated pair to exit review when affordable. Complex open-ended tasks request extra review until the leading candidate has at least four graded batches and smoothed quality of 0.80 or higher. Complexity signals include six or more judgments, long text, multiple files and concurrency. Even routine tasks get review for a poor track record. Otherwise a reviewer may remain on standby for a reported gap or invalid ballot.
- `max_calls` is a hard maximum. `token_target` is a planning estimate with 15,000 tokens per unknown route. Counts already reported can stop later dispatch. The provider controls actual inference, tool context, caching and output. Simultaneous calls may already be in flight. A hard billing cap is unavailable.
- Verified unchanged work can be reused for 24 hours in the same workspace, keyed to goal, check, task, files, pool and limits. Unreviewed results stay pending. Changed or time-sensitive data, risky tasks and results requiring explicit resolutions are excluded from verified reuse. Use fresh for undeclared inputs. Matching active auto work can be observed across connections. Two hosts racing to start matching previews can receive the same winning room ID. Keep the returned ID. A failed route stops for inspection.
- Lean mode reduces optional tools on fresh read-only Claude and Codex team calls without changing user settings. Antigravity uses its existing guarded launch. A client can still load its own system instructions and tools. This is not a guarantee about billing or access control.

[Team protocol](MCP.md) · [Portable peers](README.md)

## 双人评审 · Pair selection

Policy 2 enumerates every affordable pair, at most 28 combinations. It can find two reviewers even when a higher-scoring solo client would exhaust the budget. When a feasible pair contains someone with at least four graded batches and quality ≥0.80, only pairs containing at least one such person compete. A high-risk request without a feasible pair returns to the host. Other jobs can still run singly with a constrained pool or budget.

For independent ballots the pair score is the sum of the individual scores minus 0.30 times the smoothed shared error rate. Only co-graded batches with matching goal, inputs, task, check and ordered reference answers are eligible. The shared error rate is the sum of the fractions both missed per batch divided by the number of common batches plus three. No common evidence gives zero penalty. This local heuristic can favor under-observed pairs. The quality gate and human review still matter. Historical answers and error vectors never enter client prompts. For prose, the second client critiques the first and no ballot penalty applies.

A third independent vote can resolve a split, malformed or missing ballot in a delivered reply. Two equal, valid ballots with a caveat go to the host with the original gap. A pass still requires explicit gap resolution. A failed client has no ballot and is never silently counted as a vote. Existing plans keep their original stop policy. The new thresholds and weights are engineering choices, without statistical guarantees.

## 后台执行和时限 · Waiting and execution

- After launch, `wait_ms` controls one MCP response. The range is 0–30,000 ms. Starts default to 10,000 ms and status reads default to 0. Worker startup, validation and transport can add latency. A response with `status: "running"` and `background: true` means execution continues. The stdio worker owns the native processes, scheduling and publication. Disconnecting the chat leaves those processes running.
- Keep the room ID returned by the start. A status read such as `{"room_id":"ROOM","wait_ms":20000}` on `symposion_continue` also works from another connection. While the worker holds the lease only the launching connection may submit host work. No one needs to poll for results to be saved. There is no unsolicited push into a chat. A host can inspect `voices_after` and read individual deliveries when ready. The worker exits once no more branches can run. Hosts still handle the inbox and proof.
- For each client the preview shows `deadline.ms`, `reason` and `samples`. Native startup and generation consume this time. A wait does not reset it. Declaring `timeout_seconds` on `symposion_team` or `symposion_auto` fixes the execution budget instead. The preview freezes limits into the plan revision. Older rooms retain their original limits.
- With no measurements, short judgments start at 90 seconds (Gemini 180), open tasks at 210 (Gemini 600). Code or data adds 30. Complexity and deep reasoning add 120 each (Gemini 180 each). These are configurable in [the estimator](../src/deadline.mjs). They are engineering defaults, without statistical guarantees.
- The estimator inspects at most 48 recent matching workspace rooms from 192 recent candidates. It takes the last 16 valid timings for the same runtime, configured model and output class. Latency uses matching starts and published receipts. A known execution timeout contributes a lower bound. Partial responses, interrupted attempts, generic failures and quota pauses supply no duration. After four successes without a timeout in this window, the starting estimate can shrink by 20%.
- Take the maximum of the adjusted starting estimate, twice observed P90 latency plus 30 seconds, and 1.5 times the largest observed timeout plus 30 seconds. Round up to 15 seconds and clamp to 90–1200 seconds. The allocation changes between plans. It does not extend a running job or spend tokens asking a model for progress.
- At the execution limit, the adapter terminates its client. Cleanup may take a few more seconds. The task is `timed_out`, the attempt counts toward the call cap and no partial output is accepted. Starting the same room again cannot retry this task. Investigate before using a new plan. An OS restart or killing the worker itself may leave an unpublished attempt. Actual provider billing cannot be recovered from a missing receipt.
