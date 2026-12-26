# Forge

Forge learns grouped comparisons from checked examples. It searches for arithmetic, aggregation and threshold operations that reproduce every expected answer. The caller supplies the field mapping and the trusted answers. No model, shell, network or generated JavaScript runs. A changed file is always read afresh.

Use [Books](BOOKS.md) to identify repeated costly work. Feed independent examples to Forge only when the task fits this structure. Inspect both technical `status` and the separate economic `decision`.

## A working example

Run this from the repository root using Node 22 or later. The example creates four files in a temporary workspace. The expected answers are hand-checked. The first three observations are labeled fixtures with no model receipts.

```js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {SymposionStore} from "./src/store.mjs";
import {forge} from "./src/forge.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-demo-"));
const store = new SymposionStore(path.join(root, "store"));
const common = {
  name: "units", goal: "Audit units by department",
  check: "Flag each department whose total units reach the threshold",
  contract: {rows: "/rows", group: "/dept", value: "/units"}
};
function file(id, units) {
  const name = id + ".json";
  const rows = units.map((n, i) => ({dept: i < 2 ? "A" : "B", units: n}));
  fs.writeFileSync(path.join(root, name), JSON.stringify({rows}));
  return name;
}
function example(id, units, threshold, a, b) {
  return forge(store, root, {...common, action: "observe", receipt: id,
    file: file(id, units), params: {threshold}, expect: {groups: [
      {key: "A", value: a, n: 2, pass: true},
      {key: "B", value: b, n: 1, pass: false}
    ]}});
}
example("first",  [3, 4, 1], 7, 7, 1);
example("second", [4, 6, 2], 8, 10, 2);
const ready = example("third", [2, 7, 4], 9, 9, 4);
console.log(ready.program, ready.decision);
const result = forge(store, root, {...common, action: "run", rev: ready.rev,
  file: file("live", [6, 7, 4]), params: {threshold: 14},
  usage: {input: 0, cached: 0, output: 0}});
console.log(result);
```

The inferred aggregate is `sum` and the comparison is `gte`. The live result has 13 units for A and 4 for B. Both flags are false. The result is `computed` because the live request supplied no reference.

For compact MCP use `symposion_work` with the same request in `args.lab.request`. The top-level goal fills in an omitted request goal.

```json
{
  "op": "auto",
  "args": {
    "workspace": "/absolute/path/to/workspace",
    "goal": "Audit units by department",
    "lab": {
      "op": "forge",
      "request": {
        "action": "observe", "name": "units",
        "check": "Flag each department whose total units reach the threshold",
        "receipt": "first", "file": "first.json",
        "contract": {"rows": "/rows", "group": "/dept", "value": "/units"},
        "params": {"threshold": 7},
        "expect": {"groups": [
          {"key": "A", "value": 7, "n": 2, "pass": true},
          {"key": "B", "value": 1, "n": 1, "pass": false}
        ]}
      }
    }
  }
}
```

## Evidence and qualification

- Give each observation a unique `receipt`. Supply `expect` from a separate calculation or trusted label. The caller is responsible for independence and for associating receipts with the correct snapshots. Forge cannot prove a label's origin.
- For a model call, include the parsed `observed` object and `usage: {input, cached, output}`. A mismatch records a failed assessment and cannot train the program. Omit usage for an unmetered attempt. Use `research: true` for calls made specifically to train it. When the call is already in Books, give its `ref` and a fresh assessment receipt instead of charging usage again.
- Each accepted observation narrows the candidate set. `collecting` returns the number left and evidence still `needed`. Test values below, equal to and above the threshold. Vary group sizes, signed operands, duplicates and the second field. A unique formula must already exist before a fresh validation dataset is accepted. At least three distinct selected datasets, two thresholds and two answers are required. Reordered rows, renamed files and irrelevant columns cannot create extra validation datasets.
- Inspect with `{"action":"inspect","name":"units"}`. A `ready` response exposes the generated `program`, validation snapshot digest `holdout` and `rev`. Review the formula and pass the revision explicitly to `run`. It binds the canonical workspace, name, goal, check, pointers, filter type, interpreter version, operations and qualifying receipt, source and answer hashes.
- Keep the contract unchanged. Supply new relative files, thresholds or same-type filter values. Include an independent `expect` for a `verified` run. A mismatch suppresses the answer and freezes reuse. Impossible combinations of labels also give `conflict`. Qualify changed rules under a new name and describe the new meaning in the goal or check.
- Program generation uses zero model tokens. Give actual host usage for each run, including explicit zero only for standalone local execution. Absent usage remains unknown. Fixture-only observations have no measured baseline. Rechecking a selected dataset already used for training or execution counts as maintenance, even if the threshold changes. Charge external research, labeling and maintenance separately when they use model calls. The opportunity decision concerns the goal and check across receipts. Technical qualification alone cannot establish a return on investment.

## Blind evaluation and local reuse

For a blind comparison, send `run` without `expect`. Save the answer and its receipt before opening the independent reference. On a fresh dataset, report a separate Books `record` after scoring. The event needs `kind: "verify"`, a new `receipt`, the original `goal`, `check` and `rev`, `ref` set to the run's returned receipt digest, and `quality` set to `pass` or `fail`. A failed assessment blocks future runs. Retry the same request with the same explicit receipt to avoid double charging. A rerun labeled `replay: true` earns no savings credit.

Local chat accepts `/复用 units live.json 14` for the active method by exact name. Add the optional filter value after the threshold and append `@REV` to pin a specific revision. Use the full Forge request above for explicit contract checks or a reference answer.

## Supported language and limits

`rows` is a JSON pointer into the file. Other pointers are relative to each row. Group keys are strings ordered by JavaScript's default UTF-16 sort. With `filter` supply an exact string, integer or boolean `params.equals`. Every referenced field must be present and typed even on excluded rows. `n` counts retained rows including duplicates. Empty groups are omitted.

With one integer field use `value`. With two, add `other` to allow `value + other` or `value - other`. Forge searches sum, min, max, range, distinct count and row count, followed by gt, gte, lt, lte, eq or ne. Row count ignores arithmetic. This covers 36 or 66 formulas. Thresholds and intermediate results must be safe integers. Unknown fields, outside paths, unstable snapshots, duplicate JSON keys and unsupported operations are rejected.

Files are limited to 1 MiB and 65,536 rows. Expect 1–1,024 groups and up to 64 KiB of output. Each method stores up to 128 accepted observations. The local Forge file retains pointers, formulas and hashed evidence. Keep its directory private and trusted. Its checksum detects accidental damage. The contract cannot detect hidden unit changes in correctly typed fields. Recheck independently when source meaning may have changed.
