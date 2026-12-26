import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {SymposionStore} from "../src/store.mjs";
import {createMcpHandler} from "../src/mcp-server.mjs";
import {chat} from "../src/chat.mjs";
import {planTeam,claimTeam} from "../src/team-plan.mjs";
import {trackAttempt} from "../src/usage.mjs";
import {relay,reserve,finish} from "../src/relay.mjs";

const zero={input:0,cached:0,output:0};
const usage={inputTokens:102,cachedInputTokens:10,outputTokens:8};

function fixture(t){
  const workspace=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"symposion-books-integration-")));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const baseDir=path.join(workspace,"home"),store=new SymposionStore(baseDir);
  const {handleRequest}=createMcpHandler({baseDir,compact:true});
  async function call(lab,extra={}){
    const args={workspace,goal:"resume",...(lab&&{lab}),...extra};
    const params={name:"symposion_work",arguments:{op:"auto",args}};
    const {result}=await handleRequest({jsonrpc:"2.0",id:1,method:"tools/call",params});
    if(result.isError)throw Error(result.content[0].text);
    const data=JSON.parse(result.content[0].text);
    assert.equal(data.calls,0);
    return data;
  }
  const report=(action="report",opts={})=>call({op:"books",request:{action}},opts);
  const ask=(text,dispatch=()=>assert.fail("Unexpected launch"))=>
    chat(store,new Map(),{workspace,goal:"resume",chat:{text}},dispatch,true);
  const write=(file,x)=>{
    const target=path.join(workspace,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,JSON.stringify(x));
  };
  const cli=(text,...flags)=>{
    const r=spawnSync(process.execPath,["bin/symposion.mjs","chat",text,
      "--home",baseDir,"--workspace",workspace,...flags],{encoding:"utf8",
      env:{HOME:workspace,PATH:workspace},timeout:10000});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  };
  const ledger=folder=>{
    const dir=path.join(baseDir,folder);
    return fs.readdirSync(dir).map(f=>fs.readFileSync(path.join(dir,f),"utf8")).join("");
  };
  return {workspace,store,call,ask,report,write,cli,ledger};
}

test("confirmed learning and method runs accrue costs once, including failed verification",async t=>{
  const {store,call,ask,write,report,cli,ledger}=fixture(t);
  write("a/x.json",[1,2]);write("b/x.json",[4,5]);write("x.json",[2,7]);
  const goal="PRIVATE_GOAL",name="Tally";
  const lab={op:"learn",name,check:"PRIVATE_CHECK",files:["x.json"],
    fixtures:[{dir:"a",expect:{n:3}},{dir:"b",expect:{n:9}}],
    candidates:[{id:"sum",program:{nodes:[{op:"read",id:"x",file:"x.json"},
      {op:"sum",input:"x",id:"n"}],outputs:["n"]}}],
    host:{input:30,cached:5,output:1},baseline:{input:299,cached:20,output:1}};
  const {rev}=await call(lab,{goal});
  assert.equal((await report()).research.count,0);
  assert.equal((await call({...lab,rev,run:true},{goal})).status,"learned");
  await assert.rejects(call({...lab,rev,run:true},{goal}));
  assert.deepEqual((await ask(goal)).outputs,{n:9});
  assert.equal((await ask("/继续")).saved,true);
  const run=expect=>call({op:"run",name,rev,host:zero,expect},{goal});
  write("x.json",[5,4]);
  assert.equal((await run({n:9})).status,"verified");
  write("x.json",[2,6]);
  assert.equal((await run({n:7})).status,"paused");
  await assert.rejects(run({n:9}));
  const r=await report();
  assert.equal(r.research.count,1);
  assert.equal(r.research.total,31);
  assert.equal(r.operations.count,3);
  assert.equal(r.operations.verified,1);
  assert.equal(r.operations.failed,1);
  assert.equal(r.operations.total,0);
  assert.doesNotMatch(ledger("books"),/PRIVATE_|x\.json/);
  assert.equal((await report("report",{workspace:store.baseDir})).operations.count,0);
  assert.match(cli("/账本"),/研发.*31 token[\s\S]*运行.*3 条/);
  assert.equal(JSON.parse(cli("/机会","--json")).status,"opportunities");
  assert.equal((await report()).operations.count,3);
  await assert.rejects(call({op:"books",request:{action:"report"},run:true}));
  await assert.rejects(call({op:"books",request:{action:"report"}},{run:true}));
});

