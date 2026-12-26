import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {SymposionStore} from "../src/store.mjs";
import {dispatchTeam} from "../src/team-mcp.mjs";
import {expandCompact} from "../src/compact-mcp.mjs";
import {autoTool} from "../src/adaptive.mjs";
import {finish, reserve} from "../src/relay.mjs";

const blocks=[
  {id:"rule",kind:"rule",value:"A".repeat(600),needs:["ref"]},
  {id:"ref",kind:"archive",value:"Policy source"},
  {id:"ticket",kind:"pending",value:"Confirm the count"},
  {id:"priorFailure",kind:"failure",value:"No estimate"},
  {id:"fruit",kind:"task",tags:["pear"],value:"Pick a fruit",needs:["count"]},
  {id:"count",kind:"evidence",value:"Three"},
  {id:"color",kind:"task",value:"Choose a color"},
  {id:"record",kind:"archive",value:"Old note"},
];
const result={status:"complete",answer:"green",ms:15,session:"worker-secret-id",
  usage:{inputTokens:3000,cachedInputTokens:1000,outputTokens:80}};
function setup(t) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"relay-test-"));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true,maxRetries:3}));
  const store=new SymposionStore(path.join(workspace,"store"));
  const args=(action,q={},goal="resume")=>({workspace,goal,relay:{action,name:"sample",...q}});
  const dispatch=input=>{
    const {name,args}=expandCompact([autoTool],"symposion_work",{op:"auto",args:input});
    return dispatchTeam(new SymposionStore(store.baseDir),new Map(),name,args);
  };
  const call=(action,q,goal)=>dispatch(args(action,q,goal));
  const plan=(q={})=>call("plan",{check:"One word",ask:"pear",put:blocks,...q},"Choose");
  const next=(rev,q={})=>call("plan",{rev,ask:"pear",...q});
  const ack=({rev,packet:{view}},receiver="local")=>call("ack",{rev,view,receiver});
  const claim=rev=>reserve(store,args("run",{rev}));
  return {workspace,store,args,dispatch,call,plan,next,ack,claim};
}

test("compact MCP plans locally, recovers the preview and fetches hidden data without acknowledgement",async t=>{
  const {plan,call,next}=setup(t);
  const p=await plan({receiver:"local"});
  assert.equal(p.calls,0);
  assert.deepEqual(p.packet.put.map(b=>b.id),["count","fruit","priorFailure","ref","rule","ticket"]);
  assert.deepEqual(p.hidden,["color","record"]);
  assert.equal(p.delivery,"snapshot");
  assert.deepEqual((await call("read")).packet,p.packet);
  assert.deepEqual((await call("fetch",{id:"record"})).block,blocks.at(-1));
  await assert.rejects(call("fetch",{id:"missing"}),/Unknown/);
  await assert.rejects(call("run",{rev:p.rev}),/guest/);
  const again=await next(p.rev,{receiver:"local"});
  assert.equal(again.delivery,"snapshot");
  assert.notEqual(again.rev,p.rev);
  await assert.rejects(call("read",{rev:p.rev}),/revision/);
  assert.deepEqual((await next(again.rev,{all:true})).hidden,[]);
});

test("local deltas require the same explicit receiver, revision and view and reconstruct the selected snapshot",async t=>{
  const {plan,ack,next,call}=setup(t);
  const receiver="local";
  const p=await plan({receiver});
  await assert.rejects(ack(p,"other"),/receiver/);
  await assert.rejects(call("ack",{receiver,view:p.packet.view}),/revision/);
  await assert.rejects(call("ack",{receiver,rev:p.rev,view:"wrong"}),/view/);
  assert.equal((await ack(p)).status,"acknowledged");
  assert.equal((await ack(p)).status,"acknowledged");
  const delta=await next(p.rev,{ask:"color",receiver});
  assert.equal(delta.delivery,"delta");
  assert.equal(delta.decision.boundary,true);
  assert.equal(delta.packet.base,p.packet.view);
  assert.deepEqual(delta.packet.drop,["count","fruit"]);
  assert.deepEqual(delta.packet.put,[blocks[6]]);
  const state=new Map(p.packet.put.map(b=>[b.id,b]));
  for(const id of delta.packet.drop) state.delete(id);
  for(const b of delta.packet.put) state.set(b.id,b);
  await ack(delta);
  const fresh=await next(delta.rev,{ask:"color",receiver:"new"});
  assert.equal(fresh.delivery,"snapshot");
  assert.equal(fresh.packet.view,delta.packet.view);
  assert.deepEqual(new Map(fresh.packet.put.map(b=>[b.id,b])),state);
  await ack(fresh,"new");
  const absent=await next(fresh.rev,{ask:"color"});
  assert.equal(absent.delivery,"snapshot");
  await assert.rejects(ack(absent,"new"),/receiver/);
});

