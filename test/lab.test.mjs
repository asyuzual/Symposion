import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {createMcpHandler} from "../src/mcp-server.mjs";
import {meter,sessionMeter} from "../src/meter.mjs";

const host={input:6,cached:4,output:2};
const none={input:0,cached:0,output:0};
const baseline={input:3,cached:1,output:1};
const program={nodes:[{id:"x",op:"read",file:"a.json"},{id:"n",op:"sum",input:"x"}],outputs:["n"]};
const alt={nodes:[...program.nodes.slice(0,1),{id:"tmp",op:"sum",input:"x"},
  {id:"z",op:"const",value:0},{id:"n",op:"add",left:"tmp",right:"z"}],outputs:["n"]};
const wrong={nodes:[program.nodes[0],{id:"n",op:"count",input:"x"}],outputs:["n"]};
function setup(t) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"methods-"));
  t.after(()=>fs.rmSync(workspace,{force:true,recursive:true}));
  const baseDir=path.join(workspace,"store");
  function write(dir,data) {
    fs.mkdirSync(path.join(workspace,dir),{recursive:true});
    fs.writeFileSync(path.join(workspace,dir,"a.json"),JSON.stringify(data));
  }
  write("one",[1,2]);write("two",[3,5]);write("live",[2,2,5]);
  const {handleRequest}=createMcpHandler({baseDir,compact:true});
  async function call(lab,extra={}) {
    const args={goal:"sum",workspace,lab,...extra};
    const {result}=await handleRequest({jsonrpc:"2.0",id:1,method:"tools/call",params:{
      name:"symposion_work",arguments:{op:"auto",args}}});
    const text=result.content[0].text;
    if(result.isError) throw new Error(text);
    return JSON.parse(text);
  }
  const common={name:"tally",check:"Sum the input array"};
  const proposal={op:"learn",...common,fixtures:[{dir:"one",expect:{n:3}},{dir:"two",expect:{n:8}}],
    candidates:[{id:"bad",program:wrong},{id:"long",program:alt},{id:"short",program}],
    files:["a.json"],host,baseline,cache_inputs:true};
  const learn=async(args=proposal)=>{
    const r=await call(args);
    assert.equal(r.status,"preview");
    return call({...args,rev:r.rev,run:true});
  };
  const run=(rev,x={})=>call({...common,op:"run",rev,dir:"live",host:none,...x});
  return {workspace,baseDir,write,call,common,proposal,learn,run};
}

test("qualified methods beat incorrect and costlier candidates, survive restart, and audit periodically",async t=>{
  const {learn,run,call,common,workspace,baseDir,write}=setup(t);
  const {rev,winner,ranking}=await learn();
  assert.equal(winner,"short"); assert.equal(ranking[0].rejected,true);
  const a=await run(rev,{expect:{n:9}});
  assert.equal(a.status,"verified"); assert.equal(a.calls,0);
  assert.equal(a.economics.all.breakEvenAt,2); assert.equal(a.economics.all.tenPercentAt,20);
  const second=await run(rev);
  assert.deepEqual(second.reused,["x","n"]);
  write("live",[3,6]);
  const third=await run(rev);
  assert.deepEqual(third.computed,["x","n"]);
  const fourth=await run(rev,{expect:{n:9}});
  assert.equal(fourth.audited,2);
  assert.equal(fourth.economics.verified,2);
  const cli=spawnSync(process.execPath,["bin/symposion.mjs","replay","tally","--rev",rev,
    "--home",baseDir,"--dir","live","--workspace",workspace,"--standalone"],{encoding:"utf8"});
  assert.equal(cli.status,0,cli.stderr);
  const result=JSON.parse(cli.stdout);
  assert.deepEqual(result.outputs,{n:9});
  assert.deepEqual(result.computed,[]);
  assert.equal((await call({op:"inspect",...common})).economics.runs,5);
  const noHost=await run(rev,{host:undefined});
  assert.equal(noHost.economics.all,null);
  assert.equal(noHost.economics.unpriced,1);
});

