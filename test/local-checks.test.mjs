import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { checkLocal, localSchema } from "../src/local-checks.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-local-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const file = "receipts.json";
  const dest = path.join(workspace, file);
  const write = value => fs.writeFileSync(dest, value);
  const run = (...rules) => checkLocal(workspace, { file, rules });
  return { root, workspace, file, dest, write, run };
}

const rule = (pointer, equals, op, field) => ({
  pointer, equals, ...(op && { op }), ...(field !== undefined && { field }),
});

test("one snapshot, ordered mixed checks, digest of source bytes, no reflected data or writes", t => {
  const { write, run, workspace, dest, file } = fixture(t);
  const source = JSON.stringify({ rows: [{ id: "a", total: 250 }, { id: "b", total: -50 }],
    "a/b": { "~1": true }, "": null, private: "Never echo content" }) + "\n";
  write(source);
  const checks = [
    rule("/rows", 2, "count"), rule("/rows", true, "unique", "/id"),
    rule("/rows", 200, "sum", "/total"), rule("/rows", 250, "sum", "/total"),
    rule("/private", "Never echo this"), rule("/a~1b/~01", true), rule("/", null),
    rule("/rows/0/id", "a"), rule("/rows/1/total", "-50"), rule("/rows", 2, "count", "/id"),
  ];
  const result = run(...checks);
  assert.deepEqual(run(...checks), result);
  assert.equal(result.digest, createHash("sha256").update(source).digest("hex"));
  assert.deepEqual(result.verdicts, [true, true, true, false, false, true, true, true, false, true]);
  assert.deepEqual(result.observations.map(x => [x.n, x.matched]), result.verdicts.map((v,i) => [i+1, v]));
  assert.doesNotMatch(JSON.stringify(result), /Never echo|private|total/);
  assert.deepEqual(fs.readdirSync(workspace), [file]);
  assert.equal(fs.readFileSync(dest, "utf8"), source);
  write(source.trim());
  assert.notEqual(run(...checks).digest, result.digest);
});

test("root pointers, scalar types and complete projections, including an expected duplicate", t => {
  const { write, run } = fixture(t);
  for (const scalar of [false, true, null, 0, 1.125, "", "é"]) {
    write(JSON.stringify(scalar));
    assert.deepEqual(run(rule("", scalar)).verdicts, [true]);
  }
  write('[null, false, 0, "0", "", 0]');
  assert.deepEqual(run(rule("", false, "unique"), rule("", true, "unique"), rule("", 6, "count"),
    rule("/0", null), rule("/missing", null), rule("/length", 6), rule("/00", null), rule("/-1", 0)).verdicts,
    [true, false, true, true, false, false, false, false]);
  write('[null, false, 0, "0", ""]');
  assert.deepEqual(run(rule("", true, "unique", "")).verdicts, [true]);
  write('[{"k":"x"},{"k":"x"},{}]');
  // A duplicate early in the array must not conceal a missing field at the end.
  const result = run(rule("", false, "unique", "/k"), rule("", 3, "count", "/k"), rule("", 0, "sum", "/k"),
    rule("", false, "unique"), rule("/0", 0, "count"), rule("/0/toString", null));
  assert.ok(result.observations.every(o => !o.matched && o.reason));
  write("[]");
  assert.deepEqual(run(rule("", true, "unique"), rule("", 0, "count"), rule("", 0, "sum")).verdicts, [true,true,true]);
});

test("sum permits exact signed integers only, including safe intermediate totals", t => {
  const { write, run } = fixture(t);
  write("[1.00,2e2,-50,0]");
  assert.deepEqual(run(rule("", 151, "sum")).verdicts, [true]);
  for (const [doc, amount] of [
    ['["1"]', 1], ["[null]", 0], ["[false]", 0], ["[0.5,0.5]", 1],
    ["[9007199254740991,1,-1]", Number.MAX_SAFE_INTEGER], ["[-9007199254740991,-1,1]", Number.MIN_SAFE_INTEGER],
    ["[9007199254740993,-9007199254740992]", 0], ["[1.0000000000000001]", 1], ["[1e-5000]", 0],
    ["[1e500]", 0], ["[9007199254740991.3]", Number.MAX_SAFE_INTEGER],
  ]) {
    write(doc);
    assert.deepEqual(run(rule("", amount, "sum")).verdicts, [false], doc);
  }
  write('{"a":1.0000000000000001,"b":0.25,"c":3}');
  assert.deepEqual(run(rule("/a", 1), rule("/b", 0.25), rule("/c", 3)).verdicts, [false,true,true]);
});

