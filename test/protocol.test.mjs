import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const previous = process.env.SYMPOSION_AGENTS;
const fixture = String.raw`
const m = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
const result = m.task === "busy" ? {error:"busy"} :
  {s:"from "+m.id,b:m.task==="inspect"?JSON.stringify(m):m.task,g:m.id==="risk"?"🧪".repeat(700):"",
   ...(m.to && {q:"Verify "+m.to})};
console.log(JSON.stringify(result));
`;
process.env.SYMPOSION_AGENTS = JSON.stringify({
  wire: {v:1,command:[process.execPath,"-e",fixture]},
  sample: {v:1,command:[process.execPath,path.resolve(import.meta.dirname,"../protocol/peer.mjs")]},
});
const {createMcpHandler} = await import("../src/mcp-server.mjs");
if (previous === undefined) delete process.env.SYMPOSION_AGENTS;
else process.env.SYMPOSION_AGENTS = previous;

function setup(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(),"v1-"));
  const baseDir = path.join(workspace,"home");
  t.after(() => fs.rmSync(workspace,{force:true,recursive:true}));
  const connect = () => {
    const {handleRequest} = createMcpHandler({baseDir});
    const rpc = async (method,params={}) => (await handleRequest({jsonrpc:"2.0",id:1,method,params})).result;
    const call = async (name,args) => {
      const result = await rpc("tools/call",{name:"symposion_"+name,arguments:args});
      const text = result.content[0].text;
      if (result.isError) throw new Error(text);
      return JSON.parse(text);
    };
    const team = args => call("team",{workspace,goal:"Goal",...args});
    const cont = (d,args={}) => call("continue",{room_id:d.roomId,...args});
    const run = (d,args={}) => cont(d,{rev:d.rev,run:true,...args});
    return {team,cont,run,rpc};
  };
  return {workspace,baseDir,connect,...connect()};
}
const job = (id,task,more={}) => ({id,guest:id+":wire",task,...more});
const bind = tasks => ({tasks,spec:[{check:"Check",by:tasks.map(t=>t.id)}]});
const pass = {n:1,method:"Check JSON",result:"pass",evidence:"Matched the expected name."};

test("MCP advertises a schema and runs an independent v1 implementation",async t=>{
  const {rpc,team,run,cont,baseDir,connect} = setup(t);
  const uri = "symposion://protocol/v1";
  assert.ok((await rpc("resources/list")).resources.some(r=>r.uri===uri));
  assert.match(JSON.parse((await rpc("resources/read",{uri})).contents[0].text).$schema,/2020-12/);
  const {id,goal,task,checks} = JSON.parse(fs.readFileSync(new URL("../protocol/example.json",import.meta.url)));
  const args = {goal,tasks:[{id,guest:"sample",task}],spec:[{check:checks[0][1],expect:{id,pointer:"/data/name",equals:"小舟"}}]};
  const d = await team(args);
  assert.equal(d.status,"preview");
  assert.equal(fs.existsSync(baseDir),false);
  await assert.rejects(cont(d,{run:true}),/stale rev/);
  await assert.rejects(run(d,{rev:"wrong"}),/stale rev/);
  await assert.rejects(connect().run(d));
  const r = await run(d);
  assert.equal(r.status,"needs_review",JSON.stringify(r));
  assert.equal(r.ok,false);
  assert.notEqual(r.rev,d.rev);
  assert.equal(r.observations[0].matched,true);
  assert.ok(r.tasks[0].gap);
  assert.equal(JSON.parse((await cont(d,{read_task:id})).body).data.name,"小舟");
  await assert.rejects(run(d,{proof:[pass]}),/stale rev/);
  await assert.rejects(run(r,{confirm_matches:true}),/gaps/);
  await assert.rejects(run(r,{proof:[pass]}),/gap/);
  const pending = await run(r,{proof:[{n:1,result:"unknown",evidence:"Sample only."}]});
  assert.equal(pending.status,"unresolved");
  const proof = [{...pass,resolve:"Only a fixed sample was requested."}];
  const ok = await run(r,{proof});
  assert.equal(ok.status,"complete");
  assert.equal(ok.stats.calls,0);
  assert.equal((await connect().run(r,{proof})).review.seq,ok.review.seq);
  assert.equal((await connect().cont(d)).status,"complete");
  fs.appendFileSync(path.join(baseDir,"rooms",r.roomId,"artifacts","team",id),"!");
  await assert.rejects(cont(d),/artifact changed/);
});

