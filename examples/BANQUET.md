# Symposion Banquet: `retry-review`

> **Question:** Could a retry after a timeout charge someone twice? (Scripted review, in-memory simulation.)

- **Mode:** `debate` | **Status:** `concluded` | **Phase:** `concluded` | **Seq:** `5` | **Floor:** `@human`
- **Workspace:** local demo directory
- **Updated:** 2026-12-26T16:48:40.072Z

## Guests
| Guest | Vendor / Runtime | Model | Surface | Mode | Cursor | Turns | Native Thread |
|---|---|---|---|---|---:|---:|---|
| `@author` | other / `peer` | `unknown` | cli | native-peer | 1 | 2 | - |
| `@reviewer` | other / `peer` | `unknown` | cli | native-peer | 0 | 2 | - |
| `@human` | human / `human` | `human` | cli | native-peer | 0 | 1 | - |

## Dialectical Ledger & Typed Residue
### Value Forks (For the Owner to Decide)
- **X2** [OPEN FORK] (by `@reviewer`): How long should we ask the customer to wait? — The team needs to decide when to show a pending status.
### Empirical Probes (Run One Check to Collapse Disagreement)
- **X1** [PROBED (Without the check, A appeared twice. With the check, A and B each appeared once.)] (owner `@human`): How many times does A appear in the ledger? — check: `node examples/demo.mjs`
### Objections & Findings (`open` → `agreed` → `probed` → `verified`)
- **O1** [critical] [VERIFIED] (by `@reviewer`, #3): Even a single retry can charge the customer twice. — by `@human` (#4): Without the check, A appeared twice. With the check, A and B each appeared once.
### Decisions
- **D1** (#5, by `@human`): Count each request ID once in the simulation. We still need to choose how long customers should wait.

## Discourse
### #1 `@author` — `PROPOSAL` (BLIND R1 · other)
_2026-12-26T16:48:40.062Z_

We never got a receipt. I’d retry the charge once.

### #2 `@reviewer` — `PROPOSAL` (BLIND R1 · other)
_2026-12-26T16:48:40.064Z_

What if the charge went through and only the receipt got lost?

### #3 `@reviewer` — `CRITIQUE` (other)
_2026-12-26T16:48:40.065Z_

Record request A, drop its reply, then send A again. Count the entries. Send a new request B to make sure it still goes through.

### #4 `@author` — `ANSWER` (other)
_2026-12-26T16:48:40.068Z_

> **Belief revised:** Retry once after a timeout -> Check the request ID before recording a charge *(because: The retry added a second entry for A.)*

I assumed a timeout meant the charge failed. The first attempt was already in the ledger.

### #5 `@human` — `DECISION` (human · human)
_2026-12-26T16:48:40.071Z_

Count each request ID once in the simulation. We still need to choose how long customers should wait.
