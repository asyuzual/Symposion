// Offline: observe exactly what the Claude adapter sends, with no model or network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SymposionStore } from "../src/store.mjs";
import { runBlindRound, runRelay, summonIntoRoom } from "../src/adapters/index.mjs";
import { discoverClaudeBinary } from "../src/discovery.mjs";

function fixture(t, mode = "review") {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"sym-rounds-"));
  const fake = path.join(tmp, "mock.mjs");
  const workspace = path.join(tmp, "workspace");
  fs.mkdirSync(workspace);
  const file = name => path.join(workspace, name);
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from "node:fs";
import { randomUUID } from "node:crypto";
const prompt = fs.readFileSync(0,"utf8");
const index = process.argv.indexOf("--resume");
const resume = index < 0 ? null : process.argv[index + 1];
const session_id = resume ?? randomUUID();
const body = "BODY-" + randomUUID();
fs.writeFileSync(body, JSON.stringify({prompt,resume}));
if (prompt.includes("as @slow ")) {
  fs.writeFileSync("waiting", "");
  for(let i=0; i<500 && !fs.existsSync("release"); i++) await new Promise(r=>setTimeout(r,10));
}
if (prompt.includes("as @broken ")) process.exit(2);
if (process.argv.includes("auto")) fs.writeFileSync("proof", "edited");
const critique = prompt.includes("as @alpha ") && !prompt.includes("BLIND ROUND 1");
console.log(JSON.stringify({type:"result",session_id,is_error:false,
  structured_output:{intent:"proposal",body,
    objections:critique ? [{text:"NEW-CRITIQUE"}] : [],
    resolutions:critique ? [{id:"O1",status:"agreed"}] : []}}));
