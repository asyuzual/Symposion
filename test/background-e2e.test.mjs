import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));

// The guest cannot reply until the test has killed the authorizing MCP
// process. Count actual launches independently of the scheduler's receipts.
const guest = `
  const fs = require("node:fs");
  const { schema, access } = JSON.parse(fs.readFileSync(0, "utf8"));
  if (access !== "read") process.exit(1);
  fs.appendFileSync("calls", "launch\\n");
  const deadline = Date.now() + 30000;
  const timer = setInterval(() => {
    if (!fs.existsSync("calls") || Date.now() > deadline) process.exit(2);
    if (!fs.existsSync("release")) return;
    clearInterval(timer);
    const body = "Delivered after disconnect";
    const reply = schema.required.includes("s")
      ? { s: "Ready", b: body, g: "" } : { summary: "Ready", body };
    console.log(JSON.stringify({ status: "complete", text: JSON.stringify(reply) }));
  }, 20);`;

function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-background-"));
  const env = {
    HOME: workspace, USERPROFILE: workspace, PATH: workspace, TMPDIR: workspace,
    SYMPOSION_HOME: path.join(workspace, "store"),
    SYMPOSION_AGENTS: JSON.stringify({ offline: [process.execPath, "-e", guest] }),
  };
  const connections = [];
  t.after(async () => {
    await Promise.all(connections.map(stop => stop()));
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
  });
  function connect() {
    const child = spawn(process.execPath, [bin, "mcp"], { cwd: workspace, env });
    const exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let error = "", id = 0;
    child.stderr.setEncoding("utf8").on("data", chunk => { error += chunk; });
    async function stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    }
    connections.push(stop);
    async function call(name, args) {
      const params = { name: "symposion_" + name, arguments: args };
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params }) + "\n");
      const line = await lines.next();
      assert.equal(line.done, false, error);
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      assert.ifError(reply.error);
      const text = reply.result.content[0].text;
      assert.equal(reply.result.isError, false, text);
      return JSON.parse(text);
    }
    return { call, stop };
  }
  return { workspace, connect };
}

for (const tool of ["auto", "team"]) {
  test(`MCP ${tool} with wait_ms publishes once after its caller is killed`, { timeout: 45000 }, async t => {
    const { workspace, connect } = fixture(t);
    const calls = path.join(workspace, "calls");
    const goal = "Check a draft";
    const auto = { workspace, goal, pool: ["offline"], check: "Identify missing context" };
    const first = connect();
    let started;
    if (tool === "auto") {
      const draft = await first.call("auto", auto);
      assert.equal(draft.status, "preview");
      assert.ok(draft.roomId && draft.rev);
      assert.equal(fs.existsSync(calls), false);
      started = await first.call("continue", {
        room_id: draft.roomId, rev: draft.rev, run: true, wait_ms: 10,
      });
      assert.equal(started.roomId, draft.roomId);
    } else {
      started = await first.call("team", { workspace, goal, run: true, wait_ms: 10,
        tasks: [{ id: "draft", guest: "offline", task: "Identify missing context" }] });
    }
    assert.equal(started.status, "running");
    const room_id = started.roomId;
    assert.ok(room_id);
    const deadline = Date.now() + 15000;
    while (!fs.existsSync(calls) && Date.now() < deadline) await delay(25);
    assert.ok(fs.existsSync(calls), "guest never started");
    await first.stop();

    // No further permission to run. The second connection can only observe.
    const { call } = connect();
    const active = tool === "auto" ? await call("auto", auto) : await call("continue", { room_id });
    assert.equal(active.roomId, room_id);
    assert.equal(active.status, "running");
    fs.writeFileSync(path.join(workspace, "release"), "");
    let result;
    const until = Date.now() + 15000;
    do {
      result = await call("continue", { room_id, wait_ms: 100 });
      if (result.status !== "running") break;
      await delay(25);
    } while (Date.now() < until);
    assert.equal(result.status, tool === "auto" ? "needs_review" : "complete", JSON.stringify(result));
    assert.equal(result.stats.totalCalls, 1);
    assert.equal(result.tasks[0].status, "done");
    const read_task = tool === "auto" ? "lead" : "draft";
    const delivery = await call("continue", { room_id, read_task });
    assert.equal(delivery.seq, result.tasks[0].seq);
    assert.equal(delivery.body, "Delivered after disconnect");
    if (tool === "auto") assert.equal((await call("auto", auto)).roomId, room_id);
    assert.equal(fs.readFileSync(calls, "utf8"), "launch\n");
  });
}

