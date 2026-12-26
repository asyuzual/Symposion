import test from "node:test";
import assert from "node:assert/strict";
import { reviewPolicy, reviewRow } from "../src/review-policy.mjs";
import { assess } from "../src/team-review.mjs";

const route = {scope:"fixture", lead:"a", peer:"b"};
const policy = (rows, change) => reviewPolicy(rows, {...route, ...change});
const row = key => ({...route, key, first:[true], second:[true], truth:[true],
  tokens:100, peerTokens:40, ms:20});
const clean = ["4","3","2","1"].map(row);
const skipped = key => ({...row(key), second:null, skipped:true, peerTokens:null});

test("no comparison means unknown yield, even after four verified solo deliveries", () => {
  for (const rows of [[], clean.map(r => skipped(r.key)), clean.map(r => ({...r, truth:null}))]) {
    const s = policy(rows);
    assert.equal(s.onGap, false);
    assert.equal(s.pairs, 0);
    for (const k of ["caught","firstErrors","tokens","peerTokens","caughtPer10k","ms"])
      assert.equal(s[k], null, k);
  }
});

test("only distinct batches for this exact ordered pair and scope earn an exit", () => {
  const large = Array(128).fill(true);
  assert.equal(policy([{...row("big"), first:large, second:large, truth:large}]).onGap, false);
  assert.equal(policy([clean[0], ...clean.slice(0,3)]).clean, 3);
  assert.equal(policy(clean.slice(0,3)).onGap, false);
  assert.deepEqual(policy(clean), {onGap:true, reason:"verified-pairs", pairs:4, clean:4, skips:0,
    firstErrors:0, caught:0, tokens:400, peerTokens:160, ms:80, caughtPer10k:0});
  for (const change of [{scope:null}, {scope:"changed"}, {peer:"c"}, {lead:"b",peer:"a"}, {risk:true}])
    assert.equal(policy(clean, change).onGap, false);
  assert.equal(policy(Array.from({length:30}, (_,i) => row(String(i)))).pairs, 24);
});

test("three clean standby runs trigger a blind audit and an error restarts calibration", () => {
  const singles = ["7","6","5"].map(skipped);
  assert.equal(policy([...singles.slice(1), ...clean]).onGap, true);
  const due = [...singles, ...clean];
  assert.equal(policy(due).reason, "audit-due");
  assert.equal(policy([row("8"), ...due]).onGap, true);
  const bad = {...skipped("8"), first:[false]};
  assert.equal(policy([bad, ...due]).reason, "review-error");
  assert.equal(policy([...clean.slice(0,3), bad, ...due]).onGap, false);
  assert.equal(policy([...clean, bad, ...due]).onGap, true);
});

test("both readers missing the same error, malformed receipts and gaps all block exit", () => {
  for (const issue of [{first:[false], second:[false]}, {second:[false]}, {issue:true},
    {truth:[1]}, {truth:[]}, {truth:[true,true]}, {first:null}, {second:null}, {key:null}]) {
    const s = policy([{...row("4"), ...issue}, ...clean]);
    assert.equal(s.clean, 0);
    assert.equal(s.onGap, false);
  }
});

test("unknown metering does not turn a measured comparison into zero-cost review", () => {
  const s = policy([{...row("5"), tokens:null, peerTokens:null, ms:null}, ...clean]);
  assert.equal(s.onGap, true);
  assert.equal(s.caught, 0);
  for (const k of ["tokens","peerTokens","ms","caughtPer10k"]) assert.equal(s[k], null);
  assert.equal(policy([{...row("5"), peerTokens:0}]).caughtPer10k, null);
  assert.equal(policy([{...row("5"), tokens:null}]).peerTokens, 40);
});

