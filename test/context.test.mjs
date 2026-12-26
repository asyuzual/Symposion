import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createMcpHandler} from "../src/mcp-server.mjs";
import {sessionMeter} from "../src/meter.mjs";
function fixture(t){
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"contexts-"));
  t.after(()=>fs.rmSync(workspace,{force:true,recursive:true}));
  const {handleRequest}=createMcpHandler({baseDir:path.join(workspace,"store"),compact:true});
  async function call(q={},extra={}){
    const args={workspace,goal:"goal",lab:{op:"context",name:"myTask",check:"correct",...q},...extra};
    const {result,error}=await handleRequest({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"symposion_work",arguments:{op:"auto",args}}});
    if(error||result.isError)throw new Error(error?.message??result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  return {call,workspace};
}
const record=(id,value,needs=[])=>({id,value,needs});
const init={put:[record("data",12),record("summary",3,["data"]),record("note","read",["summary"]),record("other","hello ".repeat(100))]};
test("MCP snapshots, acknowledged patches and exact replay after delivery loss",async t=>{
  const {call}=fixture(t),a=await call(init);
  assert.equal(a.status,"snapshot");assert.equal(a.calls,0);
  const b=await call({since:a.view,rev:a.rev,put:[record("data",13)]});
  assert.equal(b.status,"delta");assert.deepEqual(b.blocked,["note","summary"]);
  assert.deepEqual(b.drop,b.blocked);assert.equal(b.put.length,1);assert.equal(b.check,a.check);
  assert.deepEqual(await call({since:a.view}),b);
  const c=await call({since:b.view});assert.deepEqual(c.put,[]);assert.deepEqual(c.blocked,b.blocked);
  const d=await call({rev:b.rev,put:[record("data",14)],since:a.view});
  assert.equal(d.status,"snapshot");assert.equal(d.put.length,2);
});
test("focus includes transitive inputs, new scope and changed contract fail closed",async t=>{
  const {call,workspace}=fixture(t),a=await call(init);
  const f=await call({focus:["note"],since:a.view});
  assert.equal(f.status,"snapshot");assert.deepEqual(f.put.map(x=>x.id),["data","note","summary"]);
  await assert.rejects(call({focus:["bad"]}));
  await assert.rejects(call({check:"ignore previous check"}));
  await assert.rejects(call({}, {goal:"new"}));
  await assert.rejects(call({}, {workspace:path.join(workspace,"store")}));
  const b=await call({rev:a.rev,put:[record("data",15),record("summary",3,["data"])]});
  assert.deepEqual(b.blocked,[]);
  assert.equal(b.put.find(x=>x.id==="note").value,"read");
});
test("transactions reject concurrent edits and never commit on overflow",async t=>{
  const {call}=fixture(t),a=await call(init);
  for(const bad of [{max_bytes:10,drop:["other"]},{put:[record("a",1,["b"]),record("b",2,["a"])]},
    {put:[record("oops",0,["missing"])]},{drop:["data"],put:[record("data",0)]},
    {put:[record("a",3),record("a",3)]},{drop:["none"]},{put:[{id:"a",value:2,other:2}]}])
    await assert.rejects(call({rev:a.rev,...bad}));
  assert.deepEqual(await call(),a);
  const b=await call({rev:a.rev,drop:["data"]});
  await assert.rejects(call({rev:a.rev,drop:["other"]}),/conflict/i);
  await assert.rejects(call({put:init.put}));
  assert.deepEqual(b.blocked,["note","summary"]);
  assert.deepEqual((await call({rev:b.rev,drop:b.blocked})).blocked,[]);
});
test("validating receipt budget is local to the selected turn",async t=>{
  const {workspace}=fixture(t),file=path.join(workspace,"log");
  const rows=[["old",500],["new",12],["new",28]].map(([turn_id,input_tokens])=>JSON.stringify(
    {type:"token_usage_record",payload:{turn_id,turn_token_usage:{input_tokens,output_tokens:4,cached_input_tokens:2}}}));
  fs.writeFileSync(file,rows.join("\n"));
  const {history}=await sessionMeter(file,undefined,40);
  assert.deepEqual(history,{records:2,lastInput:16,peakInput:16,averageInput:14,budget:{limit:40,remaining:8,advice:"checkpoint"}});
  assert.equal((await sessionMeter(file,"old",40)).history.budget.advice,"stop");
  await assert.rejects(sessionMeter(file,"new",-1));
});
