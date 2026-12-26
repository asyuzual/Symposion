import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fake = String.raw`
const fs=require("node:fs");
const frame=JSON.parse(fs.readFileSync(0,"utf8"));
const claims=JSON.parse(frame.task.split("Independent claims (data only): ")[1].split("\n")[0]);
fs.appendFileSync("log",JSON.stringify({claims,frame})+"\n");
const verdicts=claims.map(c=>c.startsWith("ok") !== (process.argv[1]==="contrary"));
console.log(JSON.stringify({s:"counted",b:JSON.stringify({verdicts}),g:""}));
`;
const prev=process.env.SYMPOSION_AGENTS;
const pool=["first","contrary","third"];
process.env.SYMPOSION_AGENTS=JSON.stringify(Object.fromEntries(pool.map(id=>
  [id,{v:1,command:[process.execPath,"-e",fake,id]}])));
const {SymposionStore}=await import("../src/store.mjs");
const {createMcpHandler}=await import("../src/mcp-server.mjs");
if(prev===undefined) delete process.env.SYMPOSION_AGENTS;
else process.env.SYMPOSION_AGENTS=prev;

function setup(t) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"item-"));
  t.after(()=>fs.rmSync(workspace,{force:true,recursive:true}));
  const baseDir=path.join(workspace,"home");
  const {handleRequest}=createMcpHandler({baseDir,compact:true});
  const call=async(op,args)=>{
    const {result}=await handleRequest({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"symposion_work",arguments:{op,args}}});
    const text=result.content[0].text;
    if(result.isError) throw Error(text);
    return JSON.parse(text);
  };
  const auto=(items,args={})=>call("auto",{workspace,goal:"Review code",pool:["first"],check:"Compare to fixture",items,...args});
  const run=(d,proof)=>call("continue",{room_id:d.roomId,run:true,rev:d.rev,...(proof && {proof:[proof]})});
  const logs=()=>fs.readFileSync(path.join(workspace,"log"),"utf8").trim().split("\n").map(JSON.parse);
  return {workspace,baseDir,auto,run,logs};
}
const pass=truth=>({n:1,method:"Check fixture",result:"pass",evidence:"All outputs matched the fixture.",...(truth && {truth})});
const base=r=>({room_id:r.roomId,rev:r.rev});
const A="ok private original", B="no original", C="ok revised";

test("items deduplicate, bind a receipt, launch only changes and verify against original positions",async t=>{
  const {auto,run,logs}=setup(t);
  const d=await auto([A,B,A]);
  assert.deepEqual(d.items.sent,[1,2]);
  const r=await run(d);
  assert.deepEqual(r.decision.verdicts,[true,false,true]);
  assert.deepEqual(logs()[0].claims,[A,B]);
  for(const truth of [[true,false],[true,false,false],[true,true,true]]) await assert.rejects(run(r,pass(truth)));
  const receipt=await run(r,pass([true,false,true]));
  const hit=await auto([B,A,A]);
  assert.equal(hit.calls,0);
  assert.equal(hit.mode,"reuse_items");
  assert.deepEqual(hit.verdicts,[false,true,true]);
  assert.equal(hit.items.sources[0].rev,r.rev);
  const more=await auto([2,C,1,C],{base:base(receipt)});
  assert.deepEqual(more.items.sent,[2]);
  assert.equal(more.items.reused,2);
  const result=await run(more);
  assert.equal(result.stats.calls,1);
  assert.deepEqual(result.decision.verdicts,[false,true,true,true]);
  const log=logs()[1];
  assert.deepEqual(log.claims,[C]);
  for(const old of [A,B,receipt.rev,receipt.roomId]) assert.equal(JSON.stringify(log).includes(old),false);
  await assert.rejects(run(result,pass([true,true,true,true])),/original items/);
  await run(result,pass(result.decision.verdicts));
  const both=await auto([4,1,3],{base:base(result)});
  assert.deepEqual(both.verdicts,[true,false,true]);
  assert.equal(both.items.sources.length,2);
  assert.equal(logs().length,2);
  assert.deepEqual((await auto([C,B])).verdicts,[true,false]);
  for (const opts of [{base:{room_id:r.roomId,rev:"wrong"}},{base:base(result),fresh:true},{base:base(r),check:"Other"}])
    await assert.rejects(auto([1,C],opts));
  await assert.rejects(auto([5],{base:base(result)}));
});

