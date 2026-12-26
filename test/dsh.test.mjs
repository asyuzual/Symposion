import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
const posix = { skip: process.platform === "win32" };
const summon = ["summon", "review", "--runtime", "dsh"];
const session = "87415321-9e6e-466f-836e-5b0884b9f77c";

test("the npm package ships the DSH bundle with invitation previews enabled", () => {
  const root = new URL("../", import.meta.url);
  const pkg = JSON.parse(fs.readFileSync(new URL("package.json", root), "utf8"));
  const patch = pkg.dsh.bundle.patch;
  assert.ok(pkg.files.includes(patch.replace(/^\.\//, "")));
  const config = fs.readFileSync(new URL(patch, root), "utf8");
  assert.ok(config.includes(pkg.name + "/" + pkg.bin.symposion.slice(2)));
  assert.match(config, /SYMPOSION_MCP_PREVIEW: ["']1["']/);
});

function fixture(t, name = "@deepseek-ai/dsh") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "symposion-dsh-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  const bin = path.join(root, "bin");
  const pkg = path.join(root, "lib/node_modules", name);
  const entry = path.join(pkg, "lib/bin.js");
  const log = path.join(root, "calls");
  for (const dir of [cwd, bin, path.dirname(entry)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({
    name, version: "0.3.0-rc.4", type: "module", bin: { dsh: "lib/bin.js" }
  }));
  fs.writeFileSync(entry, `#!${process.execPath}
    import fs from "node:fs";
    const prompt = process.argv.at(-1) === "-" ? fs.readFileSync(0, "utf8") : "";
    const leaked = ["DEEPSEEK_API_KEY", "OPENAI_API_KEY"].filter(k => k in process.env);
    const call = {prompt, leaked, argv:process.argv.slice(2), cwd:process.cwd()};
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(call) + "\\n");
    const sessionId = "${session}";
    console.log(JSON.stringify({type:"session", sessionId}));
    const kind = prompt.includes("fixture:failed") ? "failed" : "completed";
    const text = prompt.includes("fixture:malformed") ? 42 : "DSH answer";
    if (prompt.includes("fixture:partial")) console.log('{"type":"final","text":"cut off');
    else if (prompt.includes("fixture:missing")) console.log(JSON.stringify({type:"delta", text}));
    else console.log(JSON.stringify({type:"final", reason:{kind}, text,
      sessionId: prompt.includes("fixture:mismatch") ? "wrong-session" : sessionId}));
    if (prompt.includes("fixture:nonzero")) process.exitCode = 1;
  `, { mode: 0o755 });
  fs.symlinkSync(entry, path.join(bin, "dsh"));
  const env = { HOME: root, PATH: bin, TMPDIR: root, SYMPOSION_HOME: path.join(root, "store"),
    DEEPSEEK_API_KEY: "sentinel", OPENAI_API_KEY: "sentinel" };
  function run(args, { fail = false, input = "" } = {}) {
    const r = spawnSync(process.execPath, [cli, ...args, "--json"],
      { cwd, env, input, encoding: "utf8", timeout: 10000 });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    assert.equal(r.status === 0, !fail, args.join(" ") + "\n" + r.stderr + r.stdout);
    if (!fail) return JSON.parse(r.stdout);
  }
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  return { run, calls, cwd };
}

test("DSH is discoverable without execution, then reads stdin and resumes read-only", posix, t => {
  const { run, calls, cwd } = fixture(t);
  for (const adapters of [run(["adapters"]), run(["describe"]).adapters]) {
    const dsh = adapters.find(a => a.id === "dsh");
    assert.ok(dsh?.enabled && dsh.resume && !dsh.edit);
    assert.equal(dsh.auth, "unchecked");
  }
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n";
  const tool = run(["mcp"], { input }).result.tools.find(t => t.name === "symposion_summon");
  assert.ok(tool.inputSchema.properties.runtime.enum.includes("dsh"));
  assert.equal(run(["ask", "--guests", "dsh", "--goal", "Preview"]).mode, "preview");
  const goal = "独立回答。\nKeep $HOME and --flags literal.";
  run(["host", "review", "--goal", goal, "--workspace", cwd]);
  run([...summon, "--dry-run"]);
  run([...summon, "--access", "edit"], { fail: true });
  run([...summon, "--model", "unsupported"], { fail: true });
  assert.deepEqual(calls(), []);

  const first = run(summon);
  assert.equal(first.sessionId, session);
  assert.equal(first.message.body, "DSH answer");
  const next = run([...summon, "--instruction", "Check the price"]);
  assert.equal(next.mode, "delta_resumed");
  assert.equal(next.sessionId, session);
  const launched = calls();
  assert.equal(launched.length, 2);
  const [opening, follow] = launched;
  assert.ok(opening.prompt.includes(goal));
  assert.match(follow.prompt, /Check the price/);
  const flags = ["--profile", "headless", "--permission-mode", "read-only", "--approval-policy", "never", "--json", "-"];
  assert.deepEqual(opening.argv, flags);
  const index = follow.argv.indexOf("--session-id");
  assert.ok(index >= 0);
  assert.deepEqual(follow.argv.splice(index, 2), ["--session-id", session]);
  assert.deepEqual(follow.argv, flags);
  for (const call of [opening, follow]) {
    assert.equal(call.cwd, cwd);
    assert.deepEqual(call.leaked, []);
  }
});

test("an unrelated dsh on PATH stays disabled and is never probed", posix, t => {
  const { run, calls } = fixture(t, "unrelated-dsh");
  assert.ok(!run(["adapters"]).some(a => a.id === "dsh" && a.enabled));
  run(["ask", "--guests", "dsh", "--goal", "Review", "--run"], { fail: true });
  assert.deepEqual(calls(), []);
});

test("DSH incomplete or failed turns never publish a reply", posix, t => {
  const { run, calls } = fixture(t);
  run(["host", "review", "--goal", "Check failures"]);
  const failures = ["partial", "missing", "malformed", "mismatch", "failed", "nonzero"];
  for (const name of failures) {
    run([...summon, "--instruction", "fixture:" + name], { fail: true });
  }
  assert.equal(calls().length, failures.length);
  assert.deepEqual(run(["read", "review"]).messages, []);
  const usage = run(["usage", "review"]);
  assert.deepEqual(usage.receipts, []);
  assert.deepEqual(usage.unpublished.map(a => a.state), failures.map(() => "failed"));
});
