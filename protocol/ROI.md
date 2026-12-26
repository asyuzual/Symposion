# Measuring the return on a reusable method

Use [Books](BOOKS.md) for the chat commands and automatic collection. Use [Forge](FORGE.md) to learn a restricted program from checked examples. This guide describes how to audit a recommendation and test a proposed investment. All amounts are tokens. No credits, subscription charges, money, CPU costs or elapsed time are inferred from them.

## Read the three books

Run `symposion lab request.json` with an existing workspace and the following file. For compact MCP put the same object in the `args` of `symposion_work` with `op` set to `auto`.

```json
{"workspace":".","goal":"resume","lab":{"op":"books","request":{"action":"report"}}}
```

Use the same wrapper for the inner requests below.

| Report field | What it measures |
| --- | --- |
| `research` | Development, failed experiments, initial qualification and maintenance. |
| `operations` | Actual direct calls, calculations, reuse attempts and fallback calls, including failures. |
| `assets` | Revision-level cost and verified displacement of direct work. |
| `opportunities` | Discovery leads and the lifetime economics of each established contract across revisions. The recommendation for an established contract refers to its latest qualified revision. |

Add only research and operations for total observed spend. Assets and lifetime comparisons use those same receipts. The summaries include `byKind`, quality counts, `missing`, the known subtotal and cumulative `latencyMs` when all durations are available. Summed latency can exceed wall time if jobs overlap. If usage is incomplete, `total` and `net` are null. A missing cache count alone leaves `total` known and `net` null. An empty book has no charges.

- `{"action":"opportunities"}` ranks by observed cache-subtracted direct spend, then call count. Rows with unknown spend follow measured ones.
- `{"action":"events","offset":0,"limit":20}` returns journal entries newest first, including later assessments. The original entry retains its initial quality. Summaries apply the subsequent verdict once.
- These reads accept an optional exact `contract` from the report. Paging defaults to 20 rows with a maximum of 100. `offset` and `limit` apply separately to assets and opportunities. Summary totals cover the full selection.

## Discovery and decision rules

Exact goal and acceptance check identify a contract in the workspace. Keep those stable across data changes. Change the check when the required meaning changes. Distinct programs within a contract need distinct revision IDs. Short names identify the method or chat history entry to inspect.

Before qualification, comparable chat and relay questions are grouped by normalized case, whitespace and numbers, keeping the acceptance check fixed. This heuristic can miss paraphrases and combine unrelated numeric questions. Check `variants`, `task` and the recent `examples`. Approximate matches supply leads only. The journal stores digests in place of questions, checks and receipt identifiers. No recommendation authorizes a model call or runs code.

For an unbuilt candidate, `ceiling.runs` assumes half the recorded direct volume, rounded down. The gross and cache-subtracted ceilings each allow 10% of the lowest observed per-call amount times that volume. All existing investment, future setup, operation, fallback and maintenance must fit inside this envelope. It is a screening budget. Use a quote with explicit costs and conservative committed volume before spending.

| Decision | How to interpret it |
| --- | --- |
| `watch` | Check `reason`. Collect missing usage, resolve ambiguous variants, add independent checks or wait for repeated demand. |
| `build` | Repeated verified direct calls on one contract leave a positive budget that covers known costs, or a forward quote passes the quality and cost tests. Try a bounded candidate. |
| `reuse` | A qualified method has independently checked uses, no unresolved uses or failed checks, and positive gross and cache-subtracted operating savings. Inspect both 10% flags separately. |
| `reject` | Qualification failed, no usable budget or savings remain, or the proposed investment fails quality or target constraints. |
| `pause` | An operating check or maintenance check failed. Investigate and qualify a corrected revision before relying on the method. |

## Add a receipt or verify an existing one

Automatic hooks cover the paths listed in [Books](BOOKS.md). Import other measured work once. The examples below illustrate the format with hypothetical costs. Replace them with measured receipts in a real ledger.

```json
{"action":"record","event":{"receipt":"trial-17","kind":"research","goal":"Sum invoices","check":"Exact amount by shop","quality":"fail","usage":{"input":800,"cached":100,"output":50},"latencyMs":1400}}
```