test("lab fixture and replay costs remain visible without extra savings",async t=>{
  const {write,call,report,cli}=fixture(t);
  const goal="Add rows",name="Add",check="Sum integer rows";
  for(const [f,n] of [["a",3],["b",4],["c",5],["clone",5]])write(f+"/x.json",[n]);
  const proposal={op:"learn",name,check,files:["x.json"],
    fixtures:[{dir:"a",expect:{n:3}},{dir:"b",expect:{n:4}}],
    candidates:[{id:"sum",program:{nodes:[{op:"read",id:"x",file:"x.json"},
      {op:"sum",input:"x",id:"n"}],outputs:["n"]}}],
    host:{input:11,cached:1,output:2},baseline:{input:90,cached:10,output:10}};
  const {rev}=await call(proposal,{goal});
  await call({...proposal,run:true,rev},{goal});
  const host={input:1,cached:0,output:1};
  for(const [dir,n] of [["a",3],["c",5],["clone",5]])
    assert.equal((await call({op:"run",rev,name,dir,expect:{n},host},{goal})).status,"verified");
  const r=await report();
  assert.equal(r.operations.count,1);
  assert.equal(r.research.byKind.maintenance.total,4);
  assert.equal(r.assets[0].all.avoided,100);
  assert.equal(r.assets[0].all.saved,81);
  assert.match(cli("/机会"),/\/用 Add.*\n.*回本.*一成/);
});

test("detached chat reconciles locally before resume, without retries or private payloads",async t=>{
  const {store,ask,report,cli,ledger}=fixture(t);
  const success=await ask("PRIVATE_QUESTION");
  assert.equal((await ask("/账本")).operations.count,0);
  let publish,calls=0;
  // Publish the same pinned artifacts as a detached client, entirely offline.
  const dispatch=async(_store,_jobs,_op,q)=>{
    calls++;
    const {room,plan,planHash}=planTeam(store,{...q,id:q.room_id,maxCalls:1,timeoutMs:180000});
    claimTeam(store,room,plan);
    const team={planHash,id:"answer"};
    const promptBytes=calls===1?success.promptBytes:failure.promptBytes;
    const attempt=trackAttempt(store,room.id,{team,promptBytes,runtime:"codex",handle:"codex",resume:false});
    publish=()=>store.postMessage(room.id,{from:"codex",body:"PRIVATE_REPLY",intent:"answer",usage,latencyMs:7,
      provenance:{attemptId:attempt.attemptId,team,runtime:"codex",model:"test",promptBytes,resumed:false}});
    if(calls===2)attempt.finish("timed_out");
  };
  assert.equal((await ask("/确认 "+success.rev,dispatch)).status,"unresolved");
  const before=await report();
  assert.equal(before.unresolvedChats,1);
  assert.equal(before.operations.count,0);
  publish();
  assert.equal((await report()).operations.total,110);
  assert.equal((await ask("/继续")).answer,"PRIVATE_REPLY");
  assert.equal((await ask("/确认 "+success.rev)).calls,0);
  const failure=await ask("PRIVATE_QUESTION");
  assert.equal((await ask("/确认 "+failure.rev,dispatch)).status,"unresolved");
  assert.equal((await ask("/继续")).status,"unresolved");
  const r=await ask("/账本");
  assert.equal(r.calls,0);
  assert.equal(r.operations.count,2);
  assert.equal(r.operations.known.total,110);
  assert.equal(r.operations.total,null);
  assert.equal(r.operations.failed,1);
  assert.equal(r.operations.missing,1);
  assert.equal(calls,2);
  assert.doesNotMatch(ledger("books")+JSON.stringify(r)+cli("/机会"),/PRIVATE_/);
});

