// A revision identifies exactly what was reviewed. It is not a credential.
import { createHash } from "node:crypto";
import { scrubSecrets } from "./store.mjs";
import { checkArguments, proofSchema } from "./arguments.mjs";
import { peerTruth } from "./items.mjs";
import { votesOf } from "./decision.mjs";
import { pointerParts } from "./spec.mjs";

const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export function revision(id, planHash, messages = []) {
  const receipts = messages.map(m => [m.seq, m.from, m.provenance.team, m.summary, digest(m.body)]);
  return digest([id, planHash, receipts]).slice(0, 20);
}

export function requireRevision(expected, actual) {
  if (expected !== actual) throw new Error("Missing or stale rev. Preview the exact plan or read the current results first.");
}

// Inspect the published text only. Never execute an artifact or read a path.
export function observations(plan, completed) {
  const parsed = new Map();
  const results = [];
  for (const [index, { expect }] of (plan.spec ?? []).entries()) {
    if (!expect) continue;
    const { id, pointer, equals } = expect;
    const n = index + 1;
    const fail = reason => results.push({ n, matched: false, reason });
    const body = completed.get(id)?.body;
    if (typeof body !== "string") {
      fail("Task output is missing.");
      continue;
    }
    if (!parsed.has(id)) {
      try { parsed.set(id, JSON.parse(body)); }
      catch { parsed.set(id, undefined); }
    }
    let value = parsed.get(id);
    if (value === undefined) {
      fail("Task output is invalid JSON.");
      continue;
    }
    for (const key of pointerParts(pointer)) {
      if (value === null || typeof value !== "object" || !Object.hasOwn(value, key) ||
          (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key))) {
        value = undefined;
        break;
      }
      value = value[key];
    }
    if (value === undefined) fail("JSON pointer not found.");
    else if (value !== equals) fail("JSON value mismatch.");
    else results.push({ n, matched: true });
  }
  return results;
}

// Only the host files a review. These are recorded observations, not an
// assertion that this process ran or understood an arbitrary external test.
export function confirmMatches(plan, completed) {
  const matches = observations(plan, completed);
  if (matches.length !== plan.spec.length || matches.some(m => !m.matched) ||
      [...completed.values()].some(m => m.provenance.team.gap))
    throw new Error("Only confirm all matches with one passing expectation per check and no reported gaps.");
  return plan.spec.map(({ expect: e }, i) => ({
    n: i + 1, result: "pass", method: "JSON Pointer",
    evidence: e.id + " " + JSON.stringify(e.pointer) + " = " + JSON.stringify(e.equals),
  }));
}

export function assess(plan, completed, proof) {
  if (!Array.isArray(proof) || proof.length !== plan.spec.length)
    throw new Error("Supply exactly one proof per numbered check. Use unknown for missing evidence.");
  const mismatches = new Set(observations(plan, completed).filter(o => !o.matched).map(o => o.n));
  const rows = new Map();
  for (const entry of proof) {
    checkArguments(entry, proofSchema.items);
    const { n, result } = entry;
    const check = plan.spec[n - 1];
    if (!check || rows.has(n)) throw new Error("Duplicate or unknown check number.");
    const row = { n, result };
    for (const key of ["method", "evidence", "resolve"]) {
      if (!entry[key]) continue;
      const value = scrubSecrets(entry[key].trim()).text;
      if (Array.from(value).length > 1024) throw new Error("Keep each evidence field under 1025 characters.");
      row[key] = value;
    }
    if (entry.scores !== undefined) {
      if (entry.truth || plan.adaptive?.votes || !row.method || result==="unknown")
        throw new Error("Use measured scores with a method for open deliverables only.");
      const seen = new Set();
      row.scores = entry.scores.map(score=>{
        checkArguments(score,proofSchema.items.properties.scores.items);
        const {id,passed,total}=score;
        if (passed>total || !check.by.includes(id) || seen.has(id) || !completed.has(id))
          throw new Error("Invalid or duplicate measurement for this check.");
        seen.add(id);
        return {id,passed,total};
      });
    }
    if (entry.truth !== undefined) {
      if (result==="unknown" || !row.method || !entry.truth.every(v=>typeof v==="boolean") ||
          (plan.adaptive?.votes && peerTruth(plan,entry.truth).length!==plan.adaptive.votes))
        throw new Error("Supply independently checked boolean labels and a method.");
      row.truth=[...entry.truth];
    }
    const sources = check.by.filter(id => completed.has(id) || !plan.tasks?.some(t => t.id === id && t.when))
      .map(id => completed.get(id));
    if (result === "pass") {
      if (row.truth && !row.resolve && sources.some(m=>{
        const truth=peerTruth(plan,row.truth);
        const values=votesOf(m?.body,truth.length);
        return !values || values.some((x,i)=>x!==truth[i]);
      })) throw new Error("Resolve incorrect answers against verified labels before pass.");
      if (mismatches.has(n)) throw new Error("Check " + n + " failed its JSON expectation and cannot pass.");
      if (sources.some(m => !m)) throw new Error("Check " + n + " is missing a task result.");
      if (!row.method || !row.evidence || /^(ok|pass(ed)?|done|yes|true|通过|已完成|没问题)[.!。！]*$/iu.test(row.evidence))
        throw new Error("Pass needs a method and an observation, not just agreement.");
      if (sources.some(m => m.provenance?.team?.gap) && !row.resolve)
        throw new Error("Check " + n + " has a reported gap. Resolve it explicitly or mark unknown.");
    }
    rows.set(n, row);
  }
  return [...rows.values()].sort((a,b) => a.n - b.n);
}

export function verdict(proof) {
  if (!proof) return "needs_review";
  if (proof.some(p => p.result === "fail")) return "changes_requested";
  if (proof.some(p => p.result === "unknown")) return "unresolved";
  return "complete";
}

export function recordReview(store, room, planHash, rev, plan, completed, proof) {
  const body = proof.map(p => {
    const check = plan.spec[p.n - 1];
    const refs = check.by.filter(id => completed.has(id)).map(id => "#" + completed.get(id).seq + " " + id).join(", ");
    return ["**" + p.n + " · " + p.result + "** " + check.quote, check.check, refs,
      p.method, p.evidence, p.resolve].filter(Boolean).join("\n\n");
  }).join("\n\n");
  return store.postMessage(room.id, {
    from: "host", intent: "fyi", summary: "Host review · " + verdict(proof), body,
    provenance: { vendor: "peer", runtime: "host", surface: "current-chat", review: { planHash, rev, proof } },
  });
}