test("previews bind goal, sources, assignments and limits before launch",async t=>{
  const {team,run,connect,baseDir,workspace} = setup(t);
  const tasks=[job("one","true",{files:["fixture"]})];
  const args = bind(tasks);
  const file = path.join(workspace,"fixture");
  fs.writeFileSync(file,"1");
  const d = await team(args);
  const next = {...args,run:true,rev:d.rev,room_id:d.roomId};
  for (const changed of [{goal:"New"},{max_calls:12},{tasks:[job("one","false")]},{spec:[{check:"Other"}]}])
    await assert.rejects(team({...next,...changed}),/stale rev/);
  fs.writeFileSync(file,"2");
  await assert.rejects(run(d),/stale rev/);
  assert.equal(fs.existsSync(baseDir),false);
  fs.writeFileSync(file,"1");
  const r=await connect().team(next);
  assert.equal(r.status,"needs_review");
  assert.equal(r.stats.calls,1);
});

test("five requirements, missing text and false pass with a weak HTTP check",async t=>{
  const {team,run,baseDir} = setup(t);
  const parts = ["返回200","必须给姓名","不可写盘","保留空值","不重试"];
  const spec = parts.map(quote=>({quote,check:quote}));
  const tasks=[job("profile",'{"status":200}')];
  const args = {tasks,goal:parts.join("，")};
  for (let n=0;n<5;n++) await assert.rejects(team({...args,spec:spec.filter((_,i)=>i!==n)}), /Uncovered/);
  assert.equal(fs.existsSync(baseDir),false);
  spec[0].expect={id:"profile",pointer:"/status",equals:200};
  spec[1].expect={id:"profile",pointer:"/data/name",equals:"小舟"};
  const r = await run(await team({...args,spec}));
  assert.deepEqual(r.observations.map(o=>o.matched),[true,false]);
  const proof = spec.map((_,i)=>({...pass,n:i+1}));
  await assert.rejects(run(r,{confirm_matches:true}),/expectation/);
  await assert.rejects(run(r,{proof}),/Check 2/);
  await assert.rejects(run(r,{proof:proof.slice(1)}),/one proof/);
  proof[1]={n:2,result:"fail",evidence:"Missing required name."};
  assert.equal((await run(r,{proof})).status,"changes_requested");
});

test("a peer can assign the host, which assigns a different peer. Voices are incremental",async t=>{
  const {team,cont,run}=setup(t);
  const d=await team(bind([job("risk","true",{delegateTo:"host"}),
    {id:"host",guest:"host",task:"Reply",needs:["risk"],delegateTo:"last"},
    job("last","inspect",{needs:["host","risk"],context:"summary"})]));
  const first=await run(d);
  assert.equal(first.status,"waiting_host");
  assert.equal(first.inbox[0].inputs[0].request,"Verify host");
  const flow=await cont(d,{voices_after:0});
  assert.equal(flow.voices.length,1);
  assert.equal(flow.voices[0].gap,"🧪".repeat(700));
  const answers=[{id:"host",summary:"checked",body:"true",request:"read result"}];
  await assert.rejects(run(d,{answers,rev:"old"}),/stale/);
  await assert.rejects(run(d,{answers:[{...answers[0],request:" "}]}));
  const result=await run(d,{answers});
  assert.equal(result.status,"needs_review");
  const more=await cont(d,{voices_after:flow.next});
  assert.deepEqual(more.voices.map(v=>v.id),["host","last"]);
  assert.equal((await cont(d,{voices_after:more.next})).voices.length,0);
  await assert.rejects(run(result,{voices_after:0}));
  const last=JSON.parse((await cont(d,{read_task:"last"})).body);
  assert.equal(last.inputs[0].request,"read result");
  assert.equal(last.inputs[1].gap,"🧪".repeat(700));
  assert.equal(last.inputs[1].request,undefined);
  assert.equal(last.inputs[1].body,undefined);
});

