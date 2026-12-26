# 本地分配 · Local assignment

Use `symposion_auto` with only `goal`, `workspace` and `allocate`. The solver works on the supplied numbers in memory. It does not open a room, launch clients, fetch prices or write a plan. Historical costs describe one scenario. Future model usage and latency may differ.

## Example

```json
{
  "goal": "Minimize total tokens for two independent jobs",
  "workspace": "/absolute/project",
  "allocate": {
    "matrix": [[[10,5,3],[8,9]], [[7,2],[6,3]]],
    "min": [1,1], "max": [1,1], "apart": [[0,1]],
    "max_tokens": 20, "max_ms": 10, "objective": "tokens",
    "verify": [0,1]
  }
}
```

The two feasible assignments use one job per worker. The winner `[1,0]` uses 8 + 7 = 15 tokens and finishes in max(9, 2) = 9 ms. The proposed `[0,1]` is also valid. It uses 16 tokens including 3 cached tokens and finishes in 5 ms. Changing the objective to `uncached` or `ms` selects that proposal.

## Inputs

All indices start at zero. All numerical inputs are nonnegative safe integers after JSON parsing. Bounds include equality. The only required field inside `allocate` is `matrix`.

| Field | Meaning |
| --- | --- |
| `matrix` | 1–24 job rows of identical width, 1–8 workers. Each cell is `[tokens,ms]`, `[tokens,ms,cached]` or `null` for an unavailable option. Tokens include input and output. Cached input is included once and defaults to 0. |
| `min`, `max` | Optional job counts per worker, one entry per column. Default minimum 0, no upper bound. Use a zero maximum to exclude a worker. |
| `apart` | Up to 276 pairs of distinct job indices. The two jobs in each pair require different workers. |
| `max_tokens`, `max_uncached` | Upper bounds for total tokens and total tokens minus cached input respectively. |
| `max_ms`, `worker_ms` | A global completion deadline and an optional array of deadlines per worker. Both constraints apply when present. |
| `objective` | Minimize `tokens` (default), `uncached` or `ms`. |
| `verify` | One worker index per job. Check a proposed assignment separately. To **force** a job onto one worker in the optimization, set the other cells of its row to `null`. |
| `frontier` | Set to `true` to count assignments undominated on all three metrics. |

Jobs have no ordering dependencies. Each runs once on one worker. Workers start together and process their jobs serially with no overhead. Completion time `ms` is the maximum of their cumulative times. Different orders on the same worker count as one assignment.

## Results and limits

The MCP response includes `mode: "allocation"` and `calls: 0`. In JavaScript, `solveAllocation(allocate)` from [allocation.mjs](../src/allocation.mjs) returns the same calculation without those wrapper fields.

- `optimal` returns `feasible`, the number of valid assignments, and `optimalCount`, the number minimizing the selected metric. `best` contains the lexicographically first minimizing `assignment`, its `tokens`, `uncached`, `ms`, per-worker durations `workerMs` and job `counts`.
- `infeasible` means the search proved there is no valid assignment. Both counts are zero and `best` is null.
- `limit` means the search stopped. Both counts and `best` are null. Reason `nodes` limits the depth-first search to 250,000 visited prefixes including the empty prefix. Reason `frontier` limits the optional comparison to 2,048 feasible assignments. Narrow the available options or omit `frontier` if the comparison alone exceeded its limit.
- With `verify`, `verified.valid` is available even on a search limit. Valid proposals include the same metrics as `best`. A well-formed choice violating availability or constraints returns `valid: false`.
- With `frontier` on a finished search, `frontierCount` counts each assignment for which no other assignment is at least as good on all three metrics and strictly better on one or more. Equal triples count separately.

Invalid requests raise an error. This includes unknown fields, wrong dimensions, out-of-range indices, inverted job bounds and cached counts exceeding total tokens. Each cell value is limited to floor((2⁵³ − 1) / 24) to keep every total exact.

See [adaptive dispatch](ADAPTIVE.md). From a source checkout, run `node --test test/allocation.test.mjs` to verify the solver offline.

## Reusing a matrix

Supply `scenarios` inside `allocate` to evaluate 1–16 variants in one request. Each object independently replaces whole fields of the shared constraints. Use `{}` to include the baseline. A scenario may also include `fixed` pairs of zero-based job and worker indices. Pin a job at most once per scenario. Pinning an unavailable cell makes that scenario infeasible. Nested scenarios and per-scenario matrices are rejected.

```json
{"op":"auto","args":{"workspace":"/project","goal":"Compare assignments","allocate":{"matrix":[[[10,5,3],[8,9]],[[7,2],[6,3]]],"apart":[[0,1]],"scenarios":[{},{"fixed":[[0,0]]},{"objective":"ms"},{"max_ms":4}]}}}
```

This compact MCP request returns four ordered entries in `results`. The last is infeasible. Check each status. The batch status is `complete` if each variant reached an exact conclusion, or `limit` if any variant reached a search cap. The caps apply independently. An invalid request fails as a whole.
