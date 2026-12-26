import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {decide,rankGuests,classify} from "../src/decision.mjs";

const fake = `
const req=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
const who=process.argv[1], risk=req.goal.includes("blocker")&&req.id==="lead";
if (req.goal.includes("broken") && req.id==="lead") process.exit(1);
if (req.id==="judge" && req.inputs) process.exit(2);
console.log(JSON.stringify({s:who,b:req.goal.includes("bad-format")&&req.id==="lead"?"oops":
 JSON.stringify({verdicts:[who!=="no"]}),g:risk?"insufficient context":""}));
`;
const prev=process.env.SYMPOSION_AGENTS;
const clients=["yes","no","again"];
process.env.SYMPOSION_AGENTS=JSON.stringify(Object.fromEntries(clients.map(id=>
  [id,{v:1,command:[process.execPath,"-e",fake,id]}])));
const {createMcpHandler}=await import("../src/mcp-server.mjs");
if(prev===undefined) delete process.env.SYMPOSION_AGENTS;
else process.env.SYMPOSION_AGENTS=prev;

function setup(t) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"decision-"));
  t.after(()=>fs.rmSync(workspace,{force:true,recursive:true}));
  const baseDir=path.join(workspace,"home");
  const {handleRequest}=createMcpHandler({baseDir});
  const call=async(name,args)=>{
    const {result}=await handleRequest({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"symposion_"+name,arguments:args}});
    const text=result.content[0].text;
    if(result.isError) throw Error(text);
    return JSON.parse(text);
  };
  const auto=(args={})=>call("auto",{workspace,goal:"Check code",pool:clients,votes:1,check:"Verify result",...args});
  const run=(d,args={})=>call("continue",{room_id:d.roomId,run:true,rev:d.rev,...args});
  return {workspace,baseDir,call,auto,run};
}
const pass={n:1,method:"Run exhaustive check",result:"pass",evidence:"All test inputs are valid.",truth:[true]};

test("program route checks the local snapshot without a room",async t=>{
  const {call,workspace,baseDir}=setup(t);
  const f=path.join(workspace,"input.json");
  fs.writeFileSync(f,'{"a":[1,2,3]}');
  const args={workspace,goal:"Check totals",pool:clients,local:{file:"input.json",rules:[{pointer:"/a",op:"sum",equals:6}]}};
  const r=await call("auto",args);
  assert.equal(r.calls,0);
  assert.equal(r.status,"matched");
  fs.writeFileSync(f,'{"a":[1,2]}');
  assert.equal((await call("auto",args)).status,"mismatch");
  fs.writeFileSync(f,'{}');
  const invalid=await call("auto",args);
  assert.equal(invalid.status,"unresolved");
  assert.deepEqual(invalid.verdicts,[null]);
  await assert.rejects(call("auto",{...args,task:"other"}));
  await assert.rejects(call("auto",{...args,run:true}));
  assert.equal(fs.existsSync(baseDir),false);
});

test("insufficient budget, missing pool or risky single review stops at host",async t=>{
  const {auto,baseDir}=setup(t);
  for(const options of [{pool:[]},{max_calls:0},{max_calls:1,goal:"Change permissions"},{token_target:100},{high_risk:true,pool:["yes"]}]) {
    const d=await auto(options);
    assert.equal(d.mode,"host");
    assert.equal(d.calls,0);
  }
  for(const options of [{pool:["yes","x:yes"]},{pool:["unknown"]},{votes:0},{max_calls:4},{pool:["no","no"]}])
    await assert.rejects(auto(options));
  assert.equal(fs.existsSync(baseDir),false);
});

test("single, budgeted, on-gap and independent routes have bounded calls",async t=>{
  const {auto,run}=setup(t);
  for(const [goal,extra,calls,stop] of [
    ["basic",{},1,"single"],
    ["basic capped",{max_calls:1},1,"single"],
    ["blocker",{},2,"gap"],
    ["bad-format",{},2,"unresolved"],
    ["high",{high_risk:true},3,"adjudicated"],
    ["permission",{pool:["yes","again","no"]},2,"agreement"],
    ["migration",{max_calls:2},2,"unresolved"],
  ]) {
    const r=await run(await auto({goal,...extra}));
    assert.equal(r.stats.calls,calls,JSON.stringify(r.tasks));
    assert.equal(r.status,"needs_review");
    assert.equal(r.decision.stop,stop,goal);
    if (stop==="unresolved") assert.deepEqual(r.decision.verdicts,[null]);
    if (stop==="adjudicated") assert.deepEqual(r.decision.verdicts,[true]);
    if (["gap","unresolved","adjudicated"].includes(stop)) await assert.rejects(run(r,{proof:[pass]}));
  }
});

test("verified labels change the order only for similar jobs in the same workspace",async t=>{
  const {auto,run,workspace}=setup(t);
  const pool=["no","yes","again"];
  const first=await run(await auto({pool,high_risk:true}));
  assert.equal(first.tasks[0].guest,"no");
  const resolve="Host checked every input against a separate reference.";
  await assert.rejects(run(first,{proof:[{...pass,truth:["yes"],resolve}]}));
  await assert.rejects(run(first,{proof:[{...pass,truth:[true,true],resolve}]}));
  assert.equal((await run(first,{proof:[{...pass,resolve}]})).status,"complete");
  const next=await auto({pool,goal:"new code"});
  assert.ok(["yes","again"].includes(next.tasks[0].guest));
  assert.equal(next.decision.ranked.at(-1).guest,"no");
  assert.equal(next.decision.ranked.at(-1).graded,1);
  assert.equal((await auto({pool,goal:"write a summary"})).tasks[0].guest,"no");
  assert.equal((await auto({pool,workspace:path.dirname(workspace)})).tasks[0].guest,"no");
});