test("conditional reviewers charge only on risk, failed assertions, invalid votes or disagreement",async t=>{
  const {team,cont,run}=setup(t);
  for (const [id,when,a,b,expected] of [
    ["ok","gap","true","false",2],["risk","gap","true","true",3],
    ["ok","dispute","true","true",2],["ok","dispute","false","true",3],
    ["ok","dispute","true","?",3],["risk","dispute","true","true",3],
    ["ok","dispute",'{"verdicts":[true,false]}','{"verdicts":[true,false]}',2],
    ["missing","gap",'{"status":200}',"true",3],
  ]) {
    const plan=bind([job(id,a),job("b",b),job("judge","true",{needs:[id,"b"],when})]);
    if (id==="missing") plan.spec[0].expect={id,pointer:"/name",equals:"小舟"};
    const r=await run(await team(plan));
    assert.equal(r.status,"needs_review",JSON.stringify(r));
    assert.equal(r.stats.calls,expected);
    assert.equal(r.tasks[2].status,expected===3?"done":"skipped");
    assert.equal((await cont(r,{voices_after:0})).voices.length,expected);
    assert.equal((await cont(r)).rev,r.rev);
    if (expected===2) {
      const verified=await run(r,{proof:[pass]});
      assert.equal(verified.status,"complete");
      assert.equal((await cont(r)).status,"complete");
    }
  }
});

test("invalid gates, version downgrade and undeclared targets fail before creating a room",async t=>{
  const {team,baseDir,run}=setup(t);
  const a=job("a","true"), b=job("b","true",{needs:["a"],when:"gap"});
  for (const plan of [{tasks:[a]}, {tasks:[a,b]},bind([{...a,guest:"wire:wire:other"}]),
    bind([a,{...b,when:"dispute"}]),bind([a,{...b,guest:"host"}]),bind([a,b,job("c","true",{needs:["b"]})]),
    bind([{...a,delegateTo:"b"},b]),{tasks:[a,b],spec:[{quote:"Goal",check:"1",by:["a"]},{quote:"Goal",check:"2",by:["b"]}]}])
    await assert.rejects(team(plan));
  assert.equal(fs.existsSync(baseDir),false);
  const failed=await run(await team(bind([job("a","busy")])));
  assert.equal(failed.status,"incomplete");
  assert.match(failed.tasks[0].error,/busy/);
});

test("host can confirm exact machine observations, with no silent acceptance or extra call",async t=>{
  const {run,team,cont}=setup(t);
  const args={tasks:[job("card",'{"n":0}')],spec:[{check:"n must be 0",expect:{id:"card",pointer:"/n",equals:0}}]};
  const d=await team(args);
  assert.deepEqual((await cont(d)).spec[0].by,["card"]);
  const r=await run(d);
  assert.equal(r.status,"needs_review");
  const dry=await cont(r,{rev:r.rev,confirm_matches:true});
  assert.equal(dry.proposed,"complete");
  assert.equal(dry.status,"needs_review");
  assert.equal((await cont(r)).status,"needs_review");
  await assert.rejects(run(r,{proof:[pass],confirm_matches:true}),/Choose/);
  const receipt=await run(r,{confirm_matches:true});
  assert.equal(receipt.status,"complete");
  assert.equal(receipt.stats.calls,0);
  const saved=await cont(r);
  assert.equal(saved.review.proof[0].evidence,'card "/n" = 0');
  assert.equal(saved.stats.totalCalls,1);
  assert.equal((await run(r,{confirm_matches:true})).review.seq,receipt.review.seq);
});
