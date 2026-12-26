import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SymposionStore } from "../src/store.mjs";
import { makeFrame } from "../src/wire.mjs";

// A disposable offline v1 peer checks the actual transport, including guardrails.
const peer = `
  const task = JSON.parse(require("node:fs").readFileSync(0));
  if (task.files || task.sources.length !== 2 || !task.task.includes("missing context in g") ||
      !task.sources[1].text.includes("5|let y: 订单") || JSON.stringify(task).includes("hidden-"))
    process.exit(2);
  console.log(JSON.stringify({s:"checked", b:'{"verdicts":[true]}', g:""}));
`;
const oldGuests = process.env.SYMPOSION_AGENTS;
process.env.SYMPOSION_AGENTS = JSON.stringify({ sliced: { v: 1, command: [process.execPath, "-e", peer] } });
const { planTeam, fileInputs, checkSources } = await import("../src/team-plan.mjs");
const { prepareTeamTurn } = await import("../src/adapters/team-turn.mjs");
const { dispatchTeam } = await import("../src/team-mcp.mjs");
if (oldGuests === undefined) delete process.env.SYMPOSION_AGENTS;
else process.env.SYMPOSION_AGENTS = oldGuests;

const range = (file, from, to = from) => ({ file, from, to });
const declaration = range("api.ts", 2);
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-slices-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const workspace = path.join(dir, "project");
  fs.mkdirSync(workspace);
  const store = new SymposionStore(path.join(dir, "home"));
  const write = (name, text) => fs.writeFileSync(path.join(workspace, name), text);
  write("api.ts", "hidden-1\r\nexport interface 订单 { total: number }\r\nhidden-3\r\n");
  write("use.ts", "订单表\n订单2\n// before\nlet x: 订单\nlet y: 订单\n// after\nhidden-7\n$订单");
  write("other", "hidden-other");
  const files = ["api.ts", "use.ts", "other"];
  const task = { id: "lead", guest: "codex", task: "Review the contract", inlineFiles: true, files };
  const opts = { id: "review", workspace, goal: "Check code", tasks: [task], spec: [{ check: "Compare callers" }] };
  const preview = (slices = [declaration], extra) => planTeam(store, { ...opts, adaptive: { slices }, ...extra });
  return { workspace, store, write, opts, task, files, preview };
}

test("a slice includes exact identifiers and adjacent lines once, with v1 provenance and no disk writes", t => {
  const { preview, store, files, task, opts } = fixture(t);
  const { plan, room } = preview();
  const { sliceReport: report } = plan.adaptive;
  assert.equal(report.status, "partial");
  assert.equal(report.reason, "lexical-only");
  assert.equal(report.references, 2);
  assert.deepEqual(report.ranges, [declaration, range("use.ts", 3, 6)]);
  const sources = fileInputs(plan, files);
  assert.deepEqual(sources.map(s => s.file), files.slice(0, 2));
  assert.match(sources[0].text, /\n2\|export interface 订单/);
  assert.match(sources[1].text, /\n3\|\/\/ before\n4\|let x: 订单\n5\|let y: 订单\n6\|\/\/ after$/);
  assert.doesNotMatch(JSON.stringify(sources), /hidden|订单表|订单2|\$订单/);
  assert.equal(report.sentBytes, sources.reduce((n, s) => n + Buffer.byteLength(s.text), 0));
  const slicedTask = { ...task, checks: [[1, "Compare callers"]], sources, sliced: true };
  const frame = makeFrame(opts.goal, slicedTask);
  assert.deepEqual(frame.sources, sources);
  assert.equal(frame.files, undefined);
  assert.deepEqual(Object.keys(frame.sources[0]), ["file", "text"]);
  const { prompt } = prepareTeamTurn(store, room, slicedTask);
  assert.match(prompt, /Do not open paths.*missing context in g/);
  assert.doesNotMatch(prompt, /hidden|Full sources/);
  assert.doesNotMatch(JSON.stringify(plan), /订单|hidden/);
  assert.equal(fs.existsSync(store.baseDir), false);
});

