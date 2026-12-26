import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";

function setup(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"symposion-chat-")));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true,maxRetries:3}));
  const home=path.join(root,"store"),stub=path.join(root,"fake.cjs"),calls=path.join(root,"calls");
  const env={HOME:root,USERPROFILE:root,PATH:root,SYMPOSION_HOME:home,SYMPOSION_CODEX_BIN:stub,
    SYMPOSION_CLAUDE_BIN:stub,SYMPOSION_AGY_BIN:stub,OPENAI_API_KEY:"sentinel"};
  const write=(file,value)=>fs.writeFileSync(path.join(root,file),value);
  const read=file=>fs.readFileSync(path.join(root,file),"utf8");
  write("fake.cjs",`#!${process.execPath}
    const fs=require("node:fs");
    const prompt=fs.readFileSync(0,"utf8"),args=process.argv;
    fs.appendFileSync("calls",JSON.stringify({prompt,args,key:process.env.OPENAI_API_KEY})+"\\n");
    if(prompt.includes("BAD_EXIT"))process.exit(2);
    const send=m=>console.log(JSON.stringify(m));
    send({type:"thread.started",thread_id:"thread"});
    const text=JSON.stringify({s:"ok",b:"Fresh reply",g:prompt.includes("GAP_CASE")?"verify manually":""});
    send({type:"item.completed",item:{type:"agent_message",text}});
    send({type:"turn.completed",usage:{input_tokens:123,output_tokens:8}});
  `);
  fs.chmodSync(stub,0o700);
  const spawn=(args,input)=>spawnSync(process.execPath,["bin/symposion.mjs",...args],{env,input,encoding:"utf8",timeout:15000});
  const cli=(text,...extra)=>{
    const result=spawn(["chat",text,"--workspace",root,"--json",...extra]);
    if(result.status!==0)throw Error(result.stderr||result.stdout);
    return JSON.parse(result.stdout);
  };
  function mcp(data,compact=true){
    const args={workspace:root,goal:"resume",...data};
    const params=compact?{name:"symposion_work",arguments:{op:"auto",args}}:{name:"symposion_auto",arguments:args};
    const res=spawn(["mcp",...(compact?["--compact"]:[])],
      JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params})+"\n");
    assert.equal(res.status,0,res.stderr);
    const r=JSON.parse(res.stdout).result;
    if(r.isError)throw Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  async function wait(){
    for(let i=0;i<30;i++){
      const q=cli("/继续");
      if(q.status!=="running")return q;
      await sleep(100);
    }
    assert.fail("Job did not settle");
  }
  function learn(name="Sum"){
    for(const n of [1,2]){
      fs.mkdirSync(path.join(root,"set"+n),{recursive:true});
      write("set"+n+"/a.json",JSON.stringify([1,n]));
    }
    const program={nodes:[{id:"a",op:"read",file:"a.json"},{id:"n",op:"sum",input:"a"}],outputs:["n"]};
    const lab={op:"learn",name,check:"add all rows",files:["a.json"],candidates:[{id:"ok",program}],
      fixtures:[{dir:"set1",expect:{n:2}},{dir:"set2",expect:{n:3}}]};
    const goal="算总数",draft=mcp({goal,lab});
    assert.equal(mcp({goal,lab:{...lab,run:true,rev:draft.rev}}).status,"learned");
  }
  return {cli,mcp,wait,spawn,learn,root,write,read,home,log:()=>fs.existsSync(calls)?read("calls").trim().split("\n").map(JSON.parse):[]};
}

test("one selected preview across CLI and both MCP profiles, client approval consumed once",async t=>{
  const {cli,mcp,wait,log,write}=setup(t);
  write("a","evidence");
  cli("记住 PRIVATE");
  const p=cli("提取证据","--files","a");
  assert.equal(p.status,"preview");assert.equal(p.access,"inline");
  assert.equal(mcp({chat:{text:"/继续"}},false).rev,p.rev);
  assert.equal(cli("提取证据","--files","a").rev,p.rev);
  assert.throws(()=>cli("/确认 bogus"));
  assert.throws(()=>mcp({chat:{text:"/确认 "+p.rev},run:true}));
  assert.equal(log().length,0);
  assert.equal(mcp({chat:{text:"/确认 "+p.rev}}).calls,1);
  assert.equal(cli("/确认 "+p.rev).calls,0);
  const r=await wait();
  assert.equal(r.status,"complete");
  assert.equal(r.receipt.usage.inputTokens,123);
  assert.equal(r.answer,"Fresh reply");
  assert.equal(mcp({chat:{text:"继续"}}).receipt.attemptId,r.receipt.attemptId);
  const calls=log();
  assert.equal(calls.length,1);
  assert.equal(calls[0].key,undefined);
  assert.match(calls[0].prompt,/evidence/);
  assert.doesNotMatch(calls[0].prompt,/PRIVATE/);
  assert.ok(calls[0].args.includes("read-only")&&calls[0].args.includes("shell_tool"));
  cli("/模型 claude");
  const follow=cli("/追问 再解释");
  assert.equal(follow.guest,"claude");
  assert.deepEqual(follow.packet.previous,{goal:p.goal,answer:r.answer});
  assert.doesNotMatch(JSON.stringify(follow.packet),/PRIVATE|evidence/);
  write("a","new evidence");
  assert.equal(cli("/确认 "+follow.rev).status,"changed");
  assert.equal(cli("/切换 1").status,"changed");
  assert.throws(()=>cli("/追问 不可用"));
  assert.equal(log().length,1);
});

