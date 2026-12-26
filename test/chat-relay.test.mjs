import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

test("CLI and compact chat share named relay previews, independent approval and disconnected receipts",
  { skip: process.platform === "win32" }, async t => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "symposion-chat-relay-")));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3 }));
  const stub = path.join(workspace, "client.cjs");
  const env = { HOME: workspace, PATH: workspace, SYMPOSION_HOME: path.join(workspace, "store"),
    SYMPOSION_CLAUDE_BIN: stub, SYMPOSION_CODEX_BIN: stub, SYMPOSION_AGY_BIN: stub };
  fs.writeFileSync(stub, `#!${process.execPath}
    const fs = require("node:fs");
    const text = fs.readFileSync(0, "utf8");
    fs.appendFileSync("calls", JSON.stringify(text)+"\\n");
    const stamp = text.match(/receipt for this and later turns: ([0-9a-f]+)/)?.[1];
    if (stamp) fs.writeFileSync("stamp", stamp);
    const structured_output = { ack: fs.readFileSync("stamp","utf8"), answer: "green" };
    setTimeout(() => console.log(JSON.stringify({type:"result",session_id:"private123",structured_output,
      usage:{input_tokens:11,output_tokens:3}})), 200);
  `, { mode: 0o700 });
  function run(args, input) {
    const p = spawnSync(process.execPath, ["bin/symposion.mjs", ...args],
      { env, input, encoding: "utf8", timeout: 10000 });
    if (p.status !== 0) throw Error(p.stderr || p.stdout);
    return JSON.parse(p.stdout);
  }
  const cli = text => run(["chat", text, "--workspace", workspace, "--json"]);
  function mcp(text, extra = {}) {
    const args = { workspace, goal: "resume", chat: { text, ...extra } };
    const params = {name:"symposion_work", arguments:{op:"auto", args}};
    const { result } = run(["mcp", "--compact"],
      JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params})+"\n");
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  async function wait() {
    for (let i = 0; i < 30; i++) {
      const x = cli("/交接 color");
      if (x.status !== "running") return x;
      await sleep(100);
    }
    assert.fail("No relay receipt");
  }
  cli("/模型 claude");
  const chat = cli("An unrelated question.");
  const p = mcp("/接班 color Which color? " + "Sample: green. ".repeat(10));
  assert.equal(p.guest, "claude");
  assert.equal(p.calls, 0);
  assert.equal(p.status, "preview");
  assert.match(p.message, /尚未发送/);
  assert.equal(cli("/交接 color").rev, p.rev);
  assert.throws(() => cli("/确认 " + p.rev));
  assert.throws(() => cli("/派发 color " + chat.rev));
  assert.throws(() => mcp("/派发 color " + p.rev, {guest:"codex"}));
  assert.throws(() => mcp("/派发 color " + p.rev, {dictated:true}));
  assert.equal(fs.existsSync(path.join(workspace, "calls")), false);
  assert.equal(mcp("/派发 color " + p.rev).calls, 1);
  const result = await wait();
  assert.equal(result.answer, "green");
  assert.doesNotMatch(JSON.stringify(result), /private123|stamp/);
  assert.equal(cli("/派发 color " + p.rev).calls, 0);
  const next = cli("/接班 color Verify your answer");
  assert.equal(next.delivery, "delta");
  assert.equal(next.packet.put.find(b => b.id === "previous").value, "green");
  assert.throws(() => mcp("/派发 color " + p.rev));
  assert.equal(cli("/派发 color " + next.rev).status, "running");
  assert.equal((await wait()).history.length, 2);
  assert.equal(mcp("/继续").rev, chat.rev);
  const calls = fs.readFileSync(path.join(workspace, "calls"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /Sample: green|unrelated/);
});
