import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SymposionStore } from "../src/store.mjs";

// The offline client logs the exact prompts it receives to its disposable workspace.
const fake = String.raw`
  const fs = require("node:fs");
  const { prompt, handle, schema } = JSON.parse(fs.readFileSync(0));
  fs.writeFileSync(handle + ".log", prompt);
  if (handle === "fail") process.exit(1);
  if (handle === "slow") {
    const gate = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync("review.log")) Atomics.wait(gate,0,0,10);
  }
  if (handle === "mutate") fs.writeFileSync("source", "other");
  const body = handle === "long" ? "X".repeat(5000) : handle === "medium" ? "Y".repeat(900) : "body-" + handle;
  const reply = { summary: "summary-" + handle, body };
  if (schema.required.includes("request")) reply.request = "For the assignee only";
  console.log(JSON.stringify({status:"complete",text:JSON.stringify(reply),
    usage:{inputTokens:31,cachedInputTokens:6,outputTokens:4}}));
`;
const prev = process.env.SYMPOSION_AGENTS;
process.env.SYMPOSION_AGENTS = JSON.stringify({ fixture: [process.execPath, "-e", fake] });
const { runTeam } = await import("../src/team.mjs");
const { createMcpHandler } = await import("../src/mcp-server.mjs");
if (prev === undefined) delete process.env.SYMPOSION_AGENTS;
else process.env.SYMPOSION_AGENTS = prev;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-graph-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspace = path.join(dir, "project");
  fs.mkdirSync(workspace);
  const store = new SymposionStore(path.join(dir, "home"));
  const opts = { id: "graph", goal: "Check results", workspace, run: true };
  const resume = extra => runTeam(store, { id: opts.id, resume: true, run: true, ...extra });
  const read = name => fs.readFileSync(path.join(workspace, name + ".log"), "utf8");
  return { workspace, store, opts, read, resume };
}
const job = (id, needs = [], extra = {}) => ({id, guest:id + ":fixture", task:"Deliver " + id, needs, ...extra});

test("the entire graph is checked before creating a room or calling any client", async t => {
  const { store, workspace, opts } = setup(t);
  fs.writeFileSync(path.join(workspace, "source"), "text");
  fs.symlinkSync(path.join(workspace, ".."), path.join(workspace, "up"));
  fs.writeFileSync(path.join(workspace, "..", "outside"), "text");
  for (const tasks of [
    [], [job("a"),job("a")], [job("a"),job("A.md")], [job("../bad")],
    [job("a",["x"])], [job("a",["b"]),job("b",["a"])], [job("a",["a"])],
    [job("a"),job("b",["a","a"])], [job("a",[],{delegateTo:"b"}),job("b")],
    [job("a"),job("b",[],{guest:"badclient"})], [job("a"),job("b",[],{inlineFiles:"yes"})],
    [job("a"),job("b",[],{guest:"a:claude"})], [job("a",[],{files:["up/outside"]})],
    [job("a",[],{files:["../outside"]})], [job("a",[],{files:[workspace]})],
    [job("a",[],{files:["missing"]})], [job("a",[],{files:[{}]})],
    [job("a"),job("b",[],{task:"之".repeat(6000)})],
  ]) await assert.rejects(runTeam(store,{ ...opts, tasks }));
  for (const extra of [{run:"true"},{concurrency:9},{timeoutMs:0},{maxCalls:1},{maxTotalBytes:30}])
    await assert.rejects(runTeam(store,{ ...opts, tasks:[job("a"),job("b")], ...extra }));
  assert.equal(fs.existsSync(store.baseDir), false);
  assert.deepEqual(fs.readdirSync(workspace).sort(), ["source","up"]);
});

