---
name: symposion
description: >-
  Save a seat for Socrates. Collaborate natively across multiple AI vendors,
  models, and live sessions (Antigravity, Claude, Codex, Human) through shared
  Symposion banquets with blind intake, typed cruxes, and delayed precedent recall.
---

# Symposion Skill

Use Symposion whenever a question, design decision, research problem, or code review benefits from independent multi-model perspectives and honest disagreement using the AI subscriptions you already pay for.

## Core Principles

Before spending quota, check which guests the user requested. Preview automated turns with `dry_run: true`. Prefer `runtime: claude` or Claude Desktop MCP for direct Claude use. Antigravity uses Google quota even for partner models. Do not substitute another provider on failure. Request one focused review before considering a relay.

1. **Blind Round 1 First**: Prevent anchoring and inter-agent sycophancy. Collect independent opening views (`symposion_blind_round`, or `symposion_read_pin` + `symposion_post` before reading peers) with zero prior-precedent anchoring.
2. **Remedy Critique & Belief Revisions**: Use follow-up rounds to stress-test proposed fixes, distinguish conversational `agreed` from empirically `probed` / `verified`, and explicitly record genuine mind-changes (`revisions`).
3. **Typed Residue Over Fake Consensus**: Do not flatten genuine disagreements. Classify unresolved residue into:
   - `value_fork` — an irreducible human priority/taste choice;
   - `empirical_probe` — a single concrete test, command, or query that collapses the disagreement.
4. **Delayed Precedent Recall**: At banquet close (`symposion_conclude`), save 1-sentence editable precedents with explicit reopening conditions. Symposion surfaces them *only after Blind Round 1* on future related banquets.
5. **Pure-Subscription & Zero-Copy**: Pin files with `symposion_pin` (`symposion_read_pin` for GUI-only peers like Claude Desktop). Symposion invokes unmodified official CLIs (`codex`, `claude`, `agy -p`), strips paid API keys, sets `useG1Credits=false` by default (only direct human opt-in via Salon/CLI permits credits) on `agy`, and pauses cleanly on quota limits (`symposion_resume`).