test("relay costs survive unavailable books, repeated reads, failed delivery and expired workers",async t=>{
  const {workspace,store,report,ledger}=fixture(t);
  const args=(action,fields={},goal="resume")=>({workspace,goal,relay:{name:"Sample",action,...fields}});
  const call=(...xs)=>relay(store,args(...xs));
  const first=await call("plan",{guest:"claude",ask:"PRIVATE_TASK",check:"PRIVATE_CHECK",
    put:[{id:"t",kind:"task",value:"PRIVATE_TEXT"}]},"PRIVATE_GOAL");
  const job=reserve(store,args("run",{rev:first.rev}));
  assert.equal((await report()).operations.count,0);
  const file=path.join(store.baseDir,"books");
  fs.writeFileSync(file,"temporarily unavailable");
  const done=finish(store,job,{status:"complete",answer:"PRIVATE_ANSWER",session:"PRIVATE_SESSION",ms:10,usage});
  assert.equal(done.booksPending,true);
  assert.equal(done.answer,"PRIVATE_ANSWER");
  assert.doesNotMatch(ledger("book-pending"),/PRIVATE_/);
  fs.unlinkSync(file);
  assert.equal((await report()).operations.total,110);
  assert.equal(ledger("book-pending"),"");
  assert.equal((await call("run",{rev:first.rev})).answer,"PRIVATE_ANSWER");
  const {rev}=await call("plan",{rev:first.rev,ask:"PRIVATE_NEXT"});
  const next=reserve(store,args("run",{rev}));
  finish(store,next,{status:"failed",usage,ms:15,error:"Invalid relay reply."});
  assert.throws(()=>finish(store,next,{status:"complete",usage,ms:15}),/Stale/);
  assert.equal((await call("read")).status,"failed");
  const r=await report();
  assert.equal(r.operations.count,2);
  assert.equal(r.operations.total,220);
  assert.equal(r.operations.failed,1);
  assert.equal(r.operations.net,200);
  assert.doesNotMatch(ledger("books")+JSON.stringify(r),/PRIVATE_/);
  const late=await call("plan",{rev,ask:"PRIVATE_LATE"});
  reserve(store,args("run",{rev:late.rev}));
  const now=Date.now();
  t.mock.method(Date,"now",()=>now+late.deadline.ms+30001);
  assert.equal((await call("read")).status,"failed");
  assert.equal((await call("read")).status,"failed");
  const expired=await report();
  assert.equal(expired.operations.count,3);
  assert.equal(expired.operations.failed,2);
  assert.equal(expired.operations.total,null);
});

test("compact forge qualifies, then CLI and MCP reuse the pinned program under different host meters",async t=>{
  const {write,call,cli,report,ask}=fixture(t);
  const name="Totals",goal="Sum each group",check="Total reaches threshold";
  const contract={rows:"/rows",group:"/category",value:"/n",filter:"/quarter"};
  const input=i=>{
    const file="input"+i+".json";
    const rows=[["A",10],["A",4+i],["B",2],["C",31]]
      .map(([category,n])=>({category,n,quarter:"Q4"}));
    write(file,{rows});
    return file;
  };
  const observe=i=>call({op:"forge",request:{action:"observe",name,check,contract,
    params:{threshold:14+i,equals:"Q4"},receipt:"test-"+i,file:input(i),
    expect:{groups:[{key:"A",n:2,value:14+i,pass:true},{key:"B",n:1,value:2,pass:false},
      {key:"C",n:1,value:31,pass:true}]}}},{goal});
  for(const i of [0,1])assert.equal((await observe(i)).status,"collecting");
  const {status,rev}=await observe(2);
  assert.equal(status,"ready");
  const request={action:"inspect",name};
  assert.equal((await call({op:"forge",request})).rev,rev);
  const text="/复用 "+name+" "+input(3)+" 22 Q4 @"+rev;
  const result=JSON.parse(cli(text,"--json"));
  assert.equal(result.calls,0);
  assert.deepEqual(result.outputs.groups[0],{key:"A",n:2,value:17,pass:false});
  assert.equal((await report()).operations.total,0);
  const linked=await call(undefined,{chat:{text:"/复用 "+name+" "+input(4)+" 17 Q4"}});
  assert.equal(linked.outputs.groups[0].pass,true);
  assert.equal((await report()).operations.total,null);
  await assert.rejects(ask("/复用 "+name+" ../outside.json 5 Q4"));
  await assert.rejects(ask("/复用 "+name+" input3.json 5 Q4 @"+("0".repeat(64))));
  await assert.rejects(ask("/复用 "+name+" input3.json 5 Q4 @incorrect"));
  assert.equal((await report()).operations.count,2);
});