test("qualification binds the examples and scope, mismatches stop future reuse",async t=>{
  const {learn,run,proposal,call,write,common}=setup(t);
  const d=await call(proposal);
  await assert.rejects(run(d.rev));
  write("one",[0,3]);
  await assert.rejects(call({...proposal,rev:d.rev,run:true}),/Preview/);
  const {rev}=await learn();
  await assert.rejects(run(rev,{check:"Changed"}));
  await assert.rejects(run("wrong"));
  await assert.rejects(call({op:"inspect",...common},{goal:"Other"}));
  await assert.rejects(run(rev,{dir:".."}));
  const fail=await run(rev,{expect:{n:7}});
  assert.equal(fail.status,"paused");
  assert.equal(fail.outputs,undefined);
  await assert.rejects(run(rev),/paused/);
  const fresh=await learn();
  assert.notEqual(fresh.rev,rev);
  assert.equal((await run(fresh.rev)).status,"computed");
});

test("no methods run without approved files, varying labels and structurally valid inputs",async t=>{
  const {call,proposal}=setup(t);
  assert.equal((await call({...proposal,candidates:[proposal.candidates[0]]})).status,"rejected");
  assert.equal((await call({...proposal,files:["other.json"]})).status,"rejected");
  await assert.rejects(call({...proposal,fixtures:Array(2).fill(proposal.fixtures[0])}));
  await assert.rejects(call({...proposal,fixtures:[{dir:"../x",expect:{n:1}},proposal.fixtures[1]]}));
  await assert.rejects(call({...proposal,extra:1}));
  await assert.rejects(call({op:"meter"},{pool:["claude"]}));
  await assert.rejects(call({op:"compute",program:{...program,command:"ls"}}));
});

test("meter excludes absent receipts and never sums a cumulative host twice",()=>{
  const store={loadRoom(){},roomDir(){return "/unused";},readMessages(){return [
    {from:"host",provenance:{review:{}}},{from:"peer",provenance:{attemptId:"x"},
      usage:{inputTokens:5,cachedInputTokens:1,outputTokens:4}}];}};
  const delta=meter(store,{rooms:["a"],host:{before:baseline,after:host}});
  assert.equal(delta.total,13);
  assert.equal(delta.net,9);
  assert.equal(meter(store,{rooms:["a"]}).total,null);
  assert.equal(meter(store,{host:{input:10,output:1}}).net,null);
  assert.throws(()=>meter(store,{host:{before:host,after:baseline}}));
  assert.throws(()=>meter(store,{host,rooms:["a","a"]}));
  assert.throws(()=>meter(store,{host,rooms:["a","b"]}));
});

test("session meter reads usage only, never echoes payloads or double counts event streams",async t=>{
  const {workspace}=setup(t);
  const file=path.join(workspace,"meter.jsonl");
  const event=(a,b)=>({type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{
    input_tokens:a,cached_input_tokens:b,output_tokens:1}}}});
  const rows=[event(6,1),{type:"event_msg",payload:{type:"task_started"}},event(10,3),
    {type:"response_item",payload:{content:"private"}}];
  const write=()=>fs.writeFileSync(file,rows.map(x=>JSON.stringify(x)).join("\n"));
  write();
  assert.equal((await sessionMeter(file)).host.net,2);
  rows.push({type:"token_usage_record",payload:{turn_id:"latest",turn_token_usage:{
    input_tokens:11,cached_input_tokens:2,output_tokens:3,reasoning_output_tokens:1}}});
  write();
  const r=await sessionMeter(file);
  assert.equal(r.host.total,14);
  assert(!JSON.stringify(r).includes("private"));
  await assert.rejects(sessionMeter(file,"unknown"));
});

test("the cost quote includes failed investments, flags missing data and never promises impossible savings",async t=>{
  const {call}=setup(t);
  const plan={op:"quote",host,baseline,per_run:none,expected_runs:3};
  assert.equal((await call(plan)).economic,true);
  assert.equal((await call({...plan,expected_runs:1})).economic,false);
  assert.equal((await call({...plan,host:undefined})).economic,null);
  assert.equal((await call({...plan,per_run:baseline})).forecast.all.tenPercentAt,null);
  assert.equal(meter(null,{host,peers:[baseline]}).total,12);
});

test("an independent challenger detects drift and quarantines a method after a disagreement",async t=>{
  const {proposal,learn,run,write}=setup(t);
  write("one",[1,1]);write("two",[1,1,1]);
  const {rev}=await learn({...proposal,fixtures:[{dir:"one",expect:{n:2}},{dir:"two",expect:{n:3}}]});
  for(let k=0;k<3;k++) assert.equal((await run(rev)).status,"computed");
  const last=await run(rev);
  assert.equal(last.status,"paused");
  assert.equal(last.reason,"audit-disagreement");
  assert.equal(last.outputs,undefined);
});