test("corrections survive every patch verbatim, widen selection and replace the earlier correction",async t=>{
  const {plan,ack,next}=setup(t);
  const receiver="local";
  const correction="  Include color exactly.\n";
  const p=await plan({receiver});
  await ack(p);
  const d=await next(p.rev,{receiver,correction});
  const check=({packet})=>{
    assert.equal(packet.put.find(b=>b.id==="correction").value,correction);
  };
  check(d);
  assert(d.packet.put.some(b=>b.id==="color"));
  await ack(d);
  const d2=await next(d.rev,{receiver});
  check(d2);
  await ack(d2);
  const changed=await next(d2.rev,{receiver,correction:"改用中文",compacted:true});
  assert.equal(changed.decision.reason,"compacted");
  assert.equal(changed.delivery,"snapshot");
  assert(!JSON.stringify(changed).includes("Include color"));
  assert.equal(changed.packet.put.find(b=>b.id==="correction").value,"改用中文");
});

test("hidden and protected dependencies are never stale, discarded or partially committed",async t=>{
  const {plan,call,next}=setup(t);
  const {rev}=await plan({ask:"color"});
  for(const id of ["count","ref"]){
    const b=blocks.find(b=>b.id===id);
    await assert.rejects(next(rev,{put:[{...b,value:"changed"}]}),/Stale/);
    assert.equal((await call("fetch",{id})).block.value,b.value);
  }
  const cycle={...blocks.at(-1),needs:["record"]};
  await assert.rejects(next(rev,{put:[cycle]}),/Cyclic/);
  await assert.rejects(next(rev,{put:[{...cycle,needs:["absent"]}]}),/Missing/);
  await assert.rejects(next(rev,{check:"New contract"}),/Contract/);
  await assert.rejects(next(rev,{limit:1}),/limit/);
  await assert.rejects(next(rev,{correction:"sk-"+"a".repeat(30)}),/secrets/);
  assert.equal((await call("read")).rev,rev);
  const ok=await next(rev,{put:[{...blocks[5],value:"updated"},blocks[4]]});
  assert.equal(ok.packet.put.find(b=>b.id==="count").value,"updated");
  await assert.rejects(next(rev),/revision/);
});

test("reservation, publication and replay are revision-bound and never disclose session data",async t=>{
  const {store,plan,next,claim,call,ack}=setup(t);
  const p=await plan({guest:"claude"});
  await assert.rejects(ack(p),/receiver/);
  await assert.rejects(call("run"),/Approve/);
  await assert.rejects(call("run",{rev:"wrong"}),/revision/);
  const job=claim(p.rev);
  assert.equal(job.status,"reserved");
  assert.equal(job.timeoutMs,p.deadline.ms);
  assert.equal(claim(p.rev).status,"running");
  await assert.rejects(next(p.rev),/running/);
  assert.throws(()=>finish(store,{...job,stamp:"no"},result),/Stale/);
  assert.equal(finish(store,job,result).status,"complete");
  assert.throws(()=>finish(store,job,result),/Stale/);
  const replay=await call("run",{rev:p.rev});
  assert.equal(replay.answer,"green");
  assert.equal(replay.history.length,1);
  assert.deepEqual(replay.history[0].usage,result.usage);
  assert(!JSON.stringify(replay).includes(job.stamp));
  assert(!JSON.stringify(replay).includes(result.session));
  const d=await next(p.rev);
  assert.equal(d.delivery,"delta");
  const again=claim(d.rev);
  assert.equal(again.session,result.session);
  assert.equal(again.stamp,job.stamp);
  const failed=finish(store,again,{status:"failed",error:"Invalid relay reply.",ms:26,usage:null});
  assert.equal(failed.status,"failed");
  assert.equal(failed.answer,undefined);
  assert.equal(failed.previous.answer,"green");
  assert.equal(failed.history.length,2);
  assert.equal((await call("run",{rev:d.rev})).status,"failed");
  const fresh=await next(d.rev);
  assert.equal(fresh.delivery,"snapshot");
  assert.notEqual(claim(fresh.rev).stamp,job.stamp);
});