test("qualified goals and aliases, cold recomputation, source changes, ambiguity and replacement",t=>{
  const {cli,mcp,learn,write,log}=setup(t);
  learn();
  const a=cli("算总数","--dir","set1");
  assert.equal(a.calls,0);assert.equal(a.outputs.n,2);
  assert.equal(cli("/继续").saved,true);
  assert.equal(mcp({chat:{text:"算总数",dir:"set2"}}).outputs.n,3);
  write("set2/a.json","[2, 3]");
  assert.equal(cli("/继续").status,"changed");
  assert.equal(cli("/用 Sum set2").outputs.n,5);
  const x=cli("请算总数");
  assert.equal(x.status,"preview");assert.equal(x.calls,0);
  cli("/绑定 Sum 计算");
  assert.equal(cli("计算","--dir","set1").outputs.n,2);
  learn("Other");
  assert.equal(cli("算总数").status,"choose");
  learn();
  assert.equal(cli("计算","--dir","set1").status,"changed");
  assert.equal(cli("/切换 1").status,"changed");
  assert.equal(log().length,0);
});

test("failed jobs and model caveats stay visible across restarts, no retry or silent answer reuse",async t=>{
  const {cli,wait,log,write}=setup(t);
  write("large.csv","1,2\n".repeat(5000));
  const a=cli("BAD_EXIT","--files","large.csv");
  assert.equal(a.access,"read");
  cli("/确认 "+a.rev);
  assert.equal((await wait()).status,"unresolved");
  assert.equal(cli("/确认 "+a.rev).calls,0);
  const b=cli("GAP_CASE");
  cli("/确认 "+b.rev);
  const c=await wait();
  assert.equal(c.status,"review");
  assert.equal(c.gap,"verify manually");
  assert.throws(()=>cli("/追问 继续"));
  assert.notEqual(cli("GAP_CASE").rev,b.rev);
  assert.equal(log().length,2);
  assert.ok(!log()[0].args.includes("shell_tool"));
});

test("the interactive terminal remembers one workspace and limits notes to explicit references",t=>{
  const {root,cli,spawn,log}=setup(t);
  const welcome=spawn(["chat","--workspace",root],"/记住 只用中文\n/记住 不随附\n/带 1 怎么写\n/退出\n");
  assert.equal(welcome.status,0,welcome.stderr);
  assert.match(welcome.stdout,/尚未发送/);
  const {packet,rev}=cli("/继续");
  assert.equal(packet.note.body,"只用中文");
  assert.doesNotMatch(JSON.stringify(packet),/不随附/);
  cli("/忘记 1");
  assert.equal(cli("/确认 "+rev).status,"cancelled");
  assert.equal(cli("/记忆").notes.length,1);
  const empty=spawn(["chat","/记忆","--workspace",path.join(root,"store"),"--json"]);
  assert.equal(JSON.parse(empty.stdout).notes.length,0);
  assert.equal(log().length,0);
});

test("mixed requests, escaping paths, secrets and unknown model routes cannot launch",t=>{
  const {cli,mcp,log,write}=setup(t);
  write("evidence","original");
  const p=cli("检查","--files","evidence");
  write("evidence","current");
  assert.equal(cli("/确认 "+p.rev).status,"changed");
  assert.throws(()=>cli("检查","--files","../other"));
  assert.throws(()=>cli("检查","--guest","host"));
  assert.throws(()=>cli("/未知"));
  assert.throws(()=>mcp({chat:{text:"/继续",run:true}}));
  assert.throws(()=>mcp({chat:{text:"检查"},wake:{name:"a",guest:"codex"}}));
  assert.throws(()=>cli("/记住 sk-"+"A".repeat(50)));
  assert.equal(log().length,0);
});
