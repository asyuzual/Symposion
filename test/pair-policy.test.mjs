import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { rankGuests, jointMissRate, decide } from "../src/decision.mjs";
import { SymposionStore } from "../src/store.mjs";
import { routeAuto } from "../src/adaptive.mjs";

const routes = ["a","b","c"];
const choose = (ranked, other = {}) => decide({ ranked, risk:false, complex:true,
  votes:12, maxCalls:3, ...other });

test("a mixed pool can afford an independent pair even when the highest score would crowd it out", () => {
  const ranked = routes.map((guest,i) => ({ guest, score:1-i*.05, tokens:[16,10,9][i] }));
  assert.deepEqual(choose(ranked,{risk:true,tokenTarget:19}).routes,["b","c"]);
  assert.equal(choose(ranked,{risk:true,tokenTarget:18}).mode,"host");
  assert.equal(choose(ranked,{risk:true,maxCalls:1}).mode,"host");
  assert.deepEqual(choose(ranked,{risk:true,tokenTarget:25}).routes,["a","c"]);
  assert.equal(choose(ranked,{risk:true,tokenTarget:25}).estimate,25);
  assert.equal(choose(ranked,{risk:true,tokenTarget:35}).estimate,35);
  assert.equal(choose(ranked,{risk:false,maxCalls:0}).mode,"host");
});

test("common verified errors favor a complementary second reader, never unrelated labels", () => {
  const history = Array.from({length:6},(_,batch)=>routes.map(guest=>({
    guest,batch:"t"+batch, misses:guest==="c" ? [true,false] : [false,true],
    credit:.5,tokens:4000,ms:10000,
  }))).flat();
  assert.equal(jointMissRate(history,"a","b"),1/3);
  assert.equal(jointMissRate(history,"a","c"),0);
  const ranked=rankGuests(routes,history);
  assert.deepEqual(choose(ranked,{history}).routes,["a","c","b"]);
  assert.deepEqual(choose(ranked,{history,votes:0}).routes,["a","b"]);
  const unmatched=history.map(s=>({...s,batch:s.guest+s.batch}));
  assert.equal(jointMissRate(unmatched,"a","b"),0);
  assert.deepEqual(choose(ranked,{history:unmatched}).routes,["a","b","c"]);
});

test("complex jobs keep independent review through the third graded batch", () => {
  const rank=n=>rankGuests(routes,Array.from({length:n},()=>({guest:"a",credit:1})));
  for(const n of [0,1,2,3]) assert.equal(choose(rank(n)).mode,"independent");
  assert.equal(choose(rank(4)).mode,"on-gap");
  assert.equal(choose(rank(4),{risk:true}).mode,"independent");
  assert.equal(choose(rank(0),{complex:false}).mode,"on-gap");
});

test("cold ties on complex ballots use execution priors, retain order on equal budgets and make no calls", t=>{
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"symposion-cold-"));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const store=new SymposionStore(path.join(workspace,"store"));
  const args={workspace,goal:"Check code",check:"Check ordered booleans",pool:["agy","codex","claude"]};
  const plan=routeAuto(store,{...args,votes:12}).options;
  assert.deepEqual(plan.adaptive.routes,["codex","claude","agy"]);
  assert.equal(plan.adaptive.policy,2);
  assert.equal(routeAuto(store,{...args,votes:1}).options.tasks[0].guest,"agy");
  assert.equal(fs.existsSync(store.baseDir),false);
});

test("a diversity bonus cannot demote the only affordable verified expert to standby",()=>{
  // Captured from a live two-client critique. Each string marks losses across ten judgments.
  const rows=[
    ["1000000000","1100000000","0010000000"],
    ["1000000000","1100000000","0000000000"],
    ["1000000000","0100000000","1010000000"],
    ["1000000000","0000000000","1010000000"],
  ];
  const history=rows.flatMap((row,n)=>row.map((bits,i)=>({
    guest:routes[i],batch:"b"+n,misses:[...bits].map(c=>c==="1"),
    credit:[...bits].filter(c=>c==="0").length/10,tokens:i===0?10500:8000,ms:10000,
  })));
  const ranked=rankGuests(routes,history);
  assert.deepEqual(ranked.map(r=>r.quality),[.8,.7857,.7857]);
  assert.ok(ranked[0].score>ranked[1].score);
  const pick=tokenTarget=>choose(ranked,{history,votes:10,risk:true,tokenTarget}).routes;
  assert.deepEqual(pick(26500),["a","b","c"]);
  assert.deepEqual(pick(18500),["a","b"]);
  assert.deepEqual(pick(18499),["b","c"]);
});
