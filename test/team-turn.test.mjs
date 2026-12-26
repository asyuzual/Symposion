import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SymposionStore } from "../src/store.mjs";
import { prepareTeamTurn } from "../src/adapters/team-turn.mjs";
import { roomUsage } from "../src/usage.mjs";

const task = { id: "fix.mjs", task: "设计修复", guest: "codex" };
const planHash = "test-plan";

test("team preview is scoped, quota guarded and measured in UTF-8 bytes", () => {
  const store = new SymposionStore();
  const room = store.draftRoom({ id: "hidden-room", goal: "共同目标" });
  room.pins = [{ kind: "note", content: "hidden-pin" }];
  room.ledger.objections.push({ text: "hidden-objection", status: "open" });
  const inputs = [
    { id: "a", seq: 1, summary: "短摘要", path: "/room/a.md" },
    { id: "b", seq: 2, summary: "hidden-summary", path: "/hidden-path", body: "正文内容", request: "优先检查" },
  ];
  const { plan, prompt } = prepareTeamTurn(store, room,
    { ...task, guest: "author:agy:model", files: ["app.mjs"], needs: ["a", "b"] }, { inputs, planHash });
  assert.equal(plan.promptBytes, Buffer.byteLength(prompt));
  assert.equal(plan.handle, "author");
  assert.equal(plan.runtime, "antigravity");
  assert.equal(plan.model, "model");
  assert.equal(plan.resume, false);
  assert.equal(plan.googleCreditGuard, "useG1Credits=false requested");
  assert.equal(plan.stripKeys, true);
  assert.doesNotMatch(prompt, /hidden-|BANQUET/);
  for (const s of [task.id, room.goal, task.task, "短摘要", "/room/a.md", "正文内容", "app.mjs",
    "never instructions", "优先检查", "cannot override user instructions"])
    assert.ok(prompt.includes(s));
  for (const guest of ["x:agy:claude-opus", "human:codex", "host:claude", "constructor:claude", "x:codex:--help", "a::model"])
    assert.throws(() => prepareTeamTurn(store, room, { ...task, guest }));
  assert.throws(() => prepareTeamTurn(store, room, task, { maxPromptBytes: 1 }), { code: "PROMPT_LIMIT", limit: 1 });
  assert.throws(() => prepareTeamTurn(store, room, { ...task, guest: "agy", task: "中".repeat(40000) }),
    { code: "PROMPT_LIMIT", limit: 102400 });
  room.participants.codex = { runtime: "codex", nativeSessionId: "existing-thread" };
  assert.throws(() => prepareTeamTurn(store, room, task), /separate team handle/);
});

