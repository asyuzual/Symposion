import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CODEX_AUTO_APPROVE_TOOLS } from "../src/setup.mjs";

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
const plan = {
  goal: "Check a proposed fix", tasks: [
    { id: "fix.mjs", guest: "author:offline", task: "Draft a fix" },
    { id: "tests", guest: "tester:offline", task: "Identify edge cases" },
    { id: "review", guest: "editor:offline", task: "Check coverage", needs: ["fix.mjs", "tests"], context: "full" },
  ],
};
const guest = `
  const { handle, access, schema, prompt } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (access !== "read") process.exit(1);
  if (handle === "follow" && !prompt.includes("Check null inputs")) process.exit(2);
  const request = schema.required.includes("request") ? "Inspect edge cases" : undefined;
  const text = JSON.stringify({ summary: handle + " ready", body: "FILE_CONTENT_" + handle, request });
  console.log(JSON.stringify({ status: "complete", text }));`;

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-team-cli-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = {
    HOME: cwd, USERPROFILE: cwd, PATH: cwd, TMPDIR: cwd, SYMPOSION_HOME: path.join(cwd, "store"),
    SYMPOSION_AGENTS: JSON.stringify({ offline: [process.execPath, "-e", guest] }),
  };
  function cli(args, input = "", exit = 0) {
    const result = spawnSync(process.execPath, [bin, ...args], { cwd, env, input, encoding: "utf8", timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, exit, args.join(" ") + "\n" + result.stderr + result.stdout);
    return result.stdout;
  }
  function mcp(args, name = "symposion_team") {
    const request = args === undefined ? { method: "tools/list" }
      : { method: "tools/call", params: { name, arguments: args } };
    const input = JSON.stringify({ jsonrpc: "2.0", id: 1, ...request }) + "\n";
    return JSON.parse(cli(["mcp"], input)).result;
  }
  function report(args, name) {
    const result = mcp(args, name);
    assert.equal(result.isError, false, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  return { cwd, env, cli, mcp, report };
}

test("team advertises one task schema and defaults to preview in CLI and MCP", t => {
  const { cwd, env, cli, mcp, report } = fixture(t);
  const description = JSON.parse(cli(["describe", "--json"])).commands.team;
  assert.equal(description.default, "preview");
  assert.match(cli(["team", "--help"]), /--answers/);
  const tools = mcp().tools;
  for (const name of ["symposion_team", "symposion_continue"]) {
    const tool = tools.find(t => t.name === name);
    assert.equal(tool.annotations.openWorldHint, true);
    assert.equal(tool.annotations.readOnlyHint, false);
    assert.equal(tool.inputSchema.properties.run.default, false);
    const field = name === "symposion_team" ? "tasks" : "answers";
    const shape = field === "tasks" ? description.planSchema.properties.tasks : description.answersSchema;
    assert.deepEqual(tool.inputSchema.properties[field], shape);
    assert.equal(CODEX_AUTO_APPROVE_TOOLS.includes(name), false);
  }
  const preview = JSON.parse(cli(["--json", "team", "--plan", "-"], JSON.stringify(plan)));
  assert.equal(preview.mode, "preview");
  assert.deepEqual(preview.tasks.map(t => t.id), plan.tasks.map(t => t.id));
  for (const value of ["0", "1"]) {
    env.SYMPOSION_MCP_PREVIEW = value;
    assert.equal(report(plan).mode, "preview");
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("team rejects execution switches in plans and malformed launch arguments before creating a room", t => {
  const { cwd, cli, mcp } = fixture(t);
  const invalid = (input, flags = ["--run"]) => {
    const response = cli(["team", "--json", "--plan", "-", ...flags], input, 2);
    assert.ok(JSON.parse(response).error.message);
  };
  for (const extra of [{ run: true }, { resume: true }, { workspace: "." }, { home: "." }, { id: "demo" },
    { timeoutMs: 100 }, { maxCalls: "3" }, { maxPromptBytes: -1 }, { concurrency: 0 }])
    invalid(JSON.stringify({ ...plan, ...extra }));
  invalid("invalid JSON");
  for (const flags of [["--run=false"], ["--run", "--run"], ["--run", "--dry-run"], ["--resume"],
    ["--run", "--timeout", "4x"], ["--run", "--access", "edit"], ["--answers", "a.json"],
    ["--resume", "--id", "demo", "--answers", "-"]]) invalid(JSON.stringify(plan), flags);
  for (const extra of [{ run: "false" }, { run: 1 }, { resume: true }, { max_calls: "3" }, { timeout_seconds: 2147484 },
    { dry_run: false }, { allow_g1_credits: true }, { access: "edit" }, { tasks: {} },
    { tasks: [{ ...plan.tasks[0], run: true }] }]) {
    const result = mcp({ ...plan, run: true, ...extra });
    assert.equal(result.isError, true, JSON.stringify(extra));
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("team runs from a JSON file and resumes across CLI and MCP without repeating completed work", t => {
  const { cwd, cli, report } = fixture(t);
  fs.writeFileSync(path.join(cwd, "plan.json"), JSON.stringify({ ...plan, maxCalls: 3, concurrency: 2 }));
  const args = ["team", "--plan", "plan.json", "--id", "demo", "--run"];
  const run = JSON.parse(cli([...args, "--json"]));
  assert.equal(run.ok, true);
  assert.equal(run.stats.calls, 3);
  for (const task of run.tasks) {
    assert.ok(task.summary);
    assert.equal("body" in task, false);
    assert.match(fs.readFileSync(task.path, "utf8"), /FILE_CONTENT_/);
  }
  const output = cli([...args, "--resume"]);
  assert.match(output, /Room demo/);
  assert.match(output, /review/);
  const resumed = report({ ...plan, room_id: "demo", max_calls: 3, concurrency: 2, resume: true, run: true });
  assert.equal(resumed.ok, true);
  assert.equal(JSON.parse(cli(["usage", "demo", "--json"])).receipts.length, 3);
  const fresh = report({ ...plan, run: true, room_id: "fresh", timeout_seconds: 15, max_prompt_bytes: 16384, max_total_bytes: 49152 });
  assert.equal(fresh.roomId, "fresh");
  assert.equal(fresh.stats.calls, 3);
  assert.equal(fresh.tasks.some(t => "body" in t), false);
});

test("host answers flow both ways and continuation preview never commits them", t => {
  const { cli, mcp, report } = fixture(t);
  const request = {
    goal: "Confirm an edge case", tasks: [
      { id: "ask", guest: "author:offline", task: "Draft a fix", delegateTo: "check" },
      { id: "check", guest: "host", task: "Assess missing tests", needs: ["ask"], delegateTo: "audit" },
      { id: "audit", guest: "follow:offline", task: "Audit the gap", needs: ["check"] },
    ],
  };
  const answers = [{ id: "check", summary: "Null case", body: "The null case is missing.", request: "Check null inputs" }];
  const room_id = "inbox";
  const tool = "symposion_continue";
  const pending = report({ ...request, room_id, run: true, timeout_seconds: 20 });
  assert.equal(pending.ok, false);
  assert.equal(pending.tasks.find(t => t.id === "check").status, "waiting_host");
  assert.equal(pending.inbox[0].inputs[0].request, "Inspect edge cases");
  for (const extra of [{ run: "true" }, { run: 1 }, { answers: null }, { answers: [] }, { access: "edit" },
    { answers: [{ ...answers[0], command: "echo" }] }])
    assert.equal(mcp({ room_id, answers, run: true, ...extra }, tool).isError, true, JSON.stringify(extra));
  report({ room_id, answers }, tool);
  assert.equal(report({ room_id }, tool).inbox[0].id, "check");
  const done = JSON.parse(cli(["team", "--resume", "--id", room_id, "--answers", "-", "--run", "--json"], JSON.stringify(answers)));
  assert.equal(done.ok, true);
  const output = cli(["team", "--plan", "-", "--id", "second", "--run"], JSON.stringify(request), 1);
  assert.match(output, /Inspect edge cases/);
  assert.match(output, /Include a request for audit/);
  assert.match(output, /--resume --id second --answers/);
  const resumed = report({ room_id: "second", answers, run: true }, tool);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.inbox.length, 0);
});
