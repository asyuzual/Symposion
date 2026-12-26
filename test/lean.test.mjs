import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runClaudeTurn } from "../src/adapters/claude.mjs";
import { runCodexTurn } from "../src/adapters/codex.mjs";
import { runAntigravityTurn } from "../src/adapters/antigravity.mjs";

const clients = [runClaudeTurn, runCodexTurn, runAntigravityTurn];
const skip = process.platform === "win32";
const flag = (args, key) => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
const disables = args => args.flatMap((x, i) => x === "--disable" ? [args[i + 1]] : []);

function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-lean-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const stub = path.join(workspace, "client.mjs");
  fs.writeFileSync(stub, `#!/usr/bin/env node
    import fs from "node:fs";
    const args = process.argv.slice(2);
    const codex = args[0] === "exec", agy = args.includes("--sandbox");
    const prompt = agy ? args[args.indexOf("-p")+1] : fs.readFileSync(0, "utf8");
    if (prompt === "quota") { console.error("429 quota exceeded"); process.exit(1); }
    if (prompt === "partial") process.exit(0);
    const keys = ["OPENAI_API_KEY","ANTHROPIC_API_KEY","GOOGLE_API_KEY","SYMPOSION_AGENTS"];
    const result = { args, prompt, leaks: keys.filter(k => k in process.env) };
    const emit = event => console.log(JSON.stringify(event));
    const usage = { input_tokens: 12, output_tokens: 2 };
    if (codex) {
      emit({type:"item.completed", item:{type:"agent_message",text:JSON.stringify(result)}});
      emit({type:"turn.completed",usage});
    } else if (agy) {
      emit({event:"result",result:{status:"SUCCESS",structured_output:result,usage}});
    } else emit({type:"result",is_error:false,structured_output:result,usage});
  `, { mode: 0o700 });
  const env = { SYMPOSION_CODEX_BIN: stub, SYMPOSION_CLAUDE_BIN: stub, SYMPOSION_AGY_BIN: stub,
    OPENAI_API_KEY: "fixture", ANTHROPIC_API_KEY: "fixture", GOOGLE_API_KEY: "fixture", SYMPOSION_AGENTS: "{}" };
  for (const [name, value] of Object.entries(env)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
  return async (client, overrides = {}) => {
    const response = await client({ workspace, team: true, lean: true, access: "read", prompt: "保留原文",
      model: "fixture", schema: { type: "object" }, schemaFile: "schema.json", ...overrides });
    const { prompt, args, leaks } = JSON.parse(response.text);
    assert.equal(prompt, "保留原文");
    assert.equal(response.usage.inputTokens, 12);
    assert.deepEqual(leaks, []);
    assert.ok(args.includes("fixture"));
    return args;
  };
}

test("lean workers remove unrelated tools but retain read access for referenced files", { skip }, async t => {
  const call = fixture(t);
  for (const [frame, reads] of [
    [{}, false],
    [{ sources: [{ file: "a", text: "inline" }], inputs: [{ id: "x", body: "inline" }] }, false],
    [{ files: ["a"] }, true],
    [{ inputs: [{ id: "x", summary: "short", path: "/room/artifact" }] }, true],
  ]) {
    const [claude, codex] = await Promise.all([runClaudeTurn, runCodexTurn].map(c => call(c, { frame })));
    for (const option of ["--strict-mcp-config", "--disable-slash-commands", "--safe-mode", "--no-session-persistence"])
      assert.ok(claude.includes(option));
    assert.equal(flag(claude, "--permission-mode"), "dontAsk");
    assert.equal(flag(claude, "--permission-prompts"), "none");
    assert.equal(flag(claude, "--tools"), reads ? "Read,Glob,Grep" : "");
    assert.equal(flag(claude, "--allowedTools"), reads ? "Read,Glob,Grep" : undefined);
    assert.equal(flag(claude, "--disallowedTools"), "WebSearch,WebFetch,Bash,Edit,Write,NotebookEdit");
    assert.equal(flag(claude, "--json-schema"), '{"type":"object"}');
    assert.ok(!claude.includes("--bare") && !claude.includes("--system-prompt"));
    assert.equal(flag(codex, "-s"), "read-only");
    assert.equal(flag(codex, "--web-search"), "disabled");
    assert.equal(flag(codex, "--output-schema"), "schema.json");
    for (const arg of ["--ephemeral", "--no-subagents", "--no-read-memories", 'approval_policy="never"'])
      assert.ok(codex.includes(arg));
    assert.ok(!codex.includes("--ignore-rules") && !codex.includes("--ignore-user-config"));
    const removed = disables(codex);
    for (const feature of ["plugins", "apps", "computer_use", "browser_use", "image_generation", "multi_agent_v2"])
      assert.ok(removed.includes(feature));
    for (const feature of ["shell_tool", "unified_exec", "view_image"]) assert.equal(removed.includes(feature), !reads);
  }
});

test("lean mode is explicit, per call and limited to fresh read-only team turns", { skip }, async t => {
  const call = fixture(t);
  for (const client of [runClaudeTurn, runCodexTurn]) {
    for (const settings of [{ team: false }, { lean: false }, { lean: "false" }, { team: "true" },
      { access: "edit" }, { sessionId: "prior" }]) {
      const args = await call(client, settings);
      assert.ok(!args.includes("--safe-mode") && !args.includes("--no-read-memories"));
      assert.deepEqual(disables(args), []);
    }
  }
  const web = await call(runClaudeTurn, { allowClaudeWeb: true });
  assert.ok(!web.includes("--safe-mode"));
  assert.equal(flag(web, "--allowedTools"), "Read,Glob,Grep,WebSearch,WebFetch");
  const agy = await call(runAntigravityTurn);
  assert.deepEqual(agy, await call(runAntigravityTurn, { lean: false }));
  assert.ok(agy.includes("--sandbox") && agy.includes("--disable-slash-commands"));
  assert.equal(flag(agy, "--settings"), '{"useG1Credits":false}');
});

test("lean workers reject incomplete turns and preserve quota errors", { skip }, async t => {
  const call = fixture(t);
  for (const client of clients) {
    await assert.rejects(call(client, { prompt: "partial" }), /missing terminal/);
    await assert.rejects(call(client, { prompt: "quota" }), { code: "QUOTA_EXHAUSTED" });
  }
});
