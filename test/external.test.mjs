import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-external-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const script = path.join(cwd, "guest fixture.mjs");
  fs.writeFileSync(script, `
    import fs from "node:fs";
    const input = JSON.parse(fs.readFileSync(0,"utf8"));
    const {handle} = input;
    const leaked = ["SYMPOSION_AGENTS","OPENAI_API_KEY"].filter(k => k in process.env);
    fs.appendFileSync("calls", JSON.stringify({input, leaked, argv:process.argv.slice(2)}) + "\\n");
    if (handle === "partial") console.log('{"status":"complete","text":"truncated');
    else if (handle === "limited") console.log('{"status":"quota"}');
    else {
      console.log(JSON.stringify({status:"complete", text:"reply-" + handle,
        usageScope:handle === "cumulative" ? "thread_cumulative" : "turn_delta",
        usage:{inputTokens:7,cachedInputTokens:2,outputTokens:1}}));
      if (handle === "failed") process.exitCode = 1;
    }
  `);
  const argv = [process.execPath, script, "fixed"];
  const env = { HOME:cwd, USERPROFILE:cwd, PATH:cwd, TMPDIR:cwd, OPENAI_API_KEY:"sentinel",
    SYMPOSION_HOME:path.join(cwd, "store"), SYMPOSION_AGENTS:JSON.stringify({research:argv, critic:argv}) };
  function run(args, { fail = false, input = "" } = {}) {
    const r = spawnSync(process.execPath, [bin, ...args, "--json"], {cwd, env, input, encoding:"utf8", timeout:10000});
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    assert.equal(r.status === 0, !fail, args.join(" ") + "\n" + r.stderr + r.stdout);
    if (!fail || args[0] === "ask") return JSON.parse(r.stdout);
  }
  const log = path.join(cwd, "calls");
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  return {run, env, calls, argv};
}

test("external guests are discoverable, read-only and never launched for previews", t => {
  const {run, calls} = fixture(t);
  const description = run(["describe"]);
  const guest = description.adapters.find(a => a.id === "research");
  assert.ok(guest.enabled && guest.kind === "community" && !guest.resume && !guest.edit);
  assert.equal(description.guestProtocol.schemaVersion, 1);
  assert.equal(description.guestProtocol.transport, "stdio");
  assert.doesNotMatch(JSON.stringify(description), /guest fixture/);
  const input = JSON.stringify({jsonrpc:"2.0", id:1, method:"tools/list"}) + "\n";
  const tool = run(["mcp"], {input}).result.tools.find(t => t.name === "symposion_summon");
  assert.ok(tool.inputSchema.properties.runtime.enum.includes("research"));
  assert.equal(run(["ask","--guests","research","--goal","Preview"]).mode, "preview");
  run(["host","review","--goal","Check writes"]);
  run(["summon","review","--runtime","research","--access","edit"], {fail:true});
  assert.deepEqual(calls(), []);
  const params = {name:"symposion_summon", arguments:{runtime:"research",room_id:"review"}};
  const request = JSON.stringify({jsonrpc:"2.0", id:2, method:"tools/call", params}) + "\n";
  const reply = run(["mcp"], {input:request}).result;
  assert.equal(JSON.parse(reply.content[0].text).message.body, "reply-research");
  assert.equal(calls().length, 1);
});

test("external blind guests receive independent stdin requests and stateless follow-ups", t => {
  const {run, calls} = fixture(t);
  const goal = "独立作答。\nDo not interpret --flags or $HOME.";
  const result = run(["ask","--id","trial","--guests","one:research:abc,two:critic","--goal",goal,"--run"]);
  assert.deepEqual(result.answers.map(a => a.body).sort(), ["reply-one","reply-two"]);
  const opening = calls();
  assert.equal(opening.length, 2);
  for (const {input, argv, leaked} of opening) {
    assert.equal(input.schemaVersion, 1);
    assert.ok(input.schema.required.includes("body"));
    assert.equal(input.access, "read");
    assert.equal(input.model, input.handle === "one" ? "abc" : null);
    assert.ok(input.prompt.includes(goal));
    assert.doesNotMatch(input.prompt, /reply-one|reply-two/);
    assert.deepEqual(argv, ["fixed"]);
    assert.deepEqual(leaked, []);
  }
  const next = run(["summon","trial","--runtime","research","--as","one","--effort","low"]);
  assert.equal(next.sessionId, null);
  assert.equal(next.message.provenance.resumed, false);
  const follow = calls().at(-1).input;
  assert.equal(follow.effort, "low");
  assert.match(follow.prompt, /reply-one/);
  assert.match(follow.prompt, /reply-two/);
  assert.equal(run(["usage","trial"]).receipts[0].fresh, 5);
});

