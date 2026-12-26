import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {createMcpHandler} from "../src/mcp-server.mjs";
import {workMemory} from "../src/work-memory.mjs";
import {SymposionStore} from "../src/store.mjs";
import {memoryCall} from "../src/lab.mjs";
import {invest} from "../src/invest.mjs";
import {performShift,prepareShift} from "../src/shift.mjs";
const step=(id,x={})=>({id,task:"Compute "+id,...x});
const open=steps=>({action:"open",check:"Use exact integers",steps});
const read={action:"resume"};
const take=(v,owner="alice")=>({action:"take",rev:v.rev,owner});
const write=(m,value)=>({action:"finish",rev:m.rev,owner:m.lease.owner,epoch:m.lease.epoch,value});
function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-test-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const baseDir=path.join(root,"store");
  const store=new SymposionStore(baseDir);
  const m=(q,name="demo",internal=false)=>memoryCall(store,root,q?.action==="open"?"job":"resume",name,q,internal);
  async function rpc(a){
    // Drop the old process state on every invocation.
    const {handleRequest}=createMcpHandler({baseDir,compact:true});
    const args={workspace:root,goal:"resume",...a};
    const {result,error}=await handleRequest({id:1,jsonrpc:"2.0",method:"tools/call",params:{
      name:"symposion_work",arguments:{op:"auto",args}}});
    if(error||result.isError)throw Error(error?.message??result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const cli=name=>JSON.parse(spawnSync(process.execPath,["bin/symposion.mjs","wake",...(name?[name]:[]),"--workspace",root,"--home",baseDir],{encoding:"utf8"}).stdout);
  return {root,baseDir,m,store,rpc,cli};
}
test("fresh compact MCP and cold CLI recover only named dependencies without answer keys",async t=>{
  const {rpc,cli}=setup(t);
  const call=(request,goal="resume")=>rpc({goal,lab:{op:"memory",name:"job",request}});
  const a=await call(open([step("a",{expect:{y:2,x:1}}),step("b"),step("c",{needs:["a"]})]),"objective");
  assert(!JSON.stringify(a).includes("expect"));
  assert.equal(cli().goal,"objective");
  const b=await call(take(a));
  await assert.rejects(call(write(b,0)),/frozen/);
  const c=await call(write(b,{x:1,y:2}));
  assert.equal(c.next.inputs.length,0);
  const d=await call(take(c,"bob"));
  const e=await call(write(d,"private-note"));
  assert.deepEqual(e.next.inputs.map(x=>x.id),["a"]);
  assert(!JSON.stringify(cli("job")).includes("private-note"));
  await assert.rejects(call(read,"different"),/immutable/);
  await assert.rejects(call({action:"reserve"}));
  await assert.rejects(call({action:"plan"}));
});
test("a released or expired writer cannot commit after a takeover",t=>{
  const {root}=setup(t);
  let prev;
  function go(q,now){const r=workMemory(root,"id","job",q,structuredClone(prev),{now});prev=r.state;return r.result;}
  const a=go(open([step("work")]),0);
  const b=go({...take(a),ttl_ms:1000},20);
  assert.throws(()=>go(take(b,"bob"),99));
  assert.throws(()=>go(write(b,1),1020));
  const c=go(take(b,"bob"),1020);
  assert.throws(()=>go({...write(b,1),rev:c.rev},1021));
  const d=go({action:"yield",owner:"bob",epoch:c.lease.epoch,rev:c.rev,notes:"Waiting for evidence"},1022);
  assert.equal(d.notes,"Waiting for evidence");
  const e=go(take(d),1023);
  assert.equal(e.lease.epoch,3);
  assert.equal(go(write(e,2),1024).status,"complete");
});
test("invalidating a changed source reopens only affected work and retains independent receipts",t=>{
  const {m,root}=setup(t);
  const file=path.join(root,"data");
  fs.writeFileSync(file,"one");
  let r=m(open([step("a",{files:["data"]}),step("b"),step("c",{needs:["a"]})]));
  for(const k of ["x","y","z"])r=m(write(m(take(r)),k));
  fs.writeFileSync(file,"two");
  r=m(read);assert.deepEqual(r.changed.steps,["a","c"]);assert(!r.results);
  assert.throws(()=>m(take(r)));
  r=m({action:"refresh",rev:r.rev});
  assert.deepEqual(r.finished,["b"]);
  r=m(write(m(take(r)),"correct"));
  assert.equal(r.next.inputs[0].value,"correct");
  assert.throws(()=>m(open([step("z",{files:["../.bad"]})]),"newjob"));
});
test("unknown effect survives lease loss, requires positive evidence and never repeats after invalidation",t=>{
  const {root,m,cli}=setup(t);
  fs.writeFileSync(path.join(root,"data"),"one");
  let r=m(take(m(open([step("send",{effect:true,files:["data"]})]))));
  assert.throws(()=>m(write(r,"sent")));
  r=m({action:"intend",owner:"alice",epoch:r.lease.epoch,rev:r.rev});
  const p=cli();
  assert.equal(r.pending.key,p.pending.key);
  assert.throws(()=>m(take(p)));
  assert.throws(()=>m({action:"resolve",rev:p.rev,outcome:"absent",key:p.pending.key}));
  const q={action:"resolve",rev:p.rev,outcome:"applied",evidence:"external receipt 12",key:p.pending.key,value:{id:12}};
  assert.equal(m(q).status,"complete");assert.throws(()=>m(q));
  fs.writeFileSync(path.join(root,"data"),"changed");
  assert.throws(()=>m({action:"refresh",rev:m(read).rev}),/effect/);
});
test("an explicit negative acknowledgement retains the idempotency key",t=>{
  const {m}=setup(t);
  const start=r=>m({action:"intend",owner:"alice",epoch:r.lease.epoch,rev:r.rev});
  const a=start(m(take(m(open([step("issue",{effect:true})])))));
  const b=m({action:"resolve",rev:a.rev,outcome:"absent",evidence:"lookup returned not submitted",key:a.pending.key});
  assert.equal(start(m(take(b))).pending.key,a.pending.key);
});
test("cold discovery never guesses between jobs, or leaks into another workspace",t=>{
  const {root,m,store,cli}=setup(t);
  assert.equal(cli().status,"idle");
  m(open([step("a")]));m(open([step("b")]),"two");
  assert.equal(cli().status,"choose");
  const sub=path.join(root,"other");fs.mkdirSync(sub);
  assert.equal(memoryCall(store,sub,"resume",undefined,read).status,"idle");
  assert.throws(()=>m(open([step("a")])));assert.throws(()=>m(open([step("x",{needs:["unknown"]})]),"bad"));
});
test("untrusted or wrong team results stay pending, no hidden retry",t=>{
  const {root}=setup(t);
  const run=(q,s,receipt)=>workMemory(root,"scope","goal",q,s,{readTeam:()=>receipt});
  const s=run(open([step("x",{expect:"answer"})])).state;
  const r=run({action:"reserve",rev:s.rev,room:"work",guest:"claude"},s).state;
  const a=run(read,r,{room:"work",seq:1,value:"bad"});
  assert.equal(a.result.pending.review.reason,"rejected");
  assert.throws(()=>run(take(a.result),a.state));
  assert.equal(run(read,a.state,{room:"work",seq:1,value:"bad"}).write,false);
  const retry=run({action:"resolve",rev:a.result.rev,key:a.result.pending.key,outcome:"rejected",evidence:"wrong value"},a.state);
  assert.equal(retry.result.status,"ready");
});
const count=(n,cached=0)=>({input:n,cached,output:0});
const opt={id:"localTool",kind:"build",setup:count(900),per_run:count(0),tested:5,passed:5,risk_bp:0};
const cost={baseline:count(1000),runs:10,options:[opt]};
test("budget gate rejects speculative work, wrong answers, repeated fallback and stale cache assumptions",async t=>{
  const {rpc,m}=setup(t);
  assert.equal((await rpc({lab:{op:"invest",request:cost}})).chosen,"localTool");
  for(const x of [{runs:1},{options:[{...opt,passed:4}]},{options:[{...opt,risk_bp:1}]},
    {sunk:count(101)},{baseline:count(1000,500)},{baseline:{input:1000,output:0}}])
    assert.equal(invest({...cost,...x}).decision,"direct");
  const reuse={...opt,id:"old",kind:"reuse",setup:count(0),per_run:count(10)};
  assert.equal(invest({...cost,options:[opt,reuse]}).chosen,"old");
  assert.throws(()=>invest({...cost,runs:1.2}));
  assert.throws(()=>invest({...cost,options:[opt,opt]}));
  const r={...open([step("x",{option:"localTool"})]),investment:{...cost,runs:1}};
  assert.throws(()=>m(r),/rejected/);
  assert.equal(m({...r,investment:cost}).investment.decision,"build");
});
const program={nodes:[{id:"x",op:"read",file:"test.json"},{id:"n",op:"sum",input:"x"}],outputs:["n"]};
test("bounded shift binds itinerary and verifies local work before any next model",async t=>{
  const {m,root,store}=setup(t);
  fs.writeFileSync(path.join(root,"test.json"),"[3,4]");
  const a=step("add",{files:["test.json"],program,expect:{n:7}});
  m(open([a,step("report",{needs:["add"]})]));
  const args={workspace:root,goal:"resume",wake:{name:"demo",guests:["local","claude"],budget:1000}};
  const plan=prepareShift(store,args);
  args.wake.run=true;args.wake.rev=plan.rev;
  await assert.rejects(performShift(store,{...args,wake:{...args.wake,budget:2000}},()=>{}));
  let calls=0;
  const r=await performShift(store,args,async (x,st)=>{
    assert.equal(x.next.inputs[0].value.n,7);
    calls++;return {room:"result",memory:m(write(m(take(x,st.guest)),"ok")),cost:200};
  });
  assert.equal(r.status,"complete");assert.equal(calls,1);assert.equal(r.cost,200);
  await assert.rejects(performShift(store,args,()=>{}));
  assert.throws(()=>m(open([step("other",{program})]),"bad"));
});
test("a spent shift pauses before another paid task and an unchecked result cannot trigger another model",async t=>{
  const {m,root,store}=setup(t);
  m(open([step("a",{expect:1}),step("b")]));
  const args={workspace:root,goal:"resume",wake:{name:"demo",guests:["claude","codex"],budget:100}};
  const plan=prepareShift(store,args);
  args.wake.run=true;args.wake.rev=plan.rev;
  const r=await performShift(store,args,async x=>({room:"first",memory:m(write(m(take(x)),1)),cost:101}));
  assert.equal(r.rooms.length,1);assert.equal(r.status,"ready");
  m(open([step("a"),step("b")]),"two");
  assert.throws(()=>prepareShift(store,{...args,wake:{...args.wake,name:"two"}}),/acceptance/);
});
test("auto recovers the sole open workflow and does not launch clients",async t=>{
  const {rpc,m}=setup(t);
  assert.equal((await rpc({})).status,"idle");
  const h=m(open([step("resumeMe")]));
  const r=await rpc({});
  assert.equal(r.rev,h.rev);assert.equal(r.calls,0);assert.equal(r.name,"demo");
});