`, { mode: 0o700 });
  const previous = { TMPDIR:process.env.TMPDIR, SYMPOSION_CLAUDE_BIN:process.env.SYMPOSION_CLAUDE_BIN };
  t.after(() => {
    for (const [k,v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, {recursive:true, force:true});
  });
  process.env.TMPDIR = tmp;
  process.env.SYMPOSION_CLAUDE_BIN = fake;
  assert.equal(discoverClaudeBinary()?.path, fake);
  const store = new SymposionStore(path.join(tmp, "store"));
  const roster = ["alpha:claude", "beta:claude"];
  for (const id of ["red", "blue"]) {
    store.createRoom({id, workspace, mode, goal:"GOAL-" + id});
    store.pinContext(id, {kind:"note", note:"PIN-" + id});
    store.postMessage(id, {from:"human", intent:"proposal", body:"BODY-" + id,
      objections:[{text:"LEDGER-" + id}]});
  }
  store.savePrecedent({workspace, sourceRoomId:"blue", decision:"SAVED-DECISION"});
  const body = turn => turn.message.body;
  const seen = (turn, expectedSession, expectedBodies) => {
    const {prompt,resume} = JSON.parse(fs.readFileSync(path.join(workspace, body(turn)), "utf8"));
    assert.equal(resume, expectedSession);
    if (resume) assert.equal(turn.sessionId, resume);
    assert.deepEqual((prompt.match(/BODY-[\w-]+/g) || []).sort(), expectedBodies.slice().sort());
    assert.equal(turn.deltaCount, expectedBodies.length);
    return prompt;
  };
  const blind = async (id, seats = roster, newPin = false) => {
    const {results, errors} = await runBlindRound(store,id,seats);
    assert.deepEqual(errors, []);
    assert.equal(results.length, seats.length);
    for (const turn of results) {
      const prompt = seen(turn,null,[]);
      assert.match(prompt, /BLIND ROUND 1/);
      assert.match(prompt, new RegExp("GOAL-" + id));
      assert.match(prompt, new RegExp("PIN-" + id));
      assert.equal(prompt.includes("PIN-new"), newPin);
      assert.doesNotMatch(prompt, /LEDGER-|SAVED-DECISION|BANQUET\.md/);
      assert.doesNotMatch(prompt, id === "red" ? /GOAL-blue|PIN-blue/ : /GOAL-red|PIN-red|PIN-new/);
    }
    return results;
  };
  const call = (id, options={}) => summonIntoRoom(store,id,{runtime:"claude",handle:"alpha",...options});
  return {store, roster, body, seen, blind, call, file};
}

test("review defers critiques and ledger changes, reopening keeps earlier history out of follow-ups", async t => {
  const {store, roster, body, seen, blind, call} = fixture(t);
  const [a,b] = await blind("red");
  const [c] = await blind("blue", [roster[0]]);
  assert.equal(new Set([a.sessionId,b.sessionId,c.sessionId]).size, 3);

  const [d,e] = (await runRelay(store,"red",roster,{maxTurns:2})).turns;
  const first = seen(d,a.sessionId,["BODY-red",body(b)]);
  const second = seen(e,b.sessionId,["BODY-red",body(a)]);
  for (const prompt of [first, second]) {
    assert.match(prompt,/LEDGER-red/);
    assert.doesNotMatch(prompt,/SAVED-DECISION|NEW-CRITIQUE/);
    assert.doesNotMatch(prompt,/LEDGER-blue|PIN-/);
  }

  store.pinContext("red",{kind:"note",note:"PIN-new"});
  const blueTurn = await call("blue");
  const blue = seen(blueTurn,c.sessionId,["BODY-blue"]);
  assert.match(blue,/LEDGER-blue/);
  assert.doesNotMatch(blue,/LEDGER-red|PIN-|SAVED-DECISION/);
  const f = await call("red",{noPrecedents:true});
  const refreshed = seen(f,a.sessionId,[body(e)]);
  assert.match(refreshed,/NEW-CRITIQUE/);
  assert.doesNotMatch(refreshed,/LEDGER-red/);
  assert.match(refreshed,/PIN-red/);
  assert.match(refreshed,/PIN-new/);
  assert.doesNotMatch(refreshed,/PIN-blue|SAVED-DECISION/);

  const [g,h] = await blind("red", roster, true);
  assert.equal(new Set([a,b,c,g,h].map(turn=>turn.sessionId)).size, 5);
  const after = seen(await call("red"), g.sessionId, [body(h)]);
  assert.doesNotMatch(after,/SAVED-DECISION|NEW-CRITIQUE|LEDGER-red|BANQUET\.md/);
  seen(await call("red",{handle:"beta",noResume:true}),null,[body(g),body(h)]);
  assert.doesNotMatch(after,/PIN-/);

  const fresh = await call("blue",{noResume:true});
  const full = seen(fresh,null,["BODY-blue",body(c),body(blueTurn)]);
  assert.match(full,/PIN-blue/);
  assert.doesNotMatch(full,/PIN-red|PIN-new|LEDGER-red/);
});

test("free discussion passes replies on immediately", async t => {
  const {blind, call, seen, body} = fixture(t, "freeform");
  const [a,b] = await blind("red");
  const first = await call("red");
  seen(await call("red",{handle:"beta"}), b.sessionId, ["BODY-red",body(a),body(first)]);
});

test("a guest left out of the new round cannot resume its earlier session", async t => {
  const {store, blind, call, seen, body} = fixture(t);
  await blind("red");
  const [fresh] = await blind("red",["alpha:claude"]);
  const rejoin = await call("red",{handle:"beta"});
  assert.equal(rejoin.mode, "fresh_thread");
  seen(rejoin, null, [body(fresh)]);
  assert.equal(store.readMessages("red").length,5);
});

async function holdRound(store, file, pending = runBlindRound(store, "red", ["fast:claude", "slow:claude"])) {
  for(let i=0; i<300 && !fs.existsSync(file("waiting")); i++) await new Promise(r=>setTimeout(r,10));
  assert.ok(fs.existsSync(file("waiting")));
  await new Promise(r=>setTimeout(r,80));
  return () => { fs.writeFileSync(file("release"), ""); return pending; };
}

test("blind intake withholds fast replies, other rooms stay available and manual posts survive", async t => {
  const {store, file, call, blind} = fixture(t);
  const release = await holdRound(store, file);
  try {
    await blind("blue");
    assert.equal(store.readMessages("red").length, 1);
    assert.equal((await call("red", {dryRun:true})).deltaCount, 1);
    await assert.rejects(call("red"), /in progress/);
    await assert.rejects(runBlindRound(store, "red", ["other:claude"]), /in progress/);
    store.postMessage("red", {from:"human", body:"BODY-mid"});
  } finally {
    const round = await release();
    assert.deepEqual(round.errors, []);
    assert.equal(round.results.length, 2);
    assert.equal(round.snapshotSeq, 1);
  }
  assert.equal((await call("red",{handle:"fast"})).deltaCount, 3);
});

test("a changed file blocks all pending replies and further calls until re-pinned", async t => {
  const {store, file, call} = fixture(t);
  fs.writeFileSync(file("proof"), "old");
  store.pinContext("red", {target:"proof"});
  const release = await holdRound(store, file);
  fs.writeFileSync(file("proof"), "new");
  const round = await release();
  assert.equal(round.errors.length, 2);
  assert.equal(round.results.length, 0);
  for (const e of round.errors) assert.match(e.error, /changed.*re-pin/i);
  assert.equal(store.readMessages("red").length, 1);
  await assert.rejects(call("red"), /changed.*re-pin/i);
  store.pinContext("red", {target:"proof"});
  const partial = await runBlindRound(store, "red", ["reader:claude", "broken:claude"]);
  assert.equal(partial.results.length, 1);
  assert.equal(partial.errors.length, 1);
  assert.equal(store.readMessages("red").length, 2);
});

test("manual blind posts cannot rewind a later round's history boundary", async t => {
  const {store, blind, call, seen, body} = fixture(t);
  await blind("red");
  const [a,b] = await blind("red");
  store.postMessage("red", {from:"desktop", body:"BODY-late", blindRound:true});
  const prompt = seen(await call("red"), a.sessionId, [body(b), "BODY-late"]);
  assert.doesNotMatch(prompt, /LEDGER-red/);
});

test("late replies and quota changes leave a closed room closed until a person reopens it", async t => {
  const {store, file} = fixture(t);
  const release = await holdRound(store, file);
  store.concludeRoom("red", {summary:"Decision stands"});
  const pending = await release();
  assert.equal(pending.results.length, 2);
  const closed = () => {
    const {status, phase, floor} = store.loadRoom("red");
    assert.deepEqual([status,phase,floor], ["concluded","concluded","human"]);
  };
  closed();
  store.pauseParticipantQuota("red", "fast", {reason:"late quota error"});
  closed();
  store.resumeParticipantQuota("red", "fast");
  closed();
  store.postMessage("red",{from:"human",body:"A follow-up"});
  assert.equal(store.loadRoom("red").phase,"deliberation");
});

test("edits keep their receipts, while blind intake never starts a writer", async t => {
  const {store, file, call, roster} = fixture(t);
  fs.writeFileSync(file("proof"), "original");
  store.pinContext("red", {target:"proof"});
  await assert.rejects(runBlindRound(store,"red",roster,{access:"edit"}), /require read access/);
  assert.equal(fs.readFileSync(file("proof"),"utf8"), "original");
  const edit = await call("red",{access:"edit"});
  assert.equal(fs.readFileSync(file("proof"),"utf8"), "edited");
  assert.equal(store.loadRoom("red").participants.alpha.nativeSessionId, edit.sessionId);
  await assert.rejects(call("red"), /changed.*re-pin/i);
  store.pinContext("red",{target:"proof"});
  assert.equal((await call("red")).sessionId, edit.sessionId);
});

test("concurrent readers share a room while other processes cannot overlap blind intake or edits", async t => {
  const {store, file, call} = fixture(t);
  const release = await holdRound(store, file, call("red", {handle:"slow"}));
  try {
    const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
    const attempt = spawnSync(process.execPath,
      [bin,"blind","red","--guests","echo","--home",store.baseDir,"--json"],
      {encoding:"utf8", env:{...process.env, SYMPOSION_ADAPTERS:"echo"},timeout:3000});
    assert.notEqual(attempt.status, 0);
    assert.match(attempt.stderr + attempt.stdout, /in progress/);
    await assert.rejects(call("red",{access:"edit"}), /in progress/);
    await assert.rejects(call("red",{handle:"slow"}), /in progress/);
    const peer = await call("red",{handle:"peer"});
    assert.equal(peer.message.seq, 2);
  } finally {
    const reply = await release();
    assert.equal(reply.message.seq,3);
  }
  assert.equal((await call("red",{handle:"slow"})).deltaCount,1);
});

test("an overdue concurrent review cannot hide a newer manual post", async t => {
  const {store, blind, call, file} = fixture(t);
  // Simulate a third review seat without blocking the original intake.
  await blind("red");
  store.postMessage("red",{from:"slow", body:"BODY-slow", blindRound:true});
  const release = await holdRound(store, file, call("red",{handle:"slow"}));
  await call("red");
  store.postMessage("red",{from:"human",body:"BODY-update"});
  await release();
  const answer = await call("red",{handle:"beta"});
  const {prompt} = JSON.parse(fs.readFileSync(file(answer.message.body),"utf8"));
  assert.match(prompt,/BODY-update/);
});

test("untagged decisions stay out of other rooms even with matching keywords", async t => {
  const {store, call} = fixture(t);
  const {workspace} = store.loadRoom("red");
  store.savePrecedent({workspace, sourceRoomId:"blue", decision:"GOAL-red"});
  assert.deepEqual((await call("red")).recalledPrecedentIds, []);
  const tagged = store.savePrecedent({workspace, sourceRoomId:"blue", decision:"Deliberately shared", tags:["red"]});
  assert.deepEqual((await call("red")).recalledPrecedentIds, [tagged.id]);
  assert.deepEqual((await call("red",{noPrecedents:true})).recalledPrecedentIds, []);
});
