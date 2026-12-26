import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { briefDeadline, briefPrompt, executeBrief } from "../src/brief.mjs";
import { runClaudeTurn } from "../src/adapters/claude.mjs";

const skip = process.platform === "win32";
const stamp = "abcd".repeat(8);
const packet = { goal: "Add values", check: "Total only", ask: "Sum", view: "abc",
  put: [{ id: "a", kind: "evidence", value: "21" }], drop: [] };
const job = { guest: "claude", packet, stamp };
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-brief-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stub = path.join(dir, "client.cjs");
  fs.writeFileSync(stub, `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const agy = args.includes("--sandbox"), codex = args[0] === "exec";
    const prompt = agy ? args[args.indexOf("-p")+1] : fs.readFileSync(0, "utf8");
    const mode = JSON.parse(prompt.split("\\n").at(-1)).ask;
    const ack = prompt.match(/receipt for this and later turns: ([a-f0-9]+)/)?.[1];
    if (ack) fs.writeFileSync("receipt",ack);
    const leaks = ["ANTHROPIC_API_KEY","OPENAI_API_KEY","GEMINI_API_KEY"].filter(k => k in process.env);
    fs.appendFileSync("log", JSON.stringify({ args, prompt, leaks })+"\\n");
    if (mode === "quota") { console.error("quota exceeded 429 PRIVATE"); process.exit(1); }
    const reply = { ack: mode === "lost" ? "lost" : fs.readFileSync("receipt","utf8"),
      answer: mode === "echo" ? ack : '{"total":21}' };
    if (mode === "extra") reply.extra = "PRIVATE";
    const emit = x => console.log(JSON.stringify(x));
    const usage = {input_tokens:8,output_tokens:3};
    if (codex) {
      emit({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(reply)}});
      emit({type:"turn.completed",usage});
    } else if (agy) {
      emit({event:"result",result:{status:"SUCCESS",structured_output:reply,usage}});
    } else {
      if (mode === "changed") emit({type:"system",subtype:"init",session_id:"unexpected"});
      if (mode === "compact") emit({type:"system",subtype:"compact_boundary"});
      const session_id = mode === "missing" ? null : mode === "swapped" ? "other" : "private-1";
      emit({type:"result",subtype:"success",session_id,structured_output:reply,usage});
    }
  `, { mode: 0o700 });
  const env = { SYMPOSION_CLAUDE_BIN: stub, SYMPOSION_CODEX_BIN: stub, SYMPOSION_AGY_BIN: stub,
    ANTHROPIC_API_KEY: "fake", OPENAI_API_KEY: "fake", GEMINI_API_KEY: "fake" };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  return { call: props => executeBrief(dir, { ...job, ...props }),
    log: () => fs.readFileSync(path.join(dir, "log"), "utf8").trim().split("\n").map(JSON.parse) };
}

test("the receipt is only present on a snapshot, and deadlines depend on the runtime", () => {
  assert.ok(briefPrompt(job).includes(stamp));
  assert.ok(!briefPrompt({ ...job, session: "existing" }).includes(stamp));
  assert.ok(briefDeadline(null, ".", "antigravity", packet).ms > briefDeadline(null, ".", "claude", packet).ms);
});

test("only a persistent Claude brief can resume, with safe-mode and no tools", { skip }, async t => {
  const { call, log } = setup(t);
  const first = await call();
  assert.equal(first.session, "private-1");
  const second = await call({ packet: { ...packet, ask: "compact", put: [], base: "abc" }, session: first.session });
  assert.equal(second.status, "complete");
  assert.equal(second.answer, '{"total":21}');
  assert.equal(second.usage.inputTokens, 8);
  assert.ok(second.compacted);
  const rows = log();
  assert.equal(rows.length, 2);
  for (const [i, { args, prompt, leaks }] of rows.entries()) {
    assert.deepEqual(leaks, []);
    for (const flag of ["--strict-mcp-config", "--safe-mode", "--disable-slash-commands"]) assert.ok(args.includes(flag));
    assert.ok(!args.includes("--no-session-persistence"));
    assert.equal(args[args.indexOf("--tools")+1], "");
    assert.equal(args[args.indexOf("--permission-mode")+1], "dontAsk");
    assert.equal(args.includes("--resume"), i === 1);
    assert.equal(prompt.includes(stamp), i === 0);
    assert.equal(prompt.includes("21"), i === 0);
    assert.ok(!args.join(" ").includes(stamp));
  }
  await assert.rejects(runClaudeTurn({ persistentBrief: true, access: "edit" }), /text-only/);
});

test("bad receipt, changed or missing session, extra fields and quota fail once without leaking stderr", { skip }, async t => {
  const { call, log } = setup(t);
  const { session } = await call();
  for (const ask of ["lost", "missing", "changed", "swapped", "extra", "quota", "echo"]) {
    const failure = await call({ packet: { ...packet, ask }, session: ask === "echo" ? null : session });
    assert.equal(failure.status, "failed");
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE|private-1/);
    if (ask !== "quota") assert.equal(failure.usage.outputTokens, 3);
    else assert.match(failure.error, /quota/);
  }
  for (const props of [{ guest: "codex", session }, { guest: "agy", session }, { session: "--help" },
    { guest: "a:claude:--help" }, { guest: "claude:agy" }, { session, packet: { ...packet, ask: stamp } }])
    assert.equal((await call(props)).status, "failed");
  assert.equal(log().length, 8);
});

test("fresh Codex and Gemini launches use guarded team profiles and no reusable session", { skip }, async t => {
  const { call, log } = setup(t);
  for (const guest of ["codex", "gemini:antigravity:gemini-4-carbon-medium"]) {
    const r = await call({ guest });
    assert.equal(r.status, "complete");
    assert.equal(r.session, null);
  }
  const [{ args: codex }, { args: agy }] = log();
  for (const line of log()) assert.deepEqual(line.leaks, []);
  for (const arg of ["--ephemeral", "shell_tool", "--no-subagents", "read-only"]) assert.ok(codex.includes(arg));
  assert.equal(agy[agy.indexOf("--settings")+1], '{"useG1Credits":false}');
  assert.ok(agy.includes("--sandbox") && !agy.includes("--conversation"));
});