test("invalid registrations cannot start a client or shadow a built-in", t => {
  const {run, env, argv, calls} = fixture(t);
  run(["host","saved","--goal","Existing room"]);
  for (const invalid of ["{", {research:["./guest"]}, {"bad id":argv}, {human:argv}, {echo:argv}, {codex:argv}]) {
    env.SYMPOSION_AGENTS = typeof invalid === "string" ? invalid : JSON.stringify({research:argv, ...invalid});
    const error = run(["ask","--goal","Test","--guests","research","--run"], {fail:true});
    assert.equal(error.ok, false);
    assert.match(error.error.message, /SYMPOSION_AGENTS/);
    assert.doesNotMatch(error.error.message, /guest fixture/);
  }
  assert.equal(run(["ask","--guests","codex","--goal","Ambiguous"], {fail:true}).ok, false);
  assert.equal(run(["ask","--guests","claude","--goal","Unrelated"]).mode, "preview");
  assert.ok(run(["--version"]).version);
  assert.deepEqual(run(["read","saved"]).messages, []);
  assert.deepEqual(calls(), []);
});

test("partial output, nonzero exits and quota pauses never publish replies", t => {
  const {run} = fixture(t);
  run(["host","review","--goal","Check results"]);
  const summon = name => ["summon","review","--runtime","research","--as",name];
  for (const name of ["failed","partial","cumulative"]) run(summon(name), {fail:true});
  assert.equal(run(summon("limited")).mode, "paused_quota");
  const usage = run(["usage","review"]);
  assert.deepEqual(usage.receipts, []);
  assert.deepEqual(usage.unpublished.map(a => a.state), ["failed","failed","failed","paused_quota"]);
});

test("personal guest executables appear at startup and cannot replace registered commands",
  { skip: process.platform === "win32" }, t => {
    const { run, env, calls } = fixture(t);
    const dir = path.join(env.HOME, ".symposion", "guests");
    const project = path.join(env.SYMPOSION_HOME, "guests");
    for (const d of [dir, project]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const script = `#!${process.execPath}
      const fs = require("node:fs");
      const q = JSON.parse(fs.readFileSync(0, "utf8"));
      fs.appendFileSync("calls", JSON.stringify(q) + "\\n");
      console.log(JSON.stringify({status:"complete",text:"reply from "+q.handle}));
    `;
    for (const name of ["reader", "research", "codex", "echo", "dsh", "BadName", "inert", "writable"])
      fs.writeFileSync(path.join(dir, name), script, { mode: name === "inert" ? 0o600 : 0o700 });
    fs.chmodSync(path.join(dir, "writable"), 0o777);
    fs.symlinkSync(path.join(dir, "reader"), path.join(dir, "link"));
    fs.writeFileSync(path.join(project, "unexpected"), script, { mode: 0o700 });
    const ids = () => run(["adapters"]).filter(a => a.enabled).map(a => a.id);
    assert.deepEqual(ids(), ["codex","claude","antigravity","research","critic","reader"]);
    const args = ["ask", "--guests", "reader,research", "--goal", "Review"];
    assert.equal(run(args).mode, "preview");
    assert.deepEqual(calls(), []);
    const round = run([...args, "--run"]);
    assert.deepEqual(round.answers.map(a => a.body).sort(), ["reply from reader", "reply-research"]);
    const request = calls().find(c => c.handle === "reader");
    assert.equal(request.access, "read");
    assert.equal(request.schemaVersion, 1);
    assert.doesNotMatch(request.prompt, /reply-research/);
    fs.chmodSync(dir, 0o777);
    assert.ok(!ids().includes("reader"));
  });