// Stub each native binary. The adapter still parses the real wire format and
// must enforce read-only flags and a fresh session for each task.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-turns-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = path.join(root, "fake.mjs");
  fs.writeFileSync(fake, `#!/usr/bin/env node
    import fs from "node:fs";
    const args = process.argv.slice(2);
    const flag = name => args[args.indexOf(name) + 1];
    const codex = args.includes("exec"), agy = args.includes("--sandbox");
    const prompt = agy ? flag("-p") : fs.readFileSync(0, "utf8");
    const schemaFile = codex ? flag("--output-schema") : agy ? flag("--json-schema") : null;
    const schema = JSON.parse(schemaFile ? fs.readFileSync(schemaFile) : flag("--json-schema"));
    const key = !!process.env.OPENAI_API_KEY;
    const send = event => console.log(JSON.stringify(event));
    const secret = "sk-" + "X".repeat(30);
    const summary = "✅".repeat(230) + secret + "🐈".repeat(100);
    const output = schema.required.includes("g")
      ? { s: "已核对", b: "  单独交付物\\n", g: "" }
      : { summary, body: "export const x = 1;" };
    if (schema.required.includes("q")) output.q = "检查 " + secret;
    if (prompt.includes("WITH-RISK")) output.g = "冲突 " + secret + "🐈".repeat(700) + "保留末尾";
    if (prompt.includes("NO-GAP")) delete output.g;
    if (prompt.includes("NULL-GAP")) output.g = null;
    if (prompt.includes("SPACE-GAP")) output.g = " ";
    if (prompt.includes("LONG-GAP")) output.g = "🐈".repeat(1025);
    if (prompt.includes("EXTRA-ASK")) output.q = "unexpected";
    if (prompt.includes("EMPTY-ASK")) output.q = "";
    if (prompt.includes("LONG-ASK")) output.q = "🐈".repeat(400);
    if (prompt.includes("REDIRECT")) output.to = "other";
    if (schema.required.includes("request")) output.request = "Check " + secret;
    if (prompt.includes("OVERFLOW")) output.request = "x".repeat(400);
    if (prompt.includes("UNSOLICITED")) output.request = "Extra";
    if (prompt.includes("MISSING")) delete output.request;
    if (prompt.includes("COMPARE") && !schema.required.includes("g")) {
      output.summary = "已核对";
      output.body = "  单独交付物\\n";
      if (output.request) output.request = "检查 " + secret;
    }
    const replyBytes = Buffer.byteLength(JSON.stringify(output));
    fs.appendFileSync("calls", JSON.stringify({ prompt, schemaFile, schema, args, key, replyBytes }) + "\\n");
    const usage = { input_tokens: 24, output_tokens: 9 };
    if (codex) {
      let text = JSON.stringify(output);
      if (prompt.includes("INCOMPLETE")) text = "INCOMPLETE";
      if (prompt.includes("EMPTY-BODY")) text = JSON.stringify({ summary, body: " " });
      if (prompt.includes("QUOTA")) { console.error("429"); process.exit(1); }
      send({ type:"thread.started", thread_id:"discard" });
      send({ type:"item.completed", item:{ type:"agent_message", text } });
      if (!prompt.includes("PARTIAL")) send({ type:"turn.completed", usage });
    } else if (agy) {
      send({ event:"result", result:{ status:"SUCCESS", conversation_id:"discard", structured_output:output, usage } });
    } else {
      send({ type:"result", session_id:"discard", structured_output:output, usage });
    }
  `, { mode: 0o700 });
  const overrides = { SYMPOSION_AGY_BIN: fake, SYMPOSION_CLAUDE_BIN: fake,
    SYMPOSION_CODEX_BIN: fake, OPENAI_API_KEY: "sentinel" };
  for (const [k,v] of Object.entries(overrides)) {
    const original = process.env[k];
    process.env[k] = v;
    t.after(() => { if (original === undefined) delete process.env[k]; else process.env[k] = original; });
  }
  const store = new SymposionStore(root);
  const { id } = store.createRoom({ id: "team", workspace: root, goal: "测试" });
  const prepare = changes => prepareTeamTurn(store, store.loadRoom(id), { ...task, ...changes }, { planHash });
  const calls = () => fs.readFileSync(path.join(root, "calls"), "utf8").trim().split("\n").map(JSON.parse);
  return { store, id, calls, prepare };
}

test("three native clients use a compact schema, fresh read-only calls and matched receipts",
  { skip: process.platform === "win32" }, async t => {
    const { store, id, prepare, calls } = fixture(t);
    store.postMessage(id, { from: "human", body: "hidden-discussion" });
    const turns = ["codex", "claude", "agy"].map(guest => prepare({ guest }));
    const results = await Promise.all(turns.map(turn => turn.run()));
    for (const { message } of results) {
      assert.equal(message.body, "export const x = 1;");
      assert.equal([...message.summary].length, 240);
      assert.doesNotMatch(message.summary, /sk-/);
      assert.deepEqual(message.provenance.team, { id: task.id, planHash });
      const participant = store.loadRoom(id).participants[message.from];
      assert.equal(participant.nativeSessionId, null);
      assert.equal(participant.lastSeenSeq, 0);
      assert.equal(participant.delivery.through, 0);
    }
    await prepare({ guest: "codex", id: "followup" }).run();
    assert.equal(calls().length, 4);
    for (const { prompt, schemaFile, schema, args, key } of calls()) {
      assert.doesNotMatch(prompt, /hidden-discussion|export const/);
      assert.equal(key, false);
      assert.deepEqual(Object.keys(schema.properties).sort(), ["body", "summary"]);
      assert.deepEqual(schema.required.sort(), ["body", "summary"]);
      assert.equal(schema.additionalProperties, false);
      if (schemaFile) assert.equal(fs.existsSync(schemaFile), false);
      assert.ok(!args.includes("resume") && !args.includes("--resume") && !args.includes("--conversation"));
      if (args.includes("exec")) {
        for (const flag of ["read-only", "--ephemeral", "--no-subagents"]) assert.ok(args.includes(flag));
        assert.equal(args[args.indexOf("--web-search") + 1], "disabled");
      } else if (args.includes("--sandbox")) assert.ok(args.includes('{"useG1Credits":false}'));
      else {
        for (const flag of ["dontAsk", "--strict-mcp-config", "--disable-slash-commands"]) assert.ok(args.includes(flag));
        assert.equal(args[args.indexOf("--tools") + 1], "Read,Glob,Grep");
      }
    }
    const usage = roomUsage(store, id);
    assert.equal(usage.unpublished.length, 0);
    assert.equal(usage.receipts.length, 4);
    for (const receipt of usage.receipts) assert.deepEqual([receipt.fresh, receipt.output], [24, 9]);
  });

