import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-interface-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  // Setup's version probes use Node itself. All turn requests use the offline echo adapter.
  const env = {
    HOME: cwd, USERPROFILE: cwd, PATH: cwd, TMPDIR: cwd, SYMPOSION_ADAPTERS: "echo",
    SYMPOSION_HOME: path.join(cwd, "store"), SYMPOSION_CODEX_BIN: process.execPath,
    SYMPOSION_CLAUDE_BIN: process.execPath, SYMPOSION_AGY_BIN: process.execPath,
  };
  function cli(args, { status = 0, input = "", from = root } = {}) {
    const result = spawnSync(process.execPath, [path.join(from, "bin/symposion.mjs"), ...args], {
      cwd, env, encoding: "utf8", input, timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, args.join(" ") + "\n" + result.stderr + result.stdout);
    return status === 0 ? result.stdout : result.stderr;
  }
  return { cwd, cli, env };
}

test("no command prints help and --json describes the CLI without creating state", t => {
  const { cli, cwd } = fixture(t);
  const help = cli([]);
  assert.match(help, /Usage: symposion/);
  assert.match(help, /^\s*mcp\b/m);
  assert.doesNotMatch(help, /^\s*(?:open|ui)\b|--(?:hybrid|port|web-origin)\b/m);
  assert.equal(help, cli(["--help"]));
  const description = JSON.parse(cli(["--json"]));
  assert.deepEqual(description, JSON.parse(cli(["describe", "--json"])));
  assert.equal(description.commands.mcp.transport, "stdio");
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("retired browser commands and options are rejected", t => {
  const { cli, cwd } = fixture(t);
  for (const name of ["open", "ui"])
    assert.match(cli([name], { status: 1 }), /Unknown command/);
  for (const args of [["--hybrid"], ["--port", "4321"], ["--web-origin", "https://example.org"]])
    assert.match(cli(args, { status: 2 }), /Unknown option/);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("invalid launch options fail before any CLI attempt", t => {
  const { cli } = fixture(t);
  cli(["host", "test", "--goal", "Check flags"]);
  for (const args of [
    ["summon", "test", "--runtime", "echo"],
    ["blind", "test", "--guests", "echo"],
    ["relay", "test", "--between", "echo", "--turns", "1"],
  ]) {
    for (const bad of [["--dry_run"], ["--dry-run=false"], ["--allow-api-fallback", "false"]])
      cli([...args, ...bad], { status: 2 });
    assert.match(cli(["--json", ...args, "--dry-run"]), /"mode": "preview"/);
  }
  for (const bad of [["--runtime", "echo"], ["--timeout", "2x"], ["--instruction"], ["--apply"], ["--allow-g1-credits=true"]])
    cli(["summon", "test", "--runtime=echo", ...bad], { status: 2 });
  const usage = JSON.parse(cli(["usage", "test", "--json"]));
  assert.deepEqual(usage.receipts, []);
  assert.deepEqual(usage.unpublished, []);
});

test("setup and uninstall require a bare --apply", t => {
  const { cwd, cli } = fixture(t);
  const file = path.join(cwd, ".mcp.json");
  const original = JSON.stringify({ mcpServers: { symposion: { command: "sentinel" } } });
  fs.writeFileSync(file, original);
  for (const command of ["setup", "uninstall"]) {
    const args = [command, "--client", "claude-code", "--workspace", cwd, "--json"];
    if (command === "setup") args.push("--no-auth");
    assert.equal(JSON.parse(cli(args)).apply, false);
    for (const bad of [["--apply=false"], ["--apply", "false"], ["--apply", "--dry-run"]])
      cli([...args, ...bad], { status: 2 });
    assert.equal(fs.readFileSync(file, "utf8"), original);
  }
});

test("MCP enforces the advertised launch arguments even without host validation", t => {
  const { cli } = fixture(t);
  cli(["host", "test", "--goal", "Check arguments"]);
  const calls = [{ method: "tools/list" }];
  for (const [name, fields] of [
    ["symposion_summon", { runtime: "echo" }],
    ["symposion_blind_round", { guests: ["echo"] }],
  ]) {
    for (const options of [{ dryRun: true }, { dry_run: "true" }, { dry_run: 1 }, { max_prompt_bytes: "2000" },
      { allow_g1_credits: true }, { allow_claude_web: true }, { dry_run: true }])
      calls.push({ method: "tools/call", params: { name, arguments: { room_id: "test", ...fields, ...options } } });
  }
  const input = calls.map((call, id) => JSON.stringify({ jsonrpc: "2.0", id, ...call }) + "\n").join("");
  const replies = cli(["mcp"], { input }).trim().split("\n").map(JSON.parse);
  assert.equal(replies.length, calls.length);
  const tools = replies.find(r => r.id === 0).result.tools;
  for (const { id, result } of replies) {
    if (!id) continue;
    const { name, arguments: args } = calls[id].params;
    assert.equal(tools.find(t => t.name === name).inputSchema.additionalProperties, false);
    assert.equal(result.isError, args.dry_run !== true, JSON.stringify(args));
  }
  const usage = JSON.parse(cli(["usage", "test", "--json"]));
  assert.deepEqual(usage.receipts, []);
  assert.deepEqual(usage.unpublished, []);
});

test("CLI previews work without loading the MCP server", t => {
  const { cwd, cli } = fixture(t);
  for (const name of ["package.json", "bin", "src", "examples"])
    fs.cpSync(path.join(root, name), path.join(cwd, name), {
      recursive: true, filter: file => path.basename(file) !== "mcp-server.mjs",
    });
  assert.ok(JSON.parse(cli(["--version", "--json"], { from: cwd })).version);
  assert.equal(JSON.parse(cli(["ask", "--goal", "Test", "--guests", "echo", "--json"], { from: cwd })).mode, "preview");
  fs.copyFileSync(path.join(root, "src/mcp-server.mjs"), path.join(cwd, "src/mcp-server.mjs"));
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n";
  assert.deepEqual(JSON.parse(cli(["mcp"], { input, from: cwd })).result, {});
});

test("SYMPOSION_MCP_PREVIEW defaults both invitation tools to preview unless explicitly overridden", t => {
  const { cli, env } = fixture(t);
  cli(["host", "preview", "--goal", "Check the preview default"]);
  const mcp = (method, params = {}) => {
    const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n";
    return JSON.parse(cli(["mcp"], { input })).result;
  };
  const calls = [["symposion_summon", { runtime:"echo" }], ["symposion_blind_round", { guests:["echo"] }]];
  const defaults = () => {
    const { tools } = mcp("tools/list");
    return calls.map(([name]) => tools.find(t => t.name === name).inputSchema.properties.dry_run.default);
  };
  assert.deepEqual(defaults(), [false, false]);
  env.SYMPOSION_MCP_PREVIEW = "1";
  assert.deepEqual(defaults(), [true, true]);
  const invite = ([name, fields], options = {}) => mcp("tools/call", {
    name, arguments: { room_id:"preview", ...fields, ...options }
  });
  const usage = () => JSON.parse(cli(["usage", "preview", "--json"])).receipts;
  for (const spec of calls) {
    assert.match(invite(spec).content[0].text, /"mode": "preview"/);
    assert.equal(invite(spec, {dry_run: "false"}).isError, true);
  }
  assert.equal(usage().length, 0);
  for (const spec of calls) assert.equal(invite(spec, {dry_run:false}).isError, false);
  assert.equal(usage().length, 2);
  delete env.SYMPOSION_MCP_PREVIEW;
  assert.deepEqual(defaults(), [false, false]);
});

test("compact setup and manual snippets agree without modifying clients by default", t=>{
  const {cwd,cli}=fixture(t);
  const cfg=JSON.parse(cli(["config-snippets","--compact","--json"]));
  const entry=cfg.claudeDesktop.config.mcpServers.symposion;
  assert.deepEqual(entry.args.slice(1,4),["mcp","--compact","--home"]);
  const dry=JSON.parse(cli(["setup","--compact","--client","claude-code","--no-auth","--json"]));
  assert.equal(dry.apply,false);
  assert.deepEqual(dry.mcpEntry,entry);
  assert.equal(fs.existsSync(path.join(cwd,".mcp.json")),false);
  assert.equal(cfg.codexCli.toml.includes("approval_mode"),false);
});
