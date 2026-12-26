// Routing evidence only. Keep ballots and host labels out of the saved summary.
import { votesOf } from "./decision.mjs";
import { peerTruth } from "./items.mjs";

const requiredPairs = 4, auditAfter = 3;
const booleans = a => Array.isArray(a) && a.length > 0 && a.length <= 128 &&
  a.every(x => typeof x === "boolean");

// An absent meter must not become a free call or inflate measured yield.
function total(values) {
  if (!values.length || values.some(x => !Number.isSafeInteger(x) || x < 0)) return null;
  const n = values.reduce((a,b) => a+b, 0);
  return Number.isSafeInteger(n) ? n : null;
}

const tokensOf = m => total([m?.usage?.inputTokens, m?.usage?.outputTokens]);

// The reader verifies the room, plan hash and host revision, then calls assess.
// Pass no proof for a run awaiting verification. Skip unlaunched previews.
export function reviewRow(plan, completed, proof) {
  const a = plan.adaptive;
  if (!a?.reviewScope || !a.votes || !["independent","on-gap"].includes(a.mode)) return null;
  const lead = plan.tasks.find(t => t.id === "lead");
  const peer = plan.tasks.find(t => t.id === "peer");
  if (!lead || !peer) return null;
  const left = completed.get("lead"), right = completed.get("peer");
  const ballot = m => m?.provenance?.attemptId ? votesOf(m.body, a.votes) : null;
  const skipped = a.mode === "on-gap" && peer.when === "gap" && !right;
  const p = proof?.length === 1 ? proof[0] : null;
  let truth = null;
  if (p?.method && (p.result === "fail" || (p.result === "pass" && p.evidence)) && booleans(p.truth)) {
    try { truth = peerTruth(plan, p.truth); }
    catch { /* Inconsistent original positions invalidate the observation. */ }
  }
  const messages = [...completed.values()];
  const issue = p?.result !== "pass" || !!p.resolve || messages.some(m => m.provenance?.team?.gap) ||
    (a.mode === "on-gap" && !skipped);
  // Reordering claims, adding cached positions or changing base receipts must
  // not turn identical work into independent calibration batches.
  const key = a.items ? JSON.stringify(a.items.pending.map(i => a.items.ids[i]).sort()) : a.key;
  return {scope:a.reviewScope, lead:lead.guest, peer:peer.guest, key, skipped, issue,
    first:ballot(left), second:ballot(right), truth,
    tokens:total(messages.map(tokensOf)), peerTokens:tokensOf(right), ms:right?.latencyMs ?? null};
}

// Newest first. A bad run breaks the clean streak even when the same batch
// was attempted before. Only distinct paired observations can extend it.
export function reviewPolicy(rows, {scope, lead, peer, risk}) {
  const recent = scope && lead && peer && lead !== peer ? rows.filter(r =>
    r?.scope === scope && r.lead === lead && r.peer === peer).slice(0,24) : [];
  const paired = new Map();
  let blocker, clean = 0, skips = 0, firstErrors = 0, caught = 0;
  for (const row of recent) {
    const {key, first, second, truth, skipped} = row;
    const valid = values => booleans(values) && values.length === truth?.length;
    const graded = key && booleans(truth) && valid(first);
    const pair = graded && valid(second);
    if (!blocker) {
      if (!graded || (!pair && !skipped)) blocker = "missing-evidence";
      else if (row.issue || truth.some((v,i) => first[i] !== v || (pair && second[i] !== v)))
        blocker = "review-error";
      else if (pair && !paired.has(key)) clean++;
      else if (!clean && skipped) skips++;
    }
    if (!pair || paired.has(key)) continue;
    paired.set(key, row);
    truth.forEach((v,i) => {
      if (first[i] === v) return;
      firstErrors++;
      if (second[i] === v) caught++;
    });
  }
  const reason = risk ? "high-risk" : clean < requiredPairs ? blocker ?? "collecting-pairs" :
    skips >= auditAfter ? "audit-due" : "verified-pairs";
  const pairs = paired.size;
  const sum = field => total([...paired.values()].map(row => row[field]));
  const peerTokens = sum("peerTokens");
  return {onGap:reason === "verified-pairs", reason, pairs, clean, skips,
    firstErrors:pairs ? firstErrors : null, caught:pairs ? caught : null,
    tokens:sum("tokens"), peerTokens, ms:sum("ms"),
    caughtPer10k:peerTokens ? +(caught*10000/peerTokens).toFixed(4) : null};
}
