import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SymposionStore } from "../src/store.mjs";

// Each client uses its model argument as a fixture ID. File barriers prove
// overlap and ordering without measuring wall time or relying on startup speed.
const client = `
  const fs = require("node:fs");
  const { model: id, prompt } = JSON.parse(fs.readFileSync(0, "utf8"));
  const first = !fs.existsSync(id + ".started");
  fs.appendFileSync("calls", id + "\\n");
  fs.writeFileSync(id + ".started", "");
  const signal = new Int32Array(new SharedArrayBuffer(4));
  function wait(file) {
    while (!fs.existsSync(file)) Atomics.wait(signal, 0, 0, 10);
  }
  if (id === "alpha") { wait("beta.started"); wait("gamma.started"); }
  if (id === "beta" || id === "gamma") wait("review.started");
  if (id === "again" && !fs.existsSync("alpha.done")) process.exit(2);
  if (id === "review" && !prompt.includes("result-alpha")) process.exit(3);
  if (id === "broken" && first) process.exit(4);
  if (id === "limited" && first) {
    console.log(JSON.stringify({ status: "quota" }));
  } else {
    fs.writeFileSync(id + ".done", "");
    const text = JSON.stringify({ summary: id, body: "result-" + id });
    console.log(JSON.stringify({ status: "complete", text }));
  }`;
const config = JSON.stringify({ fixture: [process.execPath, "-e", client] });
const prior = process.env.SYMPOSION_AGENTS;
process.env.SYMPOSION_AGENTS = config;
const { runTeam } = await import("../src/team.mjs");
if (prior === undefined) delete process.env.SYMPOSION_AGENTS;
else process.env.SYMPOSION_AGENTS = prior;

const task = (id, handle = id, needs = []) => ({ id, guest: handle + ":fixture:" + id, task: id, needs });
const statuses = report => Object.fromEntries(report.tasks.map(t => [t.id, t.status]));

function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-scheduler-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const store = new SymposionStore(path.join(workspace, "store"));
  const id = "schedule";
  const start = tasks => runTeam(store, { id, workspace, goal: "Check scheduling", tasks,
    run: true, concurrency: 3, timeoutMs: 15000 });
  const resume = () => runTeam(store, { id, resume: true, run: true });
  const calls = () => fs.readFileSync(path.join(workspace, "calls"), "utf8").trim().split("\n");
  return { store, id, workspace, start, resume, calls };
}

test("three handles overlap, one handle serializes, and ready work advances past slow siblings", async t => {
  const { start, calls } = fixture(t);
  const report = await start([
    task("alpha"), task("review", "reviewer", ["alpha"]), task("again", "alpha"),
    task("beta"), task("gamma"),
  ]);
  assert.equal(report.status, "complete", JSON.stringify(report.tasks));
  const events = calls();
  assert.deepEqual(events.slice(0, 3).sort(), ["alpha", "beta", "gamma"]);
  assert.equal(events.length, 5);
  const seq = Object.fromEntries(report.tasks.map(t => [t.id, t.seq]));
  assert.ok(seq.alpha < seq.again && seq.alpha < seq.review);
});

test("failed and quota-limited branches stay isolated while resume reuses successful receipts", async t => {
  const { store, id, start, resume, calls } = fixture(t);
  const initial = await start([
    task("broken"), task("limited"), task("other", "limited"), task("healthy"),
    task("repair", "reviewer", ["broken"]), task("verify", "reviewer", ["limited"]),
  ]);
  assert.deepEqual(statuses(initial), {
    broken: "failed", limited: "paused_quota", other: "paused_quota",
    healthy: "done", repair: "blocked", verify: "blocked",
  });
  assert.deepEqual(calls().sort(), ["broken", "healthy", "limited"]);
  assert.deepEqual(initial.tasks.find(row => row.id === "verify").waitingFor, ["limited"]);
  const retry = await resume();
  assert.deepEqual(statuses(retry), {
    broken: "done", limited: "paused_quota", other: "paused_quota",
    healthy: "done", repair: "done", verify: "blocked",
  });
  assert.equal(retry.stats.reused, 1);
  assert.deepEqual(calls().slice(3), ["broken", "repair"]);
  store.resumeParticipantQuota(id, "limited");
  const final = await resume();
  assert.equal(final.status, "complete");
  assert.equal(final.stats.totalCalls, 8);
  assert.deepEqual(calls().slice(5).sort(), ["limited", "other", "verify"]);
  assert.equal((await resume()).stats.calls, 0);
  assert.equal(calls().length, 8);
  assert.equal(store.readMessages(id).length, 6);
});

test("a competing CLI process cannot redispatch an active team", async t => {
  const { id, workspace, start, calls } = fixture(t);
  const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
  const running = start([task("single")]);
  // The first scheduler holds the lease until publication. Synchronous spawn
  // keeps its completion callback queued until the competing process exits.
  const rival = spawnSync(process.execPath, [bin, "team", "--resume", "--id", id, "--run", "--json"], {
    cwd: workspace, encoding: "utf8", timeout: 10000,
    env: { HOME: workspace, USERPROFILE: workspace, PATH: workspace,
      SYMPOSION_HOME: path.join(workspace, "store"), SYMPOSION_AGENTS: config },
  });
  assert.equal((await running).status, "complete");
  assert.ifError(rival.error);
  assert.equal(rival.status, 2);
  assert.match(JSON.parse(rival.stdout).error.message, /turn is in progress/);
  assert.deepEqual(calls(), ["single"]);
});