test("unknown fields, malformed pointers, array metadata and invalid op/target combinations fail closed", t => {
  const { write, workspace, file, run } = fixture(t);
  write("[1,2]");
  const r = rule("", 2, "count");
  assert.equal(localSchema.additionalProperties, false);
  assert.equal(localSchema.properties.rules.items.additionalProperties, false);
  for (const bad of [null, [], {}, { file, rules: [] }, { file, rules: [r], run: true },
    { file, rules: Array(25).fill(r) }, { file, rules: Array(1) }])
    assert.throws(() => checkLocal(workspace, bad));
  for (const invalid of [null, {}, { ...r, command: "echo" }, { ...r, op: "execute" }, { ...r, op: null },
    { ...r, __proto__: { field: "/x" } }, { ...r, get field() { assert.fail("must never evaluate a getter"); } },
    { ...r, field: null }, { pointer: "" }, { equals: false }, rule("", 2, undefined, "/bad"),
    rule("a", 1), rule("/x~", 1), rule("/~2", 1), rule("/__proto__", null),
    rule("", true, "unique", "/constructor"), rule("/prototype", 1), rule("/" + "x".repeat(1024), 1),
    rule("", {}), rule("", []), rule("", NaN), rule("", Infinity), rule("", 1, "unique"),
    rule("", 0.1, "sum"), rule("", -1, "count"), rule("", Number.MAX_SAFE_INTEGER + 1, "sum")])
    assert.throws(() => run(invalid), e => !(e instanceof assert.AssertionError));
});

test("invalid UTF-8, duplicate keys, non-JSON and oversized input fail without exposing bytes or paths", t => {
  const { write, run } = fixture(t);
  for (const bad of [Buffer.from([34, 0xff, 34]), "", "null; doSomething()", '{"secret":invalid}',
    '{"outer":[{"secret":1,"secr\\u0065t":2}]}', " ".repeat(1024 * 1024) + "1"]) {
    write(bad);
    assert.throws(() => run(rule("", 1)), e => !/secret|doSomething|receipts/.test(e.message));
  }
  write('{"text":"{}\\\"secret\\\":","a":{"secret":1},"b":{"secret":2}}');
  assert.deepEqual(run(rule("/b/secret", 2)).verdicts, [true]);
  write(" ".repeat(1024 * 1024 - 1) + "1");
  assert.deepEqual(run(rule("", 1)).verdicts, [true]);
});

test("files stay within the workspace even through symbolic links and nested directories", t => {
  const { root, workspace, file, write } = fixture(t);
  write("42");
  const outside = path.join(root, "private.json");
  fs.writeFileSync(outside, "42");
  const unsafe = [outside, "C:\\private.json", "../private.json", "x/../../private.json", "..\\private.json",
    file + "\0", "missing-private.json", ".", ""];
  if (process.platform !== "win32") {
    fs.symlinkSync(outside, path.join(workspace, "link"));
    fs.symlinkSync(root, path.join(workspace, "outside"), "dir");
    unsafe.push("link", "outside/private.json");
  }
  for (const name of unsafe)
    assert.throws(() => checkLocal(workspace, {file: name, rules: [rule("", 42)]}), e => !e.message.includes("private"));
});

test("independent integer and pairwise checks agree across deterministic ledgers", t => {
  const { write, run } = fixture(t);
  for (let count = 1; count <= 40; count++) {
    const rows = Array.from({ length: count }, (_, i) => ({ id: (i * 7) % 23, debit: (i * 7919) % 1000 - 500 }));
    const sum = Number(rows.reduce((s, x) => s + BigInt(x.debit), 0n));
    const unique = rows.every((r,i) => rows.slice(0, i).every(x => x.id !== r.id));
    write(JSON.stringify(rows));
    assert.deepEqual(run(rule("", count, "count"), rule("", sum, "sum", "/debit"),
      rule("", sum+1, "sum", "/debit"), rule("", unique, "unique", "/id"), rule("", !unique, "unique", "/id")).verdicts,
      [true, true, false, true, false]);
  }
});

test("MCP local checks require no room or guest, and invalid local rules never fall back", async t => {
  const { root, workspace, file, write } = fixture(t);
  const { createMcpHandler } = await import("../src/mcp-server.mjs");
  const baseDir = path.join(root, "unused");
  const { handleRequest } = createMcpHandler({ baseDir });
  write('[{"v":2},{"v":7}]');
  async function call(rules) {
    const args = { workspace, goal: "Check ledger.", local: { file, rules }, max_calls: 0 };
    const response = await handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "symposion_auto", arguments: args } });
    return response.result;
  }
  for (const [expected, status] of [[9, "matched"], [8, "mismatch"]]) {
    const result = await call([rule("", expected, "sum", "/v")]);
    assert.equal(result.isError, false, result.content[0].text);
    const report = JSON.parse(result.content[0].text);
    assert.equal(report.mode, "local");
    assert.equal(report.status, status);
    assert.equal(report.calls, 0);
    assert.deepEqual(report.verdicts, [expected === 9]);
  }
  assert.equal((await call([rule("", 1, "execute")])).isError, true);
  assert.equal(fs.existsSync(baseDir), false);
});