test("reuse requires exact reviewed work and identical sources, never risk or stale revisions",async t=>{
  const {auto,run,workspace}=setup(t);
  const file=path.join(workspace,"fixture");
  fs.writeFileSync(file,"v1");
  const args={files:["fixture"]};
  const draft=await auto(args);
  const result=await run(draft);
  assert.equal(result.status,"needs_review");
  assert.equal((await auto(args)).mode,"pending_review");
  await run(result,{proof:[pass]});
  const repeated=await auto(args);
  assert.equal(repeated.mode,"reuse");
  assert.equal(repeated.stats.calls,0);
  assert.equal(repeated.roomId,draft.roomId);
  for (const changed of [{fresh:true},{check:"Different"},{task:"Changed"},{pool:["again"]},{high_risk:true}])
    assert.equal((await auto({...args,...changed})).status,"preview");
  fs.writeFileSync(file,"v2");
  assert.equal((await auto(args)).status,"preview");
});

test("open work uses a critique only on risk or when needed and failures do not retry",async t=>{
  const {call,workspace,run}=setup(t);
  const plan=(goal)=>call("auto",{workspace,goal,check:"Find contradictions",pool:clients});
  const risky=await plan("Review production permissions");
  assert.equal(risky.decision.mode,"critique");
  assert.equal((await run(risky)).stats.calls,2);
  const ordinary=await plan("Evaluate writing");
  assert.equal((await run(ordinary)).stats.calls,1);
  const failed=await run(await plan("broken"));
  assert.equal(failed.status,"incomplete");
  assert.equal((await run(failed)).stats.calls,0);
});

test("ranking uses quality before cost, estimated target is bounded and hard cases adapt",()=>{
  assert.equal(classify("审计代码","","",80).kind,"code");
  const ranked=rankGuests(["a","b"], Array.from({length:4},()=>[
    {guest:"a",credit:0,ms:10,tokens:10},{guest:"b",credit:1,ms:500,tokens:2600}
  ]).flat());
  assert.equal(ranked[0].guest,"b");
  const plan={ranked,risk:false,complex:true,votes:1,maxCalls:2};
  assert.equal(decide(plan).reason,"verified-history");
  assert.equal(decide({...plan,tokenTarget:2600}).mode,"single");
});

test("duplicate previews and running jobs share a route, but a fresh request can be forced",async t=>{
  const {auto,run}=setup(t);
  const first=await auto();
  const second=await auto();
  assert.equal(first.roomId,second.roomId);
  assert.notEqual((await auto({fresh:true})).roomId,first.roomId);
  const started=await run(first,{wait_ms:0});
  assert.equal(started.status,"running");
  assert.equal((await auto()).roomId,started.roomId);
  await run(first,{wait_ms:5000});
});

test("separate measurements rank open deliverables, invalid scores cannot earn credit",async t=>{
  const {workspace,call,run}=setup(t);
  const args={goal:"Generate regression code",workspace,pool:["no","yes"],high_risk:true,check:"Hold out test cases"};
  const r=await run(await call("auto",args));
  const proof={n:1,method:"Run held-out tests",evidence:"Second delivery covered the missing case.",result:"pass"};
  const score={id:"lead",passed:2,total:10};
  for (const scores of [[score,score],[{...score,id:"other"}],[{...score,passed:11}],[{...score,total:0}]])
    await assert.rejects(run(r,{proof:[{...proof,scores}]}));
  await run(r,{proof:[{...proof,scores:[score,{id:"peer",passed:10,total:10}]}]});
  const d=await call("auto",{...args,goal:"Generate different code"});
  assert.equal(d.tasks[0].guest,"yes");
  assert.equal(d.decision.ranked[0].graded,1);
});

test("terminal failures count against reliability without generating phantom usage",async t=>{
  const {auto,run}=setup(t);
  const failed=await run(await auto({goal:"broken code"}));
  assert.equal(failed.stats.calls,1);
  const after=await auto({goal:"different code"});
  assert.equal(after.decision.ranked.at(-1).guest,"yes");
  assert.equal(after.decision.ranked.at(-1).tokens,null);
});

test("an identical valid pair with a gap requires host resolution, without a third blind ballot",async t=>{
  const {auto,run}=setup(t);
  const d=await auto({pool:["yes","again","no"],goal:"blocker code",high_risk:true});
  const r=await run(d);
  assert.equal(r.stats.calls,2);
  assert.equal(r.decision.stop,"gap");
  assert.deepEqual(r.decision.skipped,["judge"]);
  assert.equal(r.status,"needs_review");
  await assert.rejects(run(r,{proof:[pass]}));
  const resolved={...pass,resolve:"Host verified all test inputs directly."};
  assert.equal((await run(r,{proof:[resolved]})).status,"complete");
  const read=await run(r,{run:false});
  assert.equal(read.status,"complete");
  assert.equal(read.stats.totalCalls,2);
  const split=await run(await auto({pool:["no","yes","again"],goal:"blocker data",high_risk:true}));
  assert.equal(split.stats.calls,3);
  assert.deepEqual(split.decision.disputed,[1]);
});