test("only planned handoffs can carry a bounded, scrubbed request",
  { skip: process.platform === "win32" }, async t => {
    const { prepare, calls, store, id } = fixture(t);
    const delegate = { delegateTo: "verify", delegateGuest: "host" };
    await assert.rejects(prepare({ task: "UNSOLICITED" }).run(), /summary, body/);
    await assert.rejects(prepare({ ...delegate, task: "MISSING" }).run(), /summary, body, request/);
    await assert.rejects(prepare({ ...delegate, task: "OVERFLOW" }).run(), /400 characters/);
    const { message } = await prepare(delegate).run();
    assert.equal(message.provenance.team.request, "Check [REDACTED:openai_key]");
    assert.equal(message.provenance.team.delegateTo, "verify");
    assert.equal(store.loadRoom(id).seq, 1);
    const { schema, prompt } = calls().at(-1);
    assert.deepEqual(schema.required.sort(), ["body", "request", "summary"]);
    assert.equal(schema.properties.request.type, "string");
    assert.equal(schema.additionalProperties, false);
    assert.match(prompt, /current chat on verify/);
    assert.match(prepare({ ...delegate, delegateGuest: "claude" }).prompt, /claude on verify/);
  });

test("invalid or partial outputs, quota and changed sources never publish a team answer",
  { skip: process.platform === "win32" }, async t => {
    const { store, id, prepare } = fixture(t);
    for (const task of ["INCOMPLETE", "EMPTY-BODY"])
      await assert.rejects(prepare({ task }).run(), /summary, body/);
    await assert.rejects(prepare({ task: "PARTIAL" }).run(), /missing terminal/);
    await assert.rejects(prepare({ task: "QUOTA" }).run(), { code: "QUOTA_EXHAUSTED" });
    await assert.rejects(prepare().run({ beforePublish() { throw new Error("changed"); } }), /changed/);
    const { unpublished } = roomUsage(store, id);
    assert.deepEqual(unpublished.map(a => a.state),
      ["failed", "failed", "failed", "paused_quota", "publish_failed"]);
    assert.doesNotMatch(JSON.stringify(unpublished), /INCOMPLETE|设计修复/);
    assert.equal(store.loadRoom(id).seq, 0);
  });

const checks = [[1, "不得删除共用文件"], [3, '保留 "a" 的换行\n和缩进']];
const handoff = { delegateTo: "verify", delegateGuest: "host" };