test("requests follow only the chosen edge and long deliverables stay out of unrelated prompts", async t => {
  const { store, opts, read } = setup(t);
  const tasks = [job("long",[],{delegateTo:"assigned"}),job("peer"),
    job("assigned",["long"]),job("watcher",["long"],{context:"full"}),job("last",["assigned"])];
  const r = await runTeam(store, { ...opts, tasks });
  assert.equal(r.status, "complete");
  assert.deepEqual([r.stats.fresh,r.stats.cached,r.stats.output], [125,30,20]);
  assert.match(read("assigned"), /For the assignee only/);
  assert.match(read("assigned"), /summary-long/);
  assert.doesNotMatch(read("assigned"), /XXXXX|body-peer|summary-peer/);
  assert.match(read("watcher"), /XXXXX/);
  assert.doesNotMatch(read("watcher"), /For the assignee only/);
  assert.match(read("last"), /body-assigned/);
  assert.doesNotMatch(read("last"), /summary-long|For the assignee only|XXXXX/);
  assert.ok(!JSON.stringify(r).includes("XXXXX"));
  assert.equal(r.stats.promptBytes,["long","peer","assigned","watcher","last"]
    .reduce((sum, name) => sum + Buffer.byteLength(read(name)),0));
});

test("inline files are opt-in, checked, scrubbed, measured and absent from plan and attempts", async t => {
  const { store, opts, workspace, read, resume } = setup(t);
  const source = path.join(workspace, "source");
  const secret = "sk-" + "q".repeat(31);
  fs.writeFileSync(source, "来源内容 " + secret);
  const tasks = [job("a",[],{files:["source"],inlineFiles:true}),job("b",[],{files:["source"]})];
  const preview = await runTeam(store,{ ...opts,tasks, run:false });
  assert.equal(fs.existsSync(store.baseDir),false);
  const r = await runTeam(store,{ ...opts,tasks });
  assert.equal(preview.stats.basePromptBytes, r.stats.promptBytes);
  assert.match(read("a"), /来源内容.*REDACTED/);
  assert.ok(!read("a").includes(secret));
  assert.doesNotMatch(read("b"), /来源内容/);
  for (const name of ["team.json","attempts.jsonl"])
    assert.doesNotMatch(fs.readFileSync(path.join(store.roomDir(opts.id),name),"utf8"), /来源内容/);
  fs.writeFileSync(source,"changed");
  await assert.rejects(resume(),/Source changed/);
  const changed = await runTeam(store,{...opts,id:"changed",tasks:[job("mutate",[],{files:["source"]})]});
  assert.equal(changed.tasks[0].status,"failed");
  assert.equal(store.readMessages("changed").length,0);
});

test("auto falls back to summary, full fails closed, and retries cannot reset caps", async t => {
  const { store, opts, read, resume } = setup(t);
  const tasks = [job("medium"), job("auto",["medium"]),job("full",["medium"],{context:"full"})];
  const r = await runTeam(store,{...opts, tasks, maxPromptBytes:850});
  assert.equal(r.stats.calls,2);
  assert.match(read("auto"), /summary-medium/);
  assert.equal(r.tasks[2].status,"failed");
  const cap = await runTeam(store,{...opts,id:"cap",tasks:[job("fail")],maxCalls:1});
  assert.equal(cap.stats.calls,1);
  assert.equal((await resume({id:"cap"})).stats.calls,0);
  const limited = await runTeam(store,{...opts,id:"total",tasks:[job("long"),job("a",["long"],{context:"full"})],maxTotalBytes:1000});
  assert.equal(limited.stats.calls,1);
  assert.equal((await resume({id:"total"})).stats.calls,0);
  assert.ok(limited.stats.totalPromptBytes<=1000);
});

test("journal recovery reconstructs artifact files, rejects changed files and reuses completed work", async t => {
  const {store, opts, resume} = setup(t);
  const r = await runTeam(store,{...opts,tasks:[job("first")]});
  const message = store.readMessages(opts.id)[0];
  const nextRoom = store.loadRoom(opts.id);
  fs.writeFileSync(store.journalFile(opts.id),JSON.stringify({message,nextRoom}));
  fs.writeFileSync(store.transcriptFile(opts.id),"");
  fs.unlinkSync(r.tasks[0].path);
  const after = await resume();
  assert.equal(after.stats.calls,0);
  assert.equal(after.stats.reused,1);
  assert.equal(fs.readFileSync(after.tasks[0].path,"utf8"),message.body);
  fs.unlinkSync(after.tasks[0].path);
  assert.equal((await resume()).stats.calls,0);
  await assert.rejects(resume({tasks:[job("new")]}),/same plan/);
  fs.writeFileSync(r.tasks[0].path,"local changes");
  await assert.rejects(resume(),/artifact changed/);
  assert.equal(fs.readFileSync(r.tasks[0].path,"utf8"),"local changes");
  assert.equal(store.readMessages(opts.id).length,1);
});