test("only approved files are scanned, never imports, paths in text or newly discovered declarations", t => {
  const { preview, write, task } = fixture(t);
  write("api.ts", 'export async function readPrice() { return import("./missing.ts") }');
  write("use.ts", "readPrice()\nexport function helper() {}\n// omit");
  write("other", "helper()");
  const { plan } = preview([range("api.ts", 1)]);
  const sources = fileInputs(plan, task.files);
  assert.deepEqual(plan.adaptive.sliceReport.ranges, [range("api.ts", 1), range("use.ts", 1, 2)]);
  assert.equal(sources.length, 2);
  assert.throws(() => fileInputs(plan, [...task.files, "missing.ts"]), /same declared/);
  assert.throws(() => checkSources(plan, task.files.slice(0, 2)), /same declared/);
  const oneFile = preview([range("api.ts", 1)], { tasks: [{ ...task, files: ["api.ts"] }] });
  assert.equal(oneFile.plan.adaptive.sliceReport.reason, "no-other-files");
  write("use.ts", "different()");
  assert.equal(preview([range("api.ts", 1)]).plan.adaptive.sliceReport.reason, "no-references");
  assert.equal(preview([range("other", 1)]).plan.adaptive.sliceReport.reason, "no-declarations");
});

test("full inline delivery stays unchanged. Explicit slices can fit when full delivery cannot", t => {
  const { store, opts, files, preview, write } = fixture(t);
  const whole = planTeam(store, opts).plan;
  assert.equal(fileInputs(whole, files)[2].text, "hidden-other");
  assert.equal(whole.adaptive, undefined);
  write("other", "x".repeat(40000));
  assert.throws(() => fileInputs(planTeam(store, opts).plan, files), /text budget/);
  const { plan } = preview();
  assert.ok(plan.adaptive.sliceReport.inputBytes > 40000);
  assert.ok(plan.adaptive.sliceReport.sentBytes < 300);
  assert.equal(fileInputs(plan, files).length, 2);
  assert.throws(() => preview([range("other", 1)]), /budget/);
  assert.throws(() => preview([declaration], { maxPromptBytes: 8 }), /budget/);
  write("use.ts", "let item: 订单\n".repeat(65));
  assert.throws(() => preview(), /reference lines/);
  write("other", "x".repeat(1048576));
  assert.throws(() => preview(), /1 MiB/);
});

test("sort the request, deduplicate its delivery and bind the precise ranges and every source to restarts", t => {
  const { store, preview, files, write, opts } = fixture(t);
  const ranges = [range("api.ts", 2, 3), range("api.ts", 1, 2)];
  const draft = preview(ranges);
  assert.deepEqual(draft.plan.adaptive.slices, [...ranges].reverse());
  assert.deepEqual(draft.plan.adaptive.sliceReport.ranges, [range("api.ts", 1, 3), range("use.ts", 3, 6)]);
  assert.equal(preview([...ranges].reverse()).planHash, draft.planHash);
  const sameText = preview([range("api.ts", 1, 3)]);
  assert.notEqual(draft.planHash, sameText.planHash);
  assert.notEqual(draft.plan.adaptive.sliceDigest, sameText.plan.adaptive.sliceDigest);
  store.createRoom(draft.room, { teamPlan: draft.plan });
  const resume = () => planTeam(store, { id: opts.id, resume: true });
  assert.equal(resume().planHash, draft.planHash);
  assert.throws(() => planTeam(store, { id: opts.id, resume: true, adaptive: { slices: [declaration] } }), /same source slices/);
  write("other", "changed but still omitted");
  assert.throws(resume, /Source changed/);
  assert.throws(() => checkSources(draft.plan, files), /Source changed/);
  assert.throws(() => fileInputs(draft.plan, files), /Source changed/);
});