test("explicit execution limit expires once, independently of response waits", {timeout:20000}, async t => {
  const { workspace, connect } = fixture(t);
  const {call} = connect();
  const request = { workspace, goal:"Evaluate a draft", check:"Find missing clauses", pool:["offline"] };
  const preview = await call("auto", {...request,timeout_seconds:1});
  assert.deepEqual(preview.tasks[0].deadline, {ms:1000,reason:"fixed",samples:0});
  const room_id = preview.roomId;
  const live = await call("continue", {room_id, rev:preview.rev, run:true,wait_ms:0});
  assert.equal(live.status,"running");
  assert.equal(live.background,true);
  const result = await call("continue",{room_id, wait_ms:6000});
  assert.equal(result.status,"incomplete");
  assert.equal(result.tasks[0].status,"timed_out");
  const second = connect();
  const duplicate = await second.call("auto",{...request, timeout_seconds:1});
  assert.equal(duplicate.mode,"stopped");
  assert.equal(duplicate.roomId,room_id);
  assert.equal(duplicate.tasks[0].status,"timed_out");
  const resume = await second.call("continue", {room_id, rev:result.rev, run:true});
  assert.equal(resume.stats.calls,0);
  assert.equal(resume.tasks[0].status,"timed_out");
  const next = await second.call("auto", request);
  assert.equal(next.status,"preview");
  assert.equal(next.tasks[0].deadline.samples,0);
  assert.match(next.tasks[0].deadline.reason,/timeout 1000ms/);
  assert.equal(fs.readFileSync(path.join(workspace,"calls"),"utf8"),"launch\n");
});

test("simultaneous starts of two matching auto previews share one worker", {timeout:20000}, async t=>{
  const { workspace, connect } = fixture(t);
  const request = {workspace, goal:"Evaluate a draft",check:"Find omissions",pool:["offline"]};
  const hosts=[connect(),connect()];
  const previews=await Promise.all(hosts.map(h=>h.call("auto",request)));
  const reports=await Promise.all(hosts.map((h,i)=>h.call("continue",{
    room_id:previews[i].roomId,run:true,rev:previews[i].rev,wait_ms:25
  })));
  assert.equal(reports[0].roomId,reports[1].roomId);
  fs.writeFileSync(path.join(workspace,"release"),"");
  const result=await hosts[0].call("continue",{room_id:reports[0].roomId,wait_ms:5000});
  assert.equal(result.status,"needs_review");
  assert.equal(result.stats.totalCalls,1);
  assert.equal(fs.readFileSync(path.join(workspace,"calls"),"utf8"),"launch\n");
});

test("a detached schedule accepts host work and runs downstream after disconnection", {timeout:20000}, async t=>{
  const {workspace,connect} = fixture(t);
  const first=connect();
  const draft=await first.call("team",{workspace,goal:"Validate a change",run:true,wait_ms:0,tasks:[
    {id:"lead",guest:"offline",task:"Evaluate data"},
    {id:"check",guest:"host",task:"Set criteria"},
    {id:"last",guest:"offline",needs:["lead","check"],task:"Compare findings"},
  ]});
  const room_id=draft.roomId;
  assert.equal(draft.inbox[0].id,"check");
  const live=await first.call("continue",{room_id,run:true,wait_ms:0,
    answers:[{id:"check",summary:"Ready",body:"Check every element."}]});
  assert.equal(live.tasks[1].status,"done");
  await first.stop();
  fs.writeFileSync(path.join(workspace,"release"),"");
  const result=await connect().call("continue",{room_id,wait_ms:6000});
  assert.equal(result.status,"complete");
  assert.equal(result.stats.totalCalls,2);
  assert.equal(result.tasks.every(t=>t.status==="done"),true);
  assert.equal(fs.readFileSync(path.join(workspace,"calls"),"utf8"),"launch\nlaunch\n");
});


test("the reviewed per-client budgets stay frozen across later timing observations", async t => {
  const {workspace,connect}=fixture(t);
  const {call}=connect();
  const request={workspace,goal:"Draft a note",check:"Confirm it is concise",pool:["offline"]};
  const draft=await call("auto",request);
  assert.equal(draft.tasks[0].deadline.samples,0);
  fs.writeFileSync(path.join(workspace,"release"),"");
  const other=await call("team",{workspace,goal:"Different draft",run:true,
    tasks:[{id:"writer",guest:"offline",task:"Draft a note"}]});
  assert.equal(other.status,"complete");
  const room_id=draft.roomId;
  const result=await call("continue",{room_id,rev:draft.rev,run:true});
  assert.equal(result.status,"needs_review");
  const saved=JSON.parse(fs.readFileSync(path.join(workspace,"store","rooms",room_id,"team.json")));
  assert.deepEqual(saved.deadlines.lead,draft.tasks[0].deadline);
  const refreshed=await call("auto",{...request,fresh:true});
  assert.equal(refreshed.tasks[0].deadline.samples,2);
  const preview=await call("team",{workspace,goal:"Review code",tasks:[
    {id:"a",guest:"claude",task:"Investigate complex architecture"},
    {id:"b",guest:"gemini:antigravity",task:"Investigate complex architecture"},
    {id:"c",guest:"host",task:"Verify findings"},
  ]});
  assert.ok(preview.tasks[1].deadline.ms>preview.tasks[0].deadline.ms);
  assert.equal(preview.tasks[2].deadline,undefined);
  assert.equal(fs.readFileSync(path.join(workspace,"calls"),"utf8"),"launch\nlaunch\n");
});