test("host answers cannot bypass inbox limits or launch a rejected assignment", async t => {
  const { store, opts, resume } = setup(t);
  const tasks = [job("long"),job("accept",["long"],{guest:"host",context:"full"}),job("last",["accept"])];
  const r = await runTeam(store,{...opts,tasks,maxPromptBytes:800});
  assert.equal(r.inbox.length,0);
  assert.equal(r.tasks[1].status,"failed");
  const ans = {id:"accept",summary:"checked",body:"done"};
  await assert.rejects(resume({answers:[ans]}), /Host inputs/);
  await assert.rejects(resume({answers:[{...ans,id:"last"}]}), /No pending host/);
  assert.equal(store.readMessages(opts.id).length,1);
});

test("MCP reads a single artifact in chunks without invoking another client", async t => {
  const {store,opts} = setup(t);
  await runTeam(store,{...opts,tasks:[job("long"),job("hidden")]});
  const handler = createMcpHandler({baseDir:store.baseDir});
  const read = async args => (await handler.handleRequest({jsonrpc:"2.0",id:1,method:"tools/call",
    params:{name:"symposion_continue",arguments:{room_id:opts.id,read_task:"long",...args}}})).result;
  const first = JSON.parse((await read()).content[0].text);
  assert.equal(first.nextOffset,4096);
  const last = JSON.parse((await read({offset:first.nextOffset})).content[0].text);
  assert.equal(last.nextOffset,null);
  assert.equal(first.body+last.body,"X".repeat(5000));
  assert.equal((await read({run:true})).isError,true);
  assert.equal((await read({read_task:"unknown"})).isError,true);
  assert.equal(store.readMessages(opts.id).length,2);
});

test("MCP can work in the current chat and feed results back while an independent client remains live", async t => {
  const {store,opts,read} = setup(t);
  const {handleRequest} = createMcpHandler({baseDir:store.baseDir});
  const call = async (name,args) => {
    const {result} = await handleRequest({jsonrpc:"2.0",id:7,method:"tools/call",
      params:{name:"symposion_"+name,arguments:{room_id:opts.id,...args}}});
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const tasks = [
    job("slow"),job("answer",[],{guest:"host",delegateTo:"review"}),job("review",["answer"]),
  ];
  const params = {goal:opts.goal,workspace:opts.workspace,tasks,timeout_seconds:6,wait_ms:0};
  const preview = await call("team",params);
  assert.equal(preview.inbox[0].id,"answer");
  assert.equal(preview.roomId,null);
  const initial = await call("team",{...params,run:true});
  assert.equal(initial.status,"running");
  assert.equal(initial.inbox[0].id,"answer");
  assert.equal(initial.stats.calls,1);
  const answers = [{id:"answer",summary:"Host finding",body:"  indented\n",request:"Check my work"}];
  await call("continue",{answers});
  assert.equal(store.readMessages(opts.id).length,0);
  const done = await call("continue",{answers,run:true,wait_ms:10000});
  assert.equal(done.status,"complete",JSON.stringify(done));
  assert.equal(done.stats.calls,2);
  assert.match(read("review"),/Check my work/);
  assert.equal(fs.readFileSync(done.tasks[1].path,"utf8"),answers[0].body);
  await assert.rejects(call("continue",{answers,run:true}), /No pending/);
  assert.equal((await call("continue",{})).status,"complete");
  const prompt = await handleRequest({jsonrpc:"2.0",id:9,method:"prompts/get",
    params:{name:"symposion_work",arguments:{goal:"Build it"}}});
  assert.match(prompt.result.messages[0].content.text,/Build it[\s\S]*symposion_continue/);
});

test("must have room even for the smallest possible handoff",async t=>{
  const {store,opts}=setup(t);
  const tasks=[job("a"),job("b",["a"])];
  const p=await runTeam(store,{...opts,run:false,tasks});
  await assert.rejects(runTeam(store,{...opts,tasks,maxTotalBytes:p.stats.basePromptBytes}),/maxTotalBytes/);
  assert.equal(fs.existsSync(store.baseDir),false);
});
