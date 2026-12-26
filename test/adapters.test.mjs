// Shared CLI conformance checks. All provider responses here come from fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { community } from "../src/adapters/community.mjs";
import { communityCli } from "../src/adapters/community-cli.mjs";
import { defineAdapter } from "../src/adapters/contract.mjs";
import { PAID_API_KEY_VARS } from "../src/discovery.mjs";
import { echo } from "../examples/echo/adapter.mjs";

const request = {
  workspace: os.tmpdir(), prompt: "Review this.\n请独立作答。", sessionId: null,
  model: null, access: "read", timeoutMs: 5000, pureSubscription: true,
};
const simulated = (spec, stdout, code = 0, stderr = "") =>
  communityCli(spec, async () => ({ stdout, code, stderr })).runTurn(request);

for (const spec of community) {
  const f = JSON.parse(fs.readFileSync(new URL("../examples/" + spec.id + "/fixtures.json", import.meta.url)));
  test(spec.id + ": complete, read-only, private input and correct session forwarding", async () => {
    const calls = [];
    const client = communityCli(spec, async call => {
      calls.push(call);
      return { code: 0, stdout: f.success, stderr: "" };
    });
    for (const id of spec.resume ? [null, "s1"] : [null]) {
      const result = await client.runTurn({ ...request, sessionId: id });
      assert.equal(result.text, "Hello");
      assert.equal(result.vendor, spec.vendor);
      assert.equal(result.sessionId, spec.resume ? "s1" : null);
      const call = calls.at(-1);
      assert.equal(call.command, spec.command);
      assert.equal(call.input, request.prompt);
      assert.equal(call.args.join(" ").includes(request.prompt), false);
      assert.equal(call.cwd, request.workspace);
      assert.equal(call.timeoutMs, request.timeoutMs);
      for (const key of [...PAID_API_KEY_VARS, "NODE_OPTIONS", "SYMPOSION_ADAPTERS"])
        assert.equal(Object.hasOwn(call.env, key), false);
      if (spec.resume) {
        assert.equal(call.args.includes("s1"), !!id);
        assert.equal(call.args.includes(f.resumeArg), !!id);
      }
    }
    const before = calls.length;
    await assert.rejects(client.runTurn({ ...request, access: "edit" }), /unsupported access/);
    if (!spec.resume) await assert.rejects(client.runTurn({ ...request, sessionId: "s1" }), /cannot resume/);
    assert.equal(calls.length, before);
  });
  test(spec.id + ": reject truncated, unsuccessful or invalid replies", async () => {
    for (const key of ["partial","failed"]) {
      assert.ok(f[key]?.length);
      await assert.rejects(simulated(spec, f[key]), /invalid response|no successful terminal/);
    }
    await assert.rejects(simulated(spec, f.success, 1, "bad token"), /exit 1/);
    if (spec.resume) {
      const client = communityCli(spec, async () => ({ code: 0, stdout: f.success }));
      await assert.rejects(client.runTurn({ ...request, sessionId: "s2" }), /changed session/);
    }
  });
  test(spec.id + ": quota failures carry the pause signal", async () => {
    await assert.rejects(simulated(spec, f.quota, 1), { code: "QUOTA_EXHAUSTED" });
    await assert.rejects(simulated(spec, f.quota), { code: "QUOTA_EXHAUSTED" });
    await assert.rejects(simulated(spec, f.partial, 1, "429 quota exceeded"), { code: "QUOTA_EXHAUSTED" });
  });
}

test("contract rejects malformed metadata, empty answers and broken token counters", async () => {
  for (const id of ["agy","human","../client","two words","constructor"])
    assert.throws(() => defineAdapter({ ...echo, id }), /adapter id/);
  assert.throws(() => defineAdapter({id:"guest"}), /expected provider/);
  await assert.rejects(simulated(echo, JSON.stringify({type:"done",thread:"ok",answer:" "})), /missing final/);
  for (const tokens of [{}, {inputTokens:2,cachedInputTokens:5,outputTokens:1},
    {inputTokens:3,outputTokens:-1}, {inputTokens:1.5,outputTokens:0}]) {
    await assert.rejects(simulated(echo, JSON.stringify({type:"done",thread:"ok",answer:"ok",tokens})), /invalid usage/);
  }
});

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-adapter-"));
  t.after(() => fs.rmSync(tmp, {recursive:true,force:true}));
  const options = {cwd:tmp,encoding:"utf8",timeout:10000,env:{...process.env,HOME:tmp,SYMPOSION_ADAPTERS:"echo"}};
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [bin,...args,"--json"],options));
  cli("host","sample","--goal","Test the adapter.");
  return {cli,options};
}

