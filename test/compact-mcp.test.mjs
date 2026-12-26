import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { CODEX_AUTO_APPROVE_TOOLS } from "../src/setup.mjs";

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
const guest = `
  const fs = require("node:fs");
  const frame = JSON.parse(fs.readFileSync(0, "utf8"));
  fs.appendFileSync("launches", (frame.id || "legacy") + "\\n");
  if (frame.v !== 1 || frame.id !== "tally") process.exit(1);
  console.log(JSON.stringify({s:"Counted rows", b:JSON.stringify({rows:2}), g:""}));`;

// Keep one stdio session for the entire preview / approval exchange. Even a
// regression that launches an invitation can only select our offline fixture.
function connect(t, compact = true) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-compact-"));
  const launches = path.join(workspace, "launches");
  const command = [process.execPath, "-e", guest];
  const env = {
    HOME: workspace, USERPROFILE: workspace, TMPDIR: workspace, PATH: workspace,
    SYMPOSION_HOME: path.join(workspace, "store"), SYMPOSION_MCP_PREVIEW: "0",
    SYMPOSION_AGENTS: JSON.stringify({ offline: command, wire: { v: 1, command } }),
  };
  const child = spawn(process.execPath, [bin, "mcp", ...(compact ? ["--compact"] : [])],
    { cwd: workspace, env, timeout: 30000 });
  const exited = once(child, "exit");
  t.after(async () => {
    child.stdin.end();
    await exited;
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let errors = "", id = 0;
  child.stderr.setEncoding("utf8").on("data", s => { errors += s; });
  async function rpc(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const line = await lines.next();
    assert.equal(line.done, false, errors);
    const reply = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert.ifError(reply.error);
    return reply.result;
  }
  async function call(name, args) {
    const result = await rpc("tools/call", { name: "symposion_" + name, arguments: args });
    const text = result.content[0].text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  }
  return { workspace, launches, rpc, call };
}

const groups = {
  work: ["auto", "team", "continue"],
  room: ["doctor", "list_rooms", "create_room", "join", "read", "post", "pin", "read_pin",
    "claim", "status", "conclude", "resume"],
  invite: ["summon", "blind_round"],
};

test("compact discovery partitions all 17 operations and discloses their fields on demand", async t => {
  const { rpc, call, workspace } = connect(t);
  const legacy = connect(t, false);
  assert.ok((await rpc("initialize")).instructions.length < (await legacy.rpc("initialize")).instructions.length);
  for (const name of ["symposion_banquet","symposion_work"]) {
    const result=await rpc("prompts/get",{name,arguments:{goal:"Literal symposion_auto!"}});
    const text=result.messages[0].content.text;
    assert.match(text,/Literal symposion_auto!/);
    assert.doesNotMatch(text.replace("Literal symposion_auto!",""),/symposion_(auto|continue|team|create_room|blind_round)\b/);
    assert.match(text,/\{op,args\}/);
  }
  const full = (await legacy.rpc("tools/list")).tools;
  const compact = (await rpc("tools/list")).tools;
  assert.equal(full.length, 17);
  assert.deepEqual(compact.map(x => x.name).sort(), Object.keys(groups).map(g => "symposion_" + g).sort());
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(full)) / 4);
  assert.deepEqual([...CODEX_AUTO_APPROVE_TOOLS].sort(), groups.room.map(op => "symposion_" + op).sort());
  for (const { name, annotations, inputSchema } of compact) {
    const group = name.slice("symposion_".length);
    assert.equal(CODEX_AUTO_APPROVE_TOOLS.includes(name), false);
    assert.equal(annotations.readOnlyHint, false);
    if (group !== "room") assert.equal(annotations.openWorldHint, true);
    if (group === "invite") assert.equal(annotations.destructiveHint, true);
    assert.deepEqual(inputSchema.required, ["op"]);
    assert.deepEqual([...inputSchema.properties.op.enum].sort(), [...groups[group]].sort());
    for (const op of groups[group]) {
      const schema = full.find(x => x.name === "symposion_" + op).inputSchema;
      const help = await call(group, { op });
      assert.ok(help.usage);
      assert.doesNotMatch(help.usage,/symposion_(auto|continue|team|create_room|blind_round)\b/);
      assert.deepEqual(help.required, schema.required ?? []);
      assert.deepEqual(Object.keys(help.fields).sort(), Object.keys(schema.properties).sort());
      if (group === "work") {
        for (const [field, detail] of Object.entries(schema.properties))
          assert.deepEqual(await call(group, { op, field }), detail);
      }
      for (const other of Object.keys(groups).filter(g => g !== group))
        await assert.rejects(call(other, { op }), /Invalid op/);
      await assert.rejects(call(op, op === "doctor" ? { check_auth: false } : {}), /symposion_work/);
    }
  }
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test("compact dispatch rejects mixed help, unknown arguments and cross-group launches", async t => {
  const { workspace, launches, call } = connect(t);
  const room_id = "sample";
  const room = { workspace, room_id, goal: "Check the rows" };
  const invite = { room_id, runtime: "offline" };
  for (const [group, args] of [
    ["room", { op: "create_room", args: { ...room, run: true } }],
    ["room", { op: "list_rooms", args: { unexpected: true } }],
    ["room", { op: "summon", args: { ...invite, dry_run: false } }],
    ["invite", { op: "summon", args: { ...invite, dry_run: "false" } }],
    ["invite", { op: "summon", args: { ...invite, allow_g1_credits: true } }],
    ["work", { op: "team", field: "constructor" }],
    ["work", { op: "auto", field: "goal", args: { workspace, goal: room.goal } }],
    ["work", { op: "auto", args: { workspace, goal: room.goal, run: true } }],
    ["work", { op: "team", args: { workspace, goal: room.goal, tasks: [
      { id: "tally", guest: "offline", task: room.goal, run: true },
    ] } }],
    ["work", { op: "continue", run: true, args: { room_id } }],
    ["work", { op: "continue", args: { room_id, run: "true" } }],
    ["work", { op: "continue", args: null }],
  ]) await assert.rejects(call(group, args), /Unknown|Invalid|Expected|separately/);
  assert.deepEqual(fs.readdirSync(workspace), []);
  await call("room", { op: "create_room", args: room });
  const preview = await call("invite", { op: "summon", args: invite });
  assert.equal(preview.mode, "preview");
  const blind = await call("invite", { op: "blind_round", args: { room_id, guests: ["offline"] } });
  assert.deepEqual(blind.results.map(x => x.mode), ["preview"]);
  assert.equal(fs.existsSync(launches), false);
});

test("mcp --compact previews, starts v1 once, reads the delivery and confirms the check", async t => {
  const { workspace, launches, call } = connect(t);
  const work = (op, args) => call("work", { op, args });
  const goal = "Count the rows";
  const check = "Two rows were counted";
  const items = ["There are two rows", "There is a header", "There are two rows"];
  const auto = await work("auto", { workspace, goal, check, items, pool: ["wire"] });
  assert.equal(auto.status, "preview");
  assert.equal(auto.items.total, 3);
  assert.deepEqual(auto.items.sent, [1, 2]);
  const draft = await work("team", {
    workspace, goal, tasks: [{ id: "tally", guest: "wire", task: goal }],
    spec: [{ check, expect: { id: "tally", pointer: "/rows", equals: 2 } }],
  });
  assert.equal(draft.v, 1);
  assert.equal(draft.status, "preview");
  assert.ok(draft.roomId && draft.rev);
  const next = args => work("continue", { room_id: draft.roomId, ...args });
  await assert.rejects(next({ run: true }), /rev/);
  await assert.rejects(next({ run: true, rev: "wrong" }), /rev/);
  assert.equal(fs.existsSync(launches), false);
  const result = await next({ run: true, rev: draft.rev, wait_ms: 15000 });
  assert.equal(result.status, "needs_review", JSON.stringify(result));
  assert.notEqual(result.rev, draft.rev);
  assert.equal(result.stats.totalCalls, 1);
  assert.deepEqual(result.observations, [{ n: 1, matched: true }]);
  assert.equal("body" in result.tasks[0], false);
  await assert.rejects(next({ read_task: "tally", run: true }), /cannot/);
  const delivery = await next({ read_task: "tally" });
  assert.equal(delivery.seq, result.tasks[0].seq);
  assert.deepEqual(JSON.parse(delivery.body), { rows: 2 });
  const done = await next({ run: true, rev: result.rev, confirm_matches: true });
  assert.equal(done.status, "complete");
  assert.equal(done.stats.calls, 0);
  assert.equal(fs.readFileSync(launches, "utf8"), "tally\n");
});