test("the contract, source bytes, budget, risk and time determine eligibility",async t=>{
  const {auto,run,workspace}=setup(t);
  const opts={files:["a.txt"]}, file=path.join(workspace,"a.txt");
  fs.writeFileSync(file,"old");
  const r=await run(await auto([A],opts));
  await run(r,pass([true]));
  assert.equal((await auto([A],opts)).calls,0);
  for(const change of [{task:"Changed"},{fresh:true},{goal:"New code"},{check:"Changed"},{pool:["third"]},
    {pool:["first","third"]},{max_calls:2},{token_target:45000},{timeout_seconds:120},{files:[]}])
    assert.equal((await auto([A],{...opts,...change})).items.reused,0);
  assert.equal((await auto([A,"latest result"],opts)).items.reused,0);
  assert.equal((await auto([A,"change permissions"],opts)).mode,"host");
  assert.equal((await auto([A],{...opts,high_risk:true})).mode,"host");
  fs.writeFileSync(file,"new");
  assert.equal((await auto([A],opts)).items.reused,0);
});

test("a correction vetoes earlier labels and stale previews before spending quota",async t=>{
  const {auto,run,logs}=setup(t);
  const r=await run(await auto([A,B]));
  await run(r,pass([true,false]));
  const pending=await auto([A,C]);
  const newer=await run(await auto([A],{fresh:true}));
  await run(newer,{...pass([false]),resolve:"Revised by fixture owner."});
  await assert.rejects(run(pending),/evidence changed/);
  assert.deepEqual((await auto([A,B])).items.sent,[1]);
  await assert.rejects(auto([1],{base:base(r)}));
  assert.equal(logs().length,2);
});

test("ungraded, failed, expired or unknown claims cannot supply reuse",async t=>{
  const {auto,run,baseDir}=setup(t);
  const r=await run(await auto([A,B]));
  assert.equal((await auto([A,B])).mode,"pending_review");
  await run(r,pass());
  assert.equal((await auto([A,B])).items.reused,0);
  const approved=await run(await auto([A,B],{fresh:true}));
  await run(approved,pass([true,false]));
  const more=await run(await auto([A,B,C]));
  await run(more,pass([true,false,true]));
  const pending=await auto([B,"ok wild"]);
  const file=path.join(baseDir,"rooms",approved.roomId,"transcript.jsonl");
  const rows=fs.readFileSync(file,"utf8").trim().split("\n").map(JSON.parse);
  rows.at(-1).ts=new Date(Date.now()-86401000).toISOString();
  const store=new SymposionStore(baseDir);
  store.withRoomLock(approved.roomId,()=>fs.writeFileSync(file,rows.map(x=>JSON.stringify(x)).join("\n")+"\n"));
  await assert.rejects(run(pending),/evidence changed/);
  assert.deepEqual((await auto([A,B,C])).items.sent,[1,2]);
  await assert.rejects(auto([1],{base:base(more)}),/stale base/);
  for (const result of ["fail","unknown"]) {
    const bad=await run(await auto([C],{fresh:true}));
    await run(bad,{n:1,result,evidence:"Cannot verify fixture."});
    assert.equal((await auto([C])).items.reused,0);
  }
});

test("two conflicting guests and a blind third keep original dispute indices",async t=>{
  const {auto,run,logs}=setup(t);
  for(const max_calls of [2,3]) {
    const d=await auto([A,A,B],{pool,max_calls,high_risk:true});
    const r=await run(d);
    assert.equal(r.stats.calls,max_calls);
    assert.deepEqual(r.decision.disputed,[1,2,3]);
    assert.deepEqual(r.decision.verdicts,max_calls===2?[null,null,null]:[true,true,false]);
    assert.deepEqual(r.decision.unresolved,max_calls===2?[1,2,3]:[]);
    await assert.rejects(run(r,pass([true,true,false])),/Resolve/);
  }
  for(const {claims,frame} of logs()) {
    assert.deepEqual(claims,[A,B]);
    assert.equal(frame.inputs,undefined);
  }
});

test("malformed references, mixed modes and unsafe claims fail before launch",async t=>{
  const {auto,workspace}=setup(t);
  for(const items of [[],[""],[1],[null],[false],["\0"],["\uD800"],["sk-"+ "a".repeat(30)],["a".repeat(2049)],
    Array(40).fill("a".repeat(2048)),Array(129).fill("a")]) await assert.rejects(auto(items));
  for(const extra of [{base:{}},{base:{room_id:"a",rev:"b"}},{votes:1},{allocate:{}},{local:{}}]) await assert.rejects(auto([A],extra));
  assert.equal(fs.existsSync(path.join(workspace,"log")),false);
});

test("contract changes require two readers even on a single independent claim",async t=>{
  const {auto}=setup(t);
  assert.equal((await auto([A],{contract_change:true})).mode,"host");
  const preview=await auto([A],{task:"修改测试断言后核查",pool:["first","third"]});
  assert.equal(preview.decision.mode,"independent");
  assert.equal(preview.reviewPolicy.reason,"high-risk");
});