test("cross-client handoff preserves progress locally and discloses answers only with explicit current carry",async t=>{
  const {store,plan,claim,next,call}=setup(t);
  const {rev}=await plan({guest:"claude"});
  finish(store,claim(rev),result);
  const p=await next(rev,{guest:"codex"});
  assert.equal(p.delivery,"snapshot");
  assert.deepEqual(p.progress,{rev,canCarry:true});
  assert(!JSON.stringify(p).includes("green"));
  assert.equal((await call("read")).previous.answer,"green");
  const c=await next(p.rev,{carry:true});
  assert.deepEqual(c.packet.put.at(-1),{id:"previous",kind:"evidence",value:"green"});
  await assert.rejects(next(c.rev,{correction:"Use red",carry:true}),/Revalidate/);
  const changed=await next(c.rev,{correction:"Use red"});
  assert(!JSON.stringify(changed).includes("green"));
  assert.equal(changed.progress.canCarry,false);
  await assert.rejects(next(changed.rev,{carry:true}),/Revalidate/);
  finish(store,claim(changed.rev),{...result,session:null,answer:"red"});
  assert.equal((await call("read")).previous,undefined);
  assert.equal((await next(changed.rev)).delivery,"snapshot");
});

test("automatic rotation acts on measured window, turn count, warm cache and task boundaries",async t=>{
  const {plan,store,claim,next}=setup(t);
  let p=await plan({guest:"claude"});
  for(const n of [400,1600,6000]){
    finish(store,claim(p.rev),{...result,usage:{inputTokens:n,cachedInputTokens:0,outputTokens:40}});
    p=await next(p.rev,{limit:10000,ask:n===6000?"color":"pear"});
  }
  assert.equal(p.decision.reason,"positive_roi");
  assert.equal(p.decision.heuristic,true);
  assert.equal(p.delivery,"snapshot");
  const fresh=claim(p.rev);
  assert.equal(fresh.session,null);
  finish(store,fresh,{...result,compacted:true});
  p=await next(p.rev);
  assert.equal(p.decision.reason,"compacted");
  assert.equal(p.delivery,"snapshot");
});

test("reject mixed actions, invalid fields, workspace mismatch and corrupt state before any launch",async t=>{
  const {plan,call,store,args,dispatch}=setup(t);
  for(const q of [{guest:"unknown"},{guest:"claude",receiver:"test"},{action:"bad"},
    {put:[{...blocks[0],kind:"unknown"}]},{all:1},{remaining:-1},{receiver:"bad/path"}])
    await assert.rejects(plan(q));
  const {rev}=await plan({guest:"gemini:antigravity:gemini-4-carbon-medium"});
  await assert.rejects(dispatch({...args("run",{rev}),wake:{}}),/fields/);
  await assert.rejects(call("run",{rev,guest:"claude"}),/fields/);
  await assert.rejects(dispatch({...args("read"),workspace:store.baseDir}),/Unknown/);
  const dir=path.join(store.baseDir,"relays");
  const file=path.join(dir,fs.readdirSync(dir)[0]);
  const record=JSON.parse(fs.readFileSync(file));
  record.value.packet.ask="Changed";
  fs.writeFileSync(file,JSON.stringify(record));
  await assert.rejects(call("run",{rev}),/Invalid state/);
});

test("four local acknowledgements rotate at a measured task boundary without a manual hint",async t=>{
  const {plan,ack,next}=setup(t);
  const receiver="local";
  let p=await plan({receiver});
  let window=0;
  for(let i=0;i<4;i++){
    window+=Math.ceil(p.promptBytes/3);
    await ack(p);
    if(i===3) break;
    p=await next(p.rev,{receiver,ask:"pear "+"detail ".repeat(120)});
    assert.equal(p.delivery,"delta");
  }
  const switched=await next(p.rev,{receiver,ask:"color",limit:Math.ceil(window*1.5)});
  assert.equal(switched.decision.boundary,true);
  assert.equal(switched.decision.reason,"positive_roi");
  assert.equal(switched.delivery,"snapshot");
  assert(!switched.packet.base);
  assert.deepEqual(switched.packet.put.map(b=>b.id),["color","priorFailure","ref","rule","ticket"]);
  await ack(switched);
  assert.equal((await next(switched.rev,{receiver,ask:"color"})).delivery,"delta");
});
