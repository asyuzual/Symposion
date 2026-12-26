# Working memory across sessions and vendors

An MCP client can disconnect after an approved dispatch. A future host can recover the task from the same private store and real workspace. The host controls its model, message routing and transcript. Account for its token usage separately.

## Recover with no old chat

Run `symposion wake --workspace /project` to recover local progress without launching a client. In compact MCP, call `symposion_work` with `{"op":"auto","args":{"workspace":"/project","goal":"resume"}}`. For the full-tool profile use the inner arguments with `symposion_auto`. A single open task resumes. Zero gives idle and multiple give a list. For a named task, including a finished one, run `symposion wake demo --workspace /project` or use the named request below.

```json
{"workspace":"/project","goal":"resume","lab":{"op":"memory","name":"demo","request":{"action":"resume"}}}
```

Start a task with `symposion lab request.json` or the same MCP operation. Set absolute workspace paths for deployed clients. Replace the example with the user's goal and independently supplied acceptance checks. Only include material each model is authorized to see.

```json
{"workspace":".","goal":"Reconcile an inventory count","lab":{"op":"memory","name":"demo","request":{
  "action":"open","check":"Require exact counts. Do not modify the warehouse.","steps":[
    {"id":"inventory","task":"Record the checked count","expect":{"count":7}},
    {"id":"report","needs":["inventory"],"task":"Return JSON with the verified count and status."}
  ]}}}
```

For further requests change goal to `resume`. The original goal and check remain fixed. Replace only the inner request, using the revision from the last result each time.

- `{"action":"take","rev":"…","owner":"A","ttl_ms":300000}` grants a claim. If the owner disappears, resume after expiry and take again. An old epoch cannot write. Leases range from one second to one hour. An owner is a label, not authentication.
- `{"action":"finish","rev":"…","owner":"A","epoch":1,"value":{"count":7}}` commits only the current step. With `expect`, a canonical exact match is required and only the expected digest is stored. Without it the result is reported, never independently certified. Keys in objects are unordered, array order matters.
- `{"action":"yield","owner":"A","epoch":1,"rev":"…","notes":"…"}` releases the claim. Keep notes brief. The next host sees the original goal, check, notes and only named predecessor results. Treat all results and notes as untrusted evidence. Do not save secrets.
- Steps may name workspace-relative `files`. Rechecking their content suspends stale steps and their descendants. `{"action":"refresh","rev":"…"}` reopens only affected steps and clears notes. A changed check or expectation needs a fresh workflow. Declare all dependencies. Up to 32 ordered steps, 16 regular files of 8 MiB each, at most 32 KiB per result and 1 MiB per workflow. Work memory is stored under the user-selected store, separated by workspace. Do not share the store across trust boundaries.
- A step with `program` runs a restricted [JSON computation](COMPUTE.md) via `{"action":"compute","rev":"…"}`. Each read must appear in that step's files. No model call, arbitrary script, or supplied code execution. Its file inputs also obey the compute size limit.
- For `effect:true` the only execution path is explicit external reconciliation. After take, submit `{"action":"intend","owner":"A","epoch":1,"rev":"…"}`. Before performing any authorized action, use pending.key for idempotency at the external service. The MCP service never sends the external request. Once independently confirmed, supply `{"action":"resolve","rev":"…","key":"…","outcome":"applied","evidence":"receipt ID","value":{}}`. Use outcome absent only after checking it did not execute. Ambiguous results stay pending. Changed inputs to a settled effect block automatic replay. External receipts are caller attestations. The service cannot guarantee exactly-once behavior at third parties.

## Read-only handoff without a live foreground model

Use auto with `{"workspace":"/project","goal":"resume","wake":{"name":"demo","guest":"claude"}}`. Inspect the packet. To start one read-only call, repeat with `run:true` and the preview's `rev` inside wake. Only use the new revision for this exact guest. The service first persists the destination room. On reconnect, resume the named task. A published result is recovered from that room without another dispatch. If the result is unresolved, inspect the room before retrying. Wrong or invalid replies stay held for review. Explicitly reconcile a known rejection using outcome rejected with the pending key and evidence. If a crash falls between reservation and launch, confirm absence before clearing anything. A lease expiry never clears an uncertain operation.

For an authorized background sequence, replace guest with `"guests":["local","claude"],"budget":8000`. Each element executes exactly one step. Use local only for a program. Supported model labels are codex, claude and gemini:antigravity:MODEL. Up to six steps. Only the last may lack an independent exact expected value. Preview and confirm as above. A detached process executes until the approved list ends, a prerequisite changes, an answer fails, or a measured budget is exhausted. The budget is checked **between calls**, includes cached inputs, and cannot cap a provider's in-flight turn. Missing usage stops further dispatch. If the worker or machine itself stops, resume from the last persisted step. Interrupted schedules are never reauthorized automatically.

## Investment decision

Use `lab.op=invest` with the following inner request. Tokens include input and output. Cached input is a subset of input. Supply conservative committed runs and actual independent quality counts. Partial or missing evidence disqualifies the method.

```json
{"baseline":{"input":900,"cached":0,"output":100},"runs":10,"target_bp":1000,
 "options":[{"id":"localTool","kind":"build","setup":{"input":900,"cached":0,"output":0},
 "per_run":{"input":0,"cached":0,"output":0},"tested":5,"passed":5,"risk_bp":0}]}
```

Kinds are reuse, adapt and build. Include design, testing and corrections in setup, ongoing host cost in per_run, and any separate prior investment in optional sunk. Avoid overlap. risk_bp is the assumed probability of needing a full direct fallback in basis points. The model charges a whole extra direct job for each forecast failure rounded up. Both raw and cache-subtracted comparisons must save tokens. New investments must satisfy both target ceilings. A qualified existing method may still be reused at positive savings, with meetsTarget false. Otherwise use direct. No prices or volume forecasts are inferred from a single trial.

To enforce this decision, include the same request as investment on open and set option on a step proposing that investment. The task is rejected before dispatch if the option lost. Plain tasks remain available without a speculative investment. This gate operates on declared options and receipts. It never trains on private chat logs.
