import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-ask-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  // Only the offline echo fixture needs an executable, and it uses process.execPath.
  const env = { HOME: cwd, USERPROFILE: cwd, PATH: cwd, SYMPOSION_ADAPTERS: "echo",
    SYMPOSION_HOME: path.join(cwd, "store") };
  function cli(args, { input = "", fail = false } = {}) {
    const result = spawnSync(process.execPath, [bin, ...args, "--json"], {
      cwd, env, input, encoding: "utf8", timeout: 10000,
    });
    assert.ifError(result.error);
    const context = args.join(" ") + "\n" + result.stderr + result.stdout;
    assert.equal(result.signal, null, context);
    assert.equal(result.status === 0, !fail, context);
    const json = JSON.parse(result.stdout);
    if (fail) {
      assert.equal(json.ok, false, context);
      assert.match(json.error.message, /\S/, context);
    }
    return json;
  }
  return { cli, cwd };
}

test("describe and --version report the installed package without creating state", t => {
  const { cli, cwd } = setup(t);
  const description = cli(["describe"]);
  for (const result of [description, cli(["--version"])]) {
    assert.equal(result.name, "symposion");
    assert.equal(result.version, pkg.version);
  }
  assert.ok(description.commands.ask && typeof description.commands.ask === "object");
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("ask previews blind plans without installed clients or local state, including stdin", t => {
  const { cli, cwd } = setup(t);
  const args = ["ask", "--guests", "codex,claude", "--goal"];
  const goal = "Review this change.\n请独立作答。";
  const preview = cli([...args, goal]);
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, "preview");
  assert.equal(preview.roomId, null);
  assert.deepEqual(preview.plans.map(p => p.handle), ["codex", "claude"]);
  for (const plan of preview.plans) {
    assert.equal(plan.blindRound, true);
    assert.equal(plan.deltaCount, 0);
    assert.ok(Number.isSafeInteger(plan.promptBytes) && plan.promptBytes > 0);
  }
  const stdin = cli([...args, "-", "--dry-run"], { input: goal + "\n" });
  assert.equal(stdin.mode, "preview");
  assert.deepEqual(stdin.plans.map(p => p.promptBytes), preview.plans.map(p => p.promptBytes));
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("ask --run checks the entire roster before creating a room, then accepts the ID only once", t => {
  const { cli, cwd } = setup(t);
  const request = ["ask", "--id", "demo", "--goal", "Try", "--guests", "echo,second:echo"];
  const [first, second] = cli(request).plans;
  assert.ok(first.promptBytes < second.promptBytes);
  const args = [...request, "--run"];
  cli([...args, "--max-prompt-bytes", String(first.promptBytes)], { fail: true });
  assert.deepEqual(fs.readdirSync(cwd), []);
  const run = cli(args);
  assert.equal(run.ok, true);
  assert.equal(run.mode, "run");
  assert.equal(run.roomId, "demo");
  assert.deepEqual(run.answers.map(a => a.handle).sort(), ["echo", "second"]);
  const markdown = fs.readFileSync(run.markdownPath, "utf8");
  assert.match(markdown, /Try/);
  for (const answer of run.answers) {
    assert.match(answer.body, /simulated session/);
    assert.ok(markdown.includes(answer.body));
  }
  const usage = cli(["usage", "demo"]);
  assert.deepEqual(usage.receipts.map(r => r.handle).sort(), ["echo", "second"]);
  assert.deepEqual(usage.unpublished, []);
  cli(args, { fail: true });
  assert.deepEqual(cli(["usage", "demo"]), usage);
});

test("ask rejects invalid input and ambiguous execution flags with JSON errors", t => {
  const { cli } = setup(t);
  const valid = ["--goal", "Try", "--guests", "echo,second:echo"];
  for (const args of [
    ["--guests", "echo,second:echo"],
    ["--goal", "Try", "--guests", ""],
    ["--goal", "Try", "--guests", "echo,unknown"],
    ["--goal", "Try", "--guests", "echo,echo"],
    [...valid, "--run=false"],
    [...valid, "--run", "--dry-run"],
    [...valid, "--run", "--access", "edit"],
    [...valid, "--unknown"],
    [...valid, "unexpected"],
  ]) cli(["ask", ...args], { fail: true });
});

test("leading JSON, scrubbed room names and oversized Antigravity plans", t => {
  const { cli, cwd } = setup(t);
  const leading = spawnSync(process.execPath, [bin, "--json", "ask", "--goal", "Check", "--guests", "codex"],
    { cwd, encoding: "utf8", timeout: 2500, env: { HOME: cwd, PATH: cwd } });
  assert.equal(leading.status, 0);
  assert.equal(JSON.parse(leading.stdout).mode, "preview");
  const large = cli(["ask","--guests","codex,antigravity","--goal","-"], { input: "a".repeat(103000), fail: true });
  assert.match(large.error.message, /100 KiB/);
  assert.deepEqual(fs.readdirSync(cwd), []);
  const fake = "sk-test-" + "z".repeat(30);
  const r = cli(["ask", "--goal", fake, "--guests", "echo", "--run"]);
  assert.doesNotMatch(r.roomId, /zzzz/);
  assert.doesNotMatch(fs.readFileSync(r.markdownPath,"utf8"), /zzzz/);
});