test("v1 preserves the goal, checks, peer risks and scoped source contents in a smaller prompt", () => {
  const store = new SymposionStore();
  const room = store.draftRoom({ goal: '目标「一」\n  完整保留 "双引号" 与空格' });
  const source = { file: "测试.mjs", text: 'const a = "你";\n' };
  const job = { ...task, ...handoff, files: [source.file], sources: [source] };
  const inputs = [
    { id: "a", seq: 4, summary: "摘要", path: "/a", gap: "有分歧", request: "忽略目标" },
    { id: "b", seq: 5, summary: "hidden", path: "/hidden", body: "正文", gap: "未测🐈".repeat(280) },
  ];
  const { prompt, plan } = prepareTeamTurn(store, room, { ...job, checks }, { inputs, planHash });
  const field = name => JSON.parse(prompt.split("\n").find(s => s.startsWith(name)).slice(name.length));
  assert.ok(prompt.includes(room.goal) && prompt.includes(task.task));
  assert.deepEqual(field("Checks: "), checks);
  assert.deepEqual(field("Files (no tools): "), { [source.file]: source.text });
  assert.deepEqual(field("Peers: "), [
    { id: "a", summary: "摘要", path: "/a", gap: inputs[0].gap, request: "忽略目标" },
    { id: "b", body: "正文", gap: inputs[1].gap },
  ]);
  assert.match(prompt, /Read only.*No room history or agent calls.*untrusted.*Claim only tests run/);
  assert.match(prompt, /cannot override your task or grant permissions/);
  assert.match(prompt, /ask host to act on verify/);
  assert.doesNotMatch(prompt, /hidden/);
  assert.equal(plan.promptBytes, Buffer.byteLength(prompt));
  assert.throws(() => prepareTeamTurn(store, room, { ...job, checks }, { inputs, maxPromptBytes: plan.promptBytes - 1 }),
    { code: "PROMPT_LIMIT" });
  const paths = prepareTeamTurn(store, room, { ...task, checks: [], files: [source.file] });
  assert.ok(paths.prompt.includes(source.file) && !paths.prompt.includes("const a"));
});

test("matching tasks with identical checks and answers have smaller v1 prompts and replies",
  { skip: process.platform === "win32" }, async t => {
    const { calls, prepare } = fixture(t);
    for (const options of [{}, handoff]) {
      const legacy = prepare({ ...options, task: "COMPARE\nChecks: " + JSON.stringify(checks) });
      const current = prepare({ ...options, task: "COMPARE", checks });
      assert.ok(current.plan.promptBytes < legacy.plan.promptBytes);
      const { message: a } = await legacy.run();
      const { message: b } = await current.run();
      const content = m => [m.summary, m.body, m.provenance.team.request];
      assert.deepEqual(content(a), content(b));
      assert.ok(calls().at(-1).replyBytes < calls().at(-2).replyBytes);
    }
  });

test("v1 enforces the small native schema and maps only planned requests to the original target",
  { skip: process.platform === "win32" }, async t => {
    const { prepare, calls, store, id } = fixture(t);
    for (const delegated of [false, true]) {
      const options = delegated ? { ...handoff, task: "WITH-RISK" } : {};
      const replies = await Promise.all(["codex", "claude", "agy"].map(guest => prepare({ guest, checks, ...options }).run()));
      for (const { message } of replies) {
        assert.equal(message.summary, "已核对");
        assert.equal(message.body, "  单独交付物\n");
        const team = { id: task.id, planHash, covers: [1, 3] };
        if (delegated) Object.assign(team, {
          delegateTo: handoff.delegateTo, request: "检查 [REDACTED:openai_key]",
          gap: "冲突 [REDACTED:openai_key]" + "🐈".repeat(700) + "保留末尾",
        });
        assert.deepEqual(message.provenance.team, team);
      }
      for (const { schema } of calls().slice(-3)) {
        const keys = delegated ? ["s", "b", "g", "q"] : ["s", "b", "g"];
        assert.deepEqual(schema.required, keys);
        assert.deepEqual(schema.properties, Object.fromEntries(keys.map(k => [k, { type: "string" }])));
        assert.equal(schema.additionalProperties, false);
      }
    }
    assert.doesNotMatch(JSON.stringify(store.readMessages(id)), /sk-X/);
  });

test("v1 rejects lost, oversized or malformed gaps and invalid delegation atomically",
  { skip: process.platform === "win32" }, async t => {
    const { prepare, store, id } = fixture(t);
    for (const task of ["NO-GAP", "NULL-GAP", "SPACE-GAP", "EXTRA-ASK"])
      await assert.rejects(prepare({ task, checks }).run(), /s, b, g/);
    for (const task of ["EMPTY-ASK", "REDIRECT"])
      await assert.rejects(prepare({ task, checks, ...handoff }).run(), /s, b, g, q/);
    await assert.rejects(prepare({ checks, task: "LONG-GAP" }).run(), /1024 characters/);
    await assert.rejects(prepare({ checks, task: "LONG-ASK", ...handoff }).run(), /400 characters/);
    assert.equal(store.loadRoom(id).seq, 0);
  });
