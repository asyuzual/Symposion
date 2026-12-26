// No model chooses its own reviewers. Only the host supplies verified labels.
import { restoreItems } from "./items.mjs";
export function votesOf(body, count) {
  try {
    const data = JSON.parse(body);
    const list = typeof data === "boolean" ? [data] : data?.verdicts;
    if (Array.isArray(list) && list.length === count && list.every(x => typeof x === "boolean")) return list;
  } catch {}
  return null;
}

export function classify(goal, task, check, bytes, count = 0) {
  const s = [goal,task,check].join(" ");
  const risk = /payment|billing|permission|authoriz|migration|delet|production|privacy|safety|security|权限|付费|生产环境|隐私|安全|删除|迁移|金额|付款|扣费|不可逆/iu.test(s);
  const kind = /代码|函数|审计|并发|接口|编程|调度|源码|code|debug|function|sql|\.mjs\b|const |class /iu.test(s) ? "code"
    : /金额|统计|库存|加总|表格|数据|dataset|ledger|invoice|count|report/iu.test(s) ? "data"
    : /翻译|润色|文案|摘要|写作|translate|rewrite|writing/iu.test(s) ? "writing" : "general";
  return { kind, risk, complex: count >= 6 || bytes > 2500 || /并发|竞态|跨进程|concurren|race condition/iu.test(s) };
}

export function rankGuests(pool, history, coldLimits = new Map()) {
  return pool.map(guest => {
    const samples = history.filter(s => s.guest === guest).slice(0,24);
    const mean = field => {
      const values = samples.map(s => s[field]).filter(Number.isFinite);
      return values.length ? Math.round(values.reduce((a,b) => a+b,0)/values.length) : null;
    };
    // Each batch contributes at most one outcome, regardless of the number
    // of assertions. Shrink small samples toward a common prior.
    const labels = samples.map(s => s.credit).filter(Number.isFinite);
    const quality = (2 + labels.reduce((a,b) => a+b,0)) / (3 + labels.length);
    const tokens = mean("tokens"), ms = mean("ms");
    const score = quality - .05 * Math.min(2,(tokens ?? 15000)/15000)
      - .03 * Math.min(2,(ms ?? 30000)/30000);
    return { guest, samples:samples.length, graded:labels.length, quality:+quality.toFixed(4),
      tokens, ms, score:+score.toFixed(4) };
  }).sort((a,b) => b.score-a.score ||
    ((coldLimits.get(a.guest) ?? 0) - (coldLimits.get(b.guest) ?? 0)));
}

// Match only host-verified errors on identical ordered questions.
// A batch contributes at most one observation. Shrink sparse observations.
export function jointMissRate(history, left, right) {
  const recent = guest => history.filter(s => s.guest === guest && s.batch && s.misses).slice(0,24);
  const other = new Map(recent(right).map(s => [s.batch, s.misses]));
  let total = 0, common = 0;
  for (const { batch, misses } of recent(left)) {
    const peer = other.get(batch);
    if (!peer || !misses.length || peer.length !== misses.length) continue;
    common++;
    total += misses.filter((x,i) => x && peer[i]).length / misses.length;
  }
  return total / (3 + common);
}

// An observed quality floor takes priority over the pair diversity bonus.
const trusted = guest => guest?.graded >= 4 && guest.quality >= .8;

export function decide({ ranked, risk, complex, votes, tokenTarget, maxCalls, history = [], requirePair = false }) {
  const cost = r => r.tokens ?? 15000;
  const fits = n => !tokenTarget || n <= tokenTarget;
  const eligible = ranked.filter(r => fits(cost(r)));
  const first = eligible[0];
  const weak = first?.graded && first.quality < .64;
  // Two perfect batches alone used to retire the second reader.
  const second = requirePair || risk || weak || (complex && !trusted(first));
  const reason = risk ? "high-risk" : weak ? "past-errors" : second ? "complex"
    : complex ? "verified-history" : "routine";
  if (!first || !maxCalls) return { mode:"host", reason:"no-affordable-route", routes:[] };

  // At most 28 pairs. A costly solo leader must not crowd out a feasible
  // independent pair. Keep the higher-ranked client in the lead role.
  let best, anchored = false, value = -Infinity;
  if (second && maxCalls >= 2) {
    for (let i=0;i<eligible.length;i++) for (const b of eligible.slice(i+1)) {
      const a = eligible[i];
      if (!fits(cost(a)+cost(b))) continue;
      const anchor = trusted(a) || trusted(b);
      if (anchored && !anchor) continue;
      const joint = votes ? jointMissRate(history,a.guest,b.guest) : 0;
      const score = a.score + b.score - 0.3 * joint;
      if ((anchor && !anchored) || score > value) {
        anchored = anchor;
        best = [a,b];
        value = score;
      }
    }
  }
  if (risk && !best) return { mode:"host", reason:"second-review-required", routes:[] };
  const selected = best ?? [first];
  let estimate = selected.reduce((sum,r) => sum + cost(r),0);
  const count = Math.min(maxCalls, votes && best ? 3 : 2);
  if (selected.length < count) {
    const standby = eligible.find(r => !selected.includes(r) && fits(estimate + cost(r)));
    if (standby) { selected.push(standby); estimate += cost(standby); }
  }
  const routes = selected.map(r => r.guest);
  return {mode:routes.length < 2 ? "single" : second ? (votes ? "independent" : "critique") : "on-gap",
    reason, routes, estimate };
}

export function recommendation(plan, completed, tasks) {
  const a = plan.adaptive;
  if (!a?.mode) return;
  const needed = tasks.filter(t=>t.status!=="skipped");
  const skipped = tasks.filter(t=>t.status==="skipped").map(t=>t.id);
  if (needed.some(t=>t.status!=="done"))
    return { stop:needed.some(t=>t.error) ? "blocked" : "pending", skipped };
  const gap = needed.some(t=>t.gap);
  if (!a.votes) return { stop:gap ? "gap" : "host-check", skipped };
  const ballots = needed.map(t=>votesOf(completed.get(t.id)?.body,a.votes));
  const valid = ballots.filter(Boolean);
  const disputed = [], unresolved = [];
  const verdicts = Array.from({length:a.votes},(_,i)=>{
    const yes=valid.filter(v=>v[i]).length, no=valid.length-yes;
    if (yes && no) disputed.push(i+1);
    if (yes === no || (needed.length > 1 && valid.length < 2)) {
      unresolved.push(i+1);
      return null;
    }
    return yes > no;
  });
  const stop = gap ? "gap" : unresolved.length || valid.length !== ballots.length ? "unresolved"
    : disputed.length ? "adjudicated" : valid.length>1 ? "agreement" : "single";
  const expanded=restoreItems(a.items,verdicts,[disputed,unresolved]);
  return { stop, verdicts:expanded.list, disputed:expanded.indices[0], unresolved:expanded.indices[1], skipped };
}