function fixture(n, mode = "independent") {
  const tasks = [{id:"lead", guest:"a"}, {id:"peer", guest:"b",
    ...(mode==="on-gap" && {when:"gap", needs:["lead"]})}];
  return {adaptive:{reviewScope:route.scope, key:"work", mode, votes:n}, tasks,
    spec:[{check:"Verify claims", by:["lead","peer"]}]};
}
function reply(id, verdicts) {
  return {body:JSON.stringify({verdicts}), provenance:{attemptId:id, team:{id}},
    usage:{inputTokens:900, cachedInputTokens:300, outputTokens:100}, latencyMs:40};
}
const pass = truth => ({n:1, result:"pass", method:"Fixture", evidence:"Matched the fixture", truth});

test("count only first-reader errors corrected by the peer, including resolved disputes", () => {
  const plan = fixture(4);
  plan.tasks.push({id:"judge", guest:"c", when:"dispute"});
  plan.spec[0].by.push("judge");
  const truth = [true,true,true,false];
  const results = new Map([["lead", reply("lead", [false,false,true,true])],
    ["peer", reply("peer", [true,false,false,false])], ["judge",reply("judge", truth)]]);
  const proof = assess(plan, results, [{...pass(truth), resolve:"Use fixture labels."}]);
  const observed = reviewRow(plan, results, proof);
  const s = policy([observed, observed]);
  assert.deepEqual(s, {onGap:false, reason:"review-error", pairs:1, clean:0, skips:0,
    firstErrors:3, caught:2, tokens:3000, peerTokens:1000, ms:40, caughtPer10k:20});
  assert.equal(policy([reviewRow(plan, results, [{...pass(truth), result:"fail"}])]).caught, 2);
});

test("an executed review with no independent host proof or attempt cannot sustain a streak", () => {
  const plan = fixture(1);
  const results = new Map([["lead",reply("lead",[true])], ["peer",reply("peer",[true])]]);
  const p = pass([true]);
  for (const proof of [undefined, [{...p, result:"unknown"}], [{...p, method:""}],
    [{...p, evidence:""}], [pass(undefined)]]) {
    const r = reviewRow(plan, results, proof);
    assert.equal(policy([r]).caught, null);
    assert.equal(policy([r, ...clean]).onGap, false);
  }
  results.get("peer").provenance.attemptId = null;
  assert.equal(policy([reviewRow(plan, results, [p])]).pairs, 0);
  results.delete("peer");
  assert.equal(policy([reviewRow(plan, results, [p]), ...clean]).onGap, false);
  const standby = fixture(1,"on-gap");
  assert.equal(policy([reviewRow(standby, results, [p]), ...clean]).skips, 1);
  results.get("lead").provenance.team.gap = "Source incomplete";
  results.set("peer",reply("peer",[true]));
  assert.equal(policy([reviewRow(standby, results, [{...p, resolve:"Checked source."}]), ...clean]).onGap, false);
  delete plan.adaptive.reviewScope;
  assert.equal(reviewRow(plan, results, [p]), null);
});

test("map host truth through pending item positions and deduplicate reordered work", () => {
  const plan = fixture(2);
  plan.adaptive.items = {ids:["cached","x","x","y"], positions:[true,0,0,1], pending:[1,3]};
  const results = new Map([["lead",reply("lead",[false,true])], ["peer",reply("peer",[false,true])]]);
  const proof = assess(plan, results, [pass([true,false,false,true])]);
  const r = reviewRow(plan, results, proof);
  assert.deepEqual(r.truth, [false,true]);
  for (const truth of [[false,false,false,true], [true,false,true,true], [false,true]])
    assert.equal(policy([reviewRow(plan, results, [pass(truth)])]).pairs, 0);
  plan.adaptive.items = {ids:["y","x"], positions:[0,1], pending:[0,1]};
  plan.adaptive.key = "different request";
  const reordered = new Map([["lead",reply("lead",[true,false])], ["peer",reply("peer",[true,false])]]);
  assert.equal(policy([reviewRow(plan, reordered, [pass([true,false])]), r]).pairs, 1);
});
