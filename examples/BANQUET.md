# Symposion Banquet: `two-posts`

> **Question:** Two posts share one photo. When can we remove the file? (Scripted review, live local checks.)

- **Mode:** `debate` | **Status:** `concluded` | **Phase:** `concluded` | **Seq:** `5` | **Floor:** `@human`
- **Workspace:** local demo directory
- **Updated:** 2026-12-17T01:17:06.805Z

## Guests
| Guest | Vendor / Runtime | Model | Surface | Mode | Cursor | Turns | Native Thread |
|---|---|---|---|---|---:|---:|---|
| `@editor` | other / `peer` | `unknown` | cli | native-peer | 1 | 2 | - |
| `@reviewer` | other / `peer` | `unknown` | cli | native-peer | 0 | 2 | - |
| `@human` | human / `human` | `human` | cli | native-peer | 0 | 1 | - |

## Dialectical Ledger & Typed Residue
### Value Forks (For the Owner to Decide)
- **X2** [OPEN FORK] (by `@reviewer`): Should editors have an undo window? — The owner must choose whether to retain the final copy temporarily.
### Empirical Probes (Run One Check to Collapse Disagreement)
- **X1** [PROBED (Local fixture passed. B keeps its photo until the final reference is removed.)] (owner `@human`): Does B still show the photo after A is removed? — check: `node examples/demo.mjs`
### Objections & Findings (`open` → `agreed` → `probed` → `verified`)
- **O1** [critical] [VERIFIED] (by `@reviewer`, #3): Deleting A could break the photo in B. — by `@human` (#4): Local fixture passed. B keeps its photo until the final reference is removed.
### Decisions
- **D1** (#5, by `@human`): Keep the photo while any post uses it. The owner still needs to choose an undo policy.

## Discourse
### #1 `@editor` — `PROPOSAL` (BLIND R1 · other)
_2026-12-17T01:17:06.786Z_

Delete the photo when the post disappears. That way we never leave orphaned files.

### #2 `@reviewer` — `PROPOSAL` (BLIND R1 · other)
_2026-12-17T01:17:06.788Z_

Two posts may point to the same photo. Deleting the first post must leave the second readable.

### #3 `@reviewer` — `CRITIQUE` (other)
_2026-12-17T01:17:06.791Z_

Try the editor’s rule on posts A and B. Then try checking for other references before deleting the file.

### #4 `@editor` — `ANSWER` (other)
_2026-12-17T01:17:06.797Z_

> **Belief revised:** Delete on every removal -> Delete only after the last reference *(because: The first check broke B.)*

I missed the second reference. Check for other posts first.

### #5 `@human` — `DECISION` (human · human)
_2026-12-17T01:17:06.804Z_

Keep the photo while any post uses it. The owner still needs to choose an undo policy.