test("reject malformed ranges, escaped paths, binary sources and any invalid UTF-8 outside the excerpts", t => {
  const { preview, write, task, workspace } = fixture(t);
  for (const bad of [null, {}, [], [null], [range("api.ts", 0)], [range("api.ts", 3, 2)],
    [range("api.ts", 4)], [range("api.ts", 1.5)], [range("api.ts", 1, "2")],
    [{ ...declaration, silent: true }], [range("hidden", 1)], Array(25).fill(declaration)])
    assert.throws(() => preview(bad));
  write("../escape", "external");
  fs.symlinkSync(path.join(workspace, "../escape"), path.join(workspace, "link"));
  fs.symlinkSync(path.join(workspace, "other"), path.join(workspace, "alias"));
  for (const file of ["../escape", "link", "alias", path.join(workspace, "api.ts")])
    assert.throws(() => preview([range(file, 1)], { tasks: [{ ...task, files: [file] }] }));
  for (const data of [Buffer.from([0]), Buffer.from([0xff]), Buffer.from([97, 0xc3])]) {
    write("other", data);
    assert.throws(() => preview(), /UTF-8/);
  }
});

test("redact whole inputs before selecting lines and refuse multiline secrets with ambiguous offsets", t => {
  const { preview, write, files } = fixture(t);
  const secret = "sk-" + "q".repeat(31);
  write("use.ts", "let x: 订单\n" + secret);
  const { plan } = preview();
  const text = fileInputs(plan, files)[1].text;
  assert.match(text, /2\|\[REDACTED:openai_key\]/);
  assert.equal(text.includes(secret), false);
  write("api.ts", "-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----\n");
  assert.throws(() => preview(), /private key/);
});

test("auto preview, launch, proof and exact reuse keep the slice boundary across the v1 transport", async t => {
  const { workspace, store, files, write } = fixture(t);
  const jobs = new Map();
  const auto = extra => dispatchTeam(store, jobs, "symposion_auto", {
    workspace, goal: "Review code", check: "Compare the new contract", votes: 1, pool: ["sliced"],
    files, slices: [declaration], ...extra,
  });
  const run = (r, extra) => dispatchTeam(store, jobs, "symposion_continue", {
    room_id: r.roomId, run: true, rev: r.rev, ...extra,
  });
  const preview = await auto();
  assert.equal(preview.slices.status, "partial");
  assert.equal(preview.slices.references, 2);
  assert.equal(fs.existsSync(store.baseDir), false);
  const result = await run(preview);
  assert.equal(result.status, "needs_review", JSON.stringify(result.tasks));
  const proof = [{ n: 1, result: "pass", method: "Inspect fixture", evidence: "Both references use the declared type.", truth: [true] }];
  assert.equal((await run(result, { proof })).status, "complete");
  for (const name of ["team.json", "attempts.jsonl"])
    assert.doesNotMatch(fs.readFileSync(path.join(store.roomDir(preview.roomId), name), "utf8"), /订单|hidden-/);
  assert.equal((await auto()).mode, "reuse");
  const batch = { votes: undefined, items: ["Both references use the declared type"] };
  const reviewed = await run(await auto(batch));
  assert.equal((await run(reviewed, { proof })).status, "complete");
  assert.equal((await auto(batch)).mode, "reuse_items");
  assert.equal((await auto({ ...batch, slices: [range("api.ts", 1, 2)] })).status, "preview");
  assert.equal((await auto({ slices: [range("api.ts", 1, 2)] })).status, "preview");
  assert.equal((await auto({ slices: undefined })).status, "preview");
  write("other", "still-omitted");
  const changed = await auto();
  assert.equal(changed.status, "preview");
  write("other", "second-change");
  await assert.rejects(run(changed), /Source changed|stale rev/);
  assert.equal(store.roomExists(changed.roomId), false);
});