- Supply one stable `receipt` per distinct charge. An identical retry is a duplicate. Changing the timing alone preserves the original timing. Conflicting costs or quality for that ID fail. Distinct IDs represent distinct attempts even if their usage is identical. Avoid overlap between a whole-session bill, its component turns, and any automatically collected receipts.
- Use `goal` and optional `check`, or the exact `contract` instead. Supply the same `rev` for setup and subsequent uses. `name`, `source`, `contract` and `rev` are short public identifiers using letters, numbers, dot, underscore, colon or dash. Keep personal details out of those labels.
- Choose `research` for dedicated training and failed experiments, `setup` for qualification, and `maintenance` for corrections and repeat checks. A passed setup establishes an asset. Use `model` or `baseline` for an actual direct operation. Use `compute` for separate operating overhead, `reuse` for a new application and `fallback` for the full cost of recovering from a failed attempt. Only verified reuse earns avoided cost. Repeating a training fixture is maintenance.
- Set `quality` to `pass`, `fail` or `unknown` (default). Count a pass only after comparison to an independent reference. Supply `usage` with total input including cached input, cached input if available, and output. If a call was unmetered, omit usage. Use explicit zeros only for known zero model usage.
- A `baseline` usage object on a passed setup is an external measured reference. A baseline on a reuse event describes the separately measured direct comparator for that particular input. These fields add no new charges. If the direct run belongs in this ledger, record its cost once as a separate operation.

A later independent comparison can assess an unverified direct or reuse receipt. Use the original receipt or its returned digest in `ref`, the matching contract, a fresh ID and no usage. A plain chat receipt without an acceptance check can be assigned a check when its exact goal matches. A second assessment of the same receipt is refused. Any cost of the verification itself needs its own receipt.

```json
{"action":"record","event":{"receipt":"audit-18","kind":"verify","ref":"run-18","goal":"Sum invoices","check":"Exact amount by shop","rev":"v1","quality":"pass"}}
```

## Audit a break-even claim

Each axis uses its own baseline. `all` counts input plus output, and `net` subtracts cached input. A paired reference takes precedence for that use. Otherwise the comparator is the lowest verified direct call or declared setup reference on that exact contract. Later evidence can change this estimate. Without a usable comparison, the affected return is unknown. The latest data can differ in difficulty, so prefer paired references when possible.

For each axis let **I** be investment including maintenance, **R** all recurring charges, **D** the sum of direct equivalents for verified reuses, and **V** the verified reuse count. Direct model work and failed training still appear in the spending summaries. Only development and operating costs attributed to the method enter the investment comparison.

| Field | Calculation |
| --- | --- |
| `saved` | D − I − R. Unverified attempts and failures earn no credit. |
| `marginalRatio` | R / D. |
| `ratio` | (I + R) / D. |
| `firstBreakEven` | First verified use at which cumulative avoided cost covered cumulative cost, valued using today's references. |
| `paidBack` | Whether the latest balance still covers all costs. A repair can undo a previous gain. |
| `breakEvenAt` | Projected verified uses at the observed mean rates, rounded up from I × V / (D − R). |
| `tenPercentAt` | Projected verified uses at the same rates, rounded up from I × V / (0.1 × D − R). |

Use counts start at one. A nonpositive margin cannot repay a positive investment. Equality at zero investment meets the corresponding threshold on the first use. Missing evidence or an unreachable horizon gives null. The projection assumes no new fixed costs. These are use counts, with no assumption about dates or a future arrival rate.

`marginalMeetsTarget` requires both operating ratios at or below 10%. `meetsTarget` includes investment and maintenance on both axes. Both flags also require verified uses without outstanding or failed operating checks. The `marginal` fields remain available when missing development spend prevents a payback estimate.

For example, suppose setup uses 270 tokens and two independently checked reuses cost 5 tokens together against two 100-token direct comparisons. The operating ratio is 2.5%, the current balance is −75 tokens, break-even is projected at three verified uses, and the fully loaded 10% target at 36. Check the cache-subtracted numbers separately.

## Price a forward scenario

Replace the example contract with one from the report. The quote is local and leaves the journal unchanged.

```json
{"action":"quote","contract":"invoice-audit","runs":20,
 "setup":{"input":50,"cached":0,"output":0},
 "maintenance":{"input":30,"cached":0,"output":0},
 "per_run":{"input":1,"cached":0,"output":0},
 "risk_bp":1,"tested":10,"passed":10}
```

- Supply 1 to 1,000,000 future runs, independent quality counts, and a fallback rate from 0 to 10,000 basis points. The quote charges a full direct rerun for each projected fallback, rounding the number of calls up. Even one basis point here charges one complete fallback.
- Setup and maintenance cover the entire future scenario. Per-run usage includes the host and all recurring work. Missing amounts remain unknown. The measured contract reference and historical spend come from the journal. A quote cannot supply replacement sunk costs or a more favorable baseline.
- `futureSaved` compares only new costs with future direct work. `saved` also incorporates all prior method charges and verified avoidance. `breakEvenIn` estimates additional verified uses at the forecast mean rate, with zero indicating no outstanding investment. A new investment needs all tests to pass, positive future savings and both 10% tests. A previously verified method can still save future work while its historical investment is unpaid.
- Imported measurements and quality checks are caller attestations. A digest detects accidental corruption and substitution across workspaces. Protect the local store and keep it inside a single trust boundary. Each workspace journal is bounded to 32,768 entries and 32 MiB. Capacity or integrity failures stop writes instead of dropping old bills. Keep the complete history with any archived results.
