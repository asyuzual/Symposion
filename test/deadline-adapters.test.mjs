import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAntigravityTurn } from "../src/adapters/antigravity.mjs";
import { prepareTeamTurn } from "../src/adapters/team-turn.mjs";
import { externalAgent } from "../src/adapters/external.mjs";
import { SymposionStore } from "../src/store.mjs";
import { roomUsage } from "../src/usage.mjs";

const skip = process.platform === "win32";

// A client may write its last event and exit 0 while handling termination.
// The process deadline must still win, even when the event looks complete.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-deadline-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "client.mjs");
  fs.writeFileSync(file, `#!/usr/bin/env node
    import fs from "node:fs";
    const args = process.argv.slice(2);
    const codex = args[0] === "exec", agy = args.includes("--sandbox");
    const flag = key => args[args.indexOf(key) + 1];
    const prompt = agy ? flag("-p") : fs.readFileSync(0, "utf8");
    const emit = event => console.log(JSON.stringify(event));
    const structured_output = { summary:"done", body:"sample" };
    const text = JSON.stringify(structured_output);
    const partial = prompt.includes("INCOMPLETE");
    if (agy) {
      const conversation_id = prompt.includes("SENSITIVE") ? "sk-"+"Z".repeat(28) : "conv-123";
      emit({event:"init", conversation_id});
      emit({event:"step_update", step_update:{step_type:"agent_response", text_delta:text}});
      fs.appendFileSync("timers", flag("--print-timeout") + "\\n");
    }
    function terminal() {
      if (codex) {
        emit({type:"item.completed",item:{type:"agent_message",phase:partial ? "commentary" : "final_answer",text}});
        emit({type:"turn.completed"});
      } else if (agy) {
        emit({event:"result",result:{status:"SUCCESS",structured_output:partial ? undefined : structured_output}});
      } else emit({type:"result",subtype:partial ? "error_max_turns" : "success",is_error:false,structured_output});
    }
    if (prompt.includes("LATE")) {
      console.error("private-diagnostic");
      const hold = setInterval(() => {}, 5000);
      process.once("SIGTERM", () => { terminal(); clearInterval(hold); });
    } else terminal();
  `, { mode: 0o700 });
  for (const key of ["SYMPOSION_CODEX_BIN", "SYMPOSION_CLAUDE_BIN", "SYMPOSION_AGY_BIN"]) {
    const old = process.env[key];
    process.env[key] = file;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const store = new SymposionStore(root);
  const room = store.createRoom({ id: "deadlines", goal: "offline", workspace: root });
  const run = (guest, task, timeoutMs = 10000) => prepareTeamTurn(store, room,
    { id: guest.split(":")[0], guest, task }, { planHash: "test", timeoutMs }).run();
  const timers = () => fs.readFileSync(path.join(root, "timers"), "utf8").trim().split("\n");
  return { store, room, run, timers };
}

test("native hard deadlines reject late success and log only safe attempt metadata", { skip }, async t => {
  const { run, store, room, timers } = fixture(t);
  const guests = ["codex", "claude", "agy", "another:agy"];
  const deadlines = [1500, 1600, 1700, 1800];
  const results = await Promise.allSettled(guests.map((guest, i) =>
    run(guest, i === 3 ? "LATE SENSITIVE" : "LATE", deadlines[i])));
  for (const [i, result] of results.entries()) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.code, "EXECUTION_TIMEOUT");
    assert.equal(result.reason.timeoutMs, deadlines[i]);
    assert.equal(result.reason.conversationId, i === 2 ? "conv-123" : undefined);
    assert.doesNotMatch(result.reason.message + JSON.stringify(result.reason), /private-diagnostic|sample|LATE|sk-Z/);
  }
  assert.deepEqual(timers(), ["0s", "0s"]);
  const usage = roomUsage(store, room.id);
  assert.deepEqual(usage.unpublished.map(a => a.timeoutMs), deadlines);
  assert.ok(usage.unpublished.every(a => a.state === "timed_out"));
  assert.doesNotMatch(JSON.stringify(usage), /private-diagnostic|LATE|SENSITIVE|sk-Z|sample/);
  assert.deepEqual(store.readMessages(room.id), []);
});

test("step text, commentary and incomplete result events never become team receipts", { skip }, async t => {
  const { run, store, room } = fixture(t);
  await Promise.all(["codex", "claude", "agy"].map(guest => assert.rejects(run(guest, "INCOMPLETE"))));
  const usage = roomUsage(store, room.id);
  assert.deepEqual(usage.unpublished.map(a => a.state), ["failed", "failed", "failed"]);
  assert.deepEqual(usage.receipts, []);
});

test("team print mode waits for completion, while standalone agy retains its own timeout", { skip }, async t => {
  const { run, timers, room } = fixture(t);
  assert.equal((await run("agy", "finish")).message.body, "sample");
  await runAntigravityTurn({ prompt: "finish", workspace: room.workspace, timeoutMs: 11500 });
  assert.deepEqual(timers(), ["0s", "12s"]);
});

test("external and community process deadlines distinguish timeout from oversized output", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-guest-deadline-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const run = (script, timeoutMs) => externalAgent("stub", [process.execPath, "-e", script])
    .runTurn({ workspace, access: "read", prompt: "fixture", timeoutMs });
  await assert.rejects(run('console.log(JSON.stringify({status:"complete",text:"early"})); setInterval(()=>{},1000)', 500),
    { code: "EXECUTION_TIMEOUT", timeoutMs: 500 });
  await assert.rejects(run('process.stdout.write("x".repeat(5 * 1024 * 1024))', 10000), error =>
    error.code !== "EXECUTION_TIMEOUT" && /output limit/.test(error.message));
});