test("runtime selection is opt-in and rejects filenames and mixed write rosters", t => {
  const {options,cli}=setup(t);
  const disabled = {...options, env:{...options.env,PATH:options.cwd,SYMPOSION_ADAPTERS:"",SYMPOSION_AGENTS:""}};
  const list=JSON.parse(execFileSync(process.execPath,[bin,"adapters","--json"],disabled));
  assert.deepEqual(list.filter(x=>x.enabled).map(a=>a.id),["codex","claude","antigravity"]);
  for (const [opt, args, reason] of [
    [disabled,["summon","sample","--runtime","echo"],/disabled/],
    [options,["summon","sample","--runtime","..\/echo.mjs"],/Unknown runtime/],
    [options,["blind","sample","--guests","echo,second:echo","--access","edit"],/unsupported access/],
  ]) {
    const result = spawnSync(process.execPath,[bin,...args],opt);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,reason);
  }
  assert.equal(cli("usage","sample").receipts.length,0);
});

test("local CLI demo goes through real dispatch, delta, blind, relay and usage", t=>{
  const {cli}=setup(t);
  const summon = (...args) => cli("summon","sample","--runtime","echo",...args);
  assert.equal(summon("--dry-run").provider,"Local demo");
  assert.equal(cli("usage","sample").receipts.length,0);
  const first=summon();
  assert.ok(first.sessionId);
  assert.equal(first.mode,"fresh_thread");
  assert.equal(first.message.usage,null);
  cli("post","sample","--message","Only one delta.");
  const next=summon("--compact");
  assert.equal(next.sessionId,first.sessionId);
  assert.equal(next.deltaCount,1);
  assert.equal(next.mode,"delta_resumed");
  const blind=cli("blind","sample","--guests","echo,second:echo");
  assert.deepEqual(blind.errors,[]);
  assert.equal(blind.results.length,2);
  assert.notEqual(blind.results[0].sessionId,first.sessionId);
  assert.notEqual(blind.results[0].sessionId,blind.results[1].sessionId);
  assert.ok(blind.results.every(x=>x.deltaCount===0));
  const relay=cli("relay","sample","--between","echo,second:echo","--directed","--turns","2");
  assert.equal(relay.stopReason,"no_handoff");
  const report=cli("usage","sample");
  assert.equal(report.receipts.length,5);
  assert.ok(report.receipts.every(r=>r.provider==="Local demo" && r.fresh===null));
  assert.deepEqual(report.unpublished,[]);
});

test("enabled adapters appear in MCP schema and the room invitation picker", async t=>{
  const {options}=setup(t);
  const req=(id,method,params)=>JSON.stringify({jsonrpc:"2.0",id,method,params});
  const input=[req(1,"tools/list",{}),req(2,"tools/call",{name:"symposion_summon",
    arguments:{runtime:"echo",room_id:"sample",dry_run:true}})].join("\n")+"\n";
  const out=execFileSync(process.execPath,[bin,"mcp"],{...options,input});
  const events=out.trim().split("\n").map(x=>JSON.parse(x));
  const tool=events.find(e=>e.id===1).result.tools.find(x=>x.name==="symposion_summon");
  assert.ok(tool.inputSchema.properties.runtime.enum.includes("echo"));
  assert.equal(JSON.parse(events.find(e=>e.id===2).result.content[0].text).mode,"preview");
  const url = new URL("../src/ui-page.mjs", import.meta.url).href;
  const html=execFileSync(process.execPath,["--input-type=module","-e",
    "import {renderSalonHtml} from "+JSON.stringify(url)+";console.log(renderSalonHtml());"], options);
  assert.match(html, /name="invRuntime-pick" data-community value="echo"\/><span>echo \(community\)/);
  new Function(html.split("<script>")[1].split("</script>")[0]);
});

test("an adapter without native threads runs without inventing a session", async () => {
  const reply = await simulated({ ...echo, resume: false }, JSON.stringify({
    type: "done", thread: "discard", answer: "test",
  }));
  assert.equal(reply.sessionId, null);
  assert.equal(reply.usage, null);
});

test("a community CLI that hangs is stopped and no partial reply is returned", async () => {
  const client = communityCli({ ...echo, args: () => ["-e", "setInterval(() => {}, 1000)"] });
  await assert.rejects(client.runTurn({ ...request, timeoutMs: 150 }), /timed out/);
});
