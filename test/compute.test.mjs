import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { compute, computeSchema } from "../src/compute.mjs";

const read = (id, pointer = "", file = "rows.json") => ({ id, op: "read", file, pointer });
const fixed = (id, value) => ({ id, op: "const", value });
const pair = (id, op, left, right) => ({ id, op, left, right });
const program = (...nodes) => ({ nodes, outputs: [nodes.at(-1).id] });
const copy = data => JSON.parse(JSON.stringify(data));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-compute-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "data");
  fs.mkdirSync(workspace);
  const write = (bytes, file = "rows.json") => fs.writeFileSync(path.join(workspace, file), bytes);
  return { root, workspace, write, run: (p, cache) => compute(workspace, p, cache) };
}

const ledger = {
  nodes: [
    { id: "rows", op: "read", file: "rows.json" },
    { id: "paid", op: "filter", input: "rows", field: "/state", equals: "paid" },
    { id: "cents", op: "project", input: "paid", field: "/value/cents" },
    { id: "total", op: "sum", input: "cents" },
    { id: "unique", op: "unique", input: "paid", field: "/id" },
    read("cap", "/cap", "policy.json"),
    pair("fits", "lte", "total", "cap"),
    pair("ok", "and", "unique", "fits"),
    { id: "chosen", op: "if", test: "ok", then: "total", else: "cap" },
  ],
  outputs: ["total", "ok", "chosen"],
};

const orders = (open = 2, paid = 3) => JSON.stringify([
  { state: "paid", value: { cents: 10 }, id: 1 },
  { state: "open", value: { cents: open }, id: 2 },
  { state: "paid", value: { cents: paid }, id: 3 },
]);

test("offline multi-file DAG reuses direct values and converges with a cold evaluation", t => {
  const { workspace, write, run } = fixture(t);
  write(orders());
  write('{"cap":20}', "policy.json");
  const first = run(ledger);
  assert.deepEqual(first.outputs, { total: 13, ok: true, chosen: 13 });
  assert.deepEqual(first.values.cents, [10, 3]);
  assert.deepEqual(first.computed, ledger.nodes.map(n => n.id));
  assert.deepEqual(first.reused, []);
  assert.equal(first.sources["rows.json"], createHash("sha256").update(orders()).digest("hex"));
  assert.deepEqual(fs.readdirSync(workspace).sort(), ["policy.json", "rows.json"]);
  const cache = copy(first.cache);
  const again = run(ledger, cache);
  assert.deepEqual(again, { ...first, computed: [], reused: first.computed });
  write(orders(99));
  const unrelated = run(ledger, cache);
  assert.deepEqual(unrelated.computed, ["rows", "paid"]);
  assert.deepEqual(unrelated.outputs, first.outputs);
  assert.deepEqual(cache, first.cache);
  write('{"cap":9}', "policy.json");
  const cap = run(ledger, unrelated.cache);
  assert.deepEqual(cap.computed, ["cap", "fits", "ok", "chosen"]);
  assert.deepEqual(cap.outputs, { total: 13, ok: false, chosen: 9 });
  write(orders(99, -7));
  const changed = run(ledger, cap.cache);
  assert.deepEqual(changed.computed, ["rows", "paid", "cents", "total", "unique", "fits", "ok", "chosen"]);
  assert.deepEqual(changed.reused, ["cap"]);
  assert.deepEqual(changed.values, run(ledger).values);
  assert.deepEqual(changed.outputs, { total: 3, ok: true, chosen: 3 });
});

test("same filename in another workspace, changed operation, pointer and output order", t => {
  const a = fixture(t), b = fixture(t);
  a.write('{"a":[2,3],"b":[8,9]}');
  b.write('{"a":[4,5],"b":[8,9]}');
  const p = program({ id: "n", op: "sum", input: "a" }, read("a", "/a"));
  p.outputs = ["n"];
  const first = a.run(p);
  assert.deepEqual(first.computed, ["a", "n"]);
  assert.deepEqual(first.outputs, { n: 5 });
  const second = b.run(p, first.cache);
  assert.deepEqual(second.computed, ["a", "n"]);
  assert.deepEqual(second.outputs, { n: 9 });
  const other = copy(p);
  other.nodes[0].op = "min";
  assert.deepEqual(b.run(other, second.cache).computed, ["n"]);
  p.nodes[1].pointer = "/b";
  const moved = b.run(p, second.cache);
  assert.deepEqual(moved.outputs, { n: 17 });
  p.outputs = ["a", "n"];
  const more = b.run(p, moved.cache);
  assert.deepEqual(more.computed, []);
  assert.deepEqual(more.outputs, { a: [8, 9], n: 17 });
  b.write("{bad");
  assert.throws(() => b.run(p, moved.cache), /valid UTF-8/);
});

test("one source snapshot per filename and one parse per changed document", t => {
  const { write, run } = fixture(t);
  write('{"a":1,"b":2}');
  const p = program(read("a", "/a"), read("b", "/b"), pair("sum", "add", "a", "b"));
  const opened = t.mock.method(fs, "openSync");
  const result = run(p);
  assert.equal(result.outputs.sum, 3);
  assert.equal(opened.mock.callCount(), 1);
  assert.deepEqual(run(p, result.cache).computed, []);
  assert.equal(opened.mock.callCount(), 2);
});

test("strict equality, null, escaped pointers and stable first-occurrence distinct values", t => {
  const { write, run } = fixture(t);
  write('{"a/b":{"~1":[null,false,0,"0",null,0]}}');
  const p = program(
    read("xs", "/a~1b/~01"), { id: "unique", op: "unique", input: "xs" },
    { id: "keys", op: "distinct", input: "xs" },
    { id: "empty", op: "filter", input: "xs", field: "", equals: null },
    { id: "n", op: "count", input: "empty" },
    read("z", "/a~1b/~01/0"), fixed("v", null), pair("same", "eq", "z", "v"),
    fixed("zero", 0), fixed("text", "0"), pair("diff", "ne", "zero", "text"),
  );
  p.outputs = ["unique", "keys", "n", "same", "diff", "z"];
  const r = run(p);
  assert.deepEqual(r.outputs, { unique: false, keys: [null, false, 0, "0"], n: 2, same: true, diff: true, z: null });
  assert.deepEqual(run(p, r.cache).computed, []);
  for (const bad of ["/a~1b/~01/00", "/a~1b/~01/length", "/a~1b/~01/6", "/toString", "/missing"])
    assert.throws(() => run(program(read("x", bad))), /pointer not found/);
});

test("signed exact arithmetic, all boolean operands, empty arrays and integer overflow", t => {
  const { write, run } = fixture(t);
  function binary(op, a, b) {
    return run(program(fixed("a", a), fixed("b", b), pair("n", op, "a", "b"))).outputs.n;
  }
  for (const [op, result] of Object.entries({ add: 4, sub: 8, mul: -12, div: -3, gt: true, gte: true,
    lt: false, lte: false, eq: false, ne: true })) assert.equal(binary(op, 6, -2), result);
  assert.equal(binary("or", false, true), true);
  assert.equal(binary("and", true, false), false);
  assert.equal(run(program(fixed("v", false), { id: "n", op: "not", input: "v" })).outputs.n, true);
  for (const [op, a, b] of [["add", Number.MAX_SAFE_INTEGER, 1], ["sub", Number.MIN_SAFE_INTEGER, 1],
    ["mul", Number.MAX_SAFE_INTEGER, 2], ["div", 7, 2], ["div", 0, 0], ["lt", "1", 2], ["and", false, 1],
    ["or", true, null], ["mul", 1.5, 2]]) assert.throws(() => binary(op, a, b));
  const aggregate = op => run(program(read("a"), { id: "n", op, input: "a" })).outputs.n;
  write("[1.00,2e2,-50,-0]");
  assert.equal(aggregate("sum"), 151);
  assert.equal(aggregate("min"), -50);
  assert.equal(aggregate("max"), 200);
  for (const input of ["[9007199254740991,1,-1]", "[9007199254740992]", "[1.0000000000000001]",
    "[1e-5000]", "[0.1]", '["2"]', "[null]", "{}"]) {
    write(input);
    assert.throws(() => aggregate("sum"));
  }
  write("[]");
  assert.equal(aggregate("sum"), 0);
  assert.equal(aggregate("unique"), true);
  assert.deepEqual(aggregate("distinct"), []);
  for (const op of ["min", "max"]) assert.throws(() => aggregate(op), /non-empty/);
  write('[{"id":1},{"id":1},{}]');
  assert.throws(() => run(program(read("rows"), { id: "n", op: "unique", input: "rows", field: "/id" })), /pointer/);
});

test("damaged caches miss safely, and cache payloads are detached from returned data", t => {
  const { write, run } = fixture(t);
  write("[1,2,3]");
  const p = program(read("a"), { id: "n", op: "sum", input: "a" });
  const first = run(p);
  first.values.a[0] = 42;
  assert.equal(run(p, first.cache).outputs.n, 6);
  for (const corrupt of [null, {}, { ...first.cache.n, json: "7" }, { ...first.cache.n, checksum: "" },
    { ...first.cache.n, key: first.cache.a.key }, { ...first.cache.n, get json() { assert.fail(); } }]) {
    const repaired = run(p, { ...first.cache, n: corrupt });
    assert.deepEqual(repaired.computed, ["n"]);
    assert.equal(repaired.outputs.n, 6);
  }
  assert.deepEqual(run(p, null).computed, ["a", "n"]);
  assert.deepEqual(run(p, { get a() { assert.fail(); } }).computed, ["a", "n"]);
});

test("reject cycles, unknown fields, invalid types, accessors and prototype keys before file reads", t => {
  const { run } = fixture(t);
  const a = fixed("a", 0), good = program(a);
  const opened = t.mock.method(fs, "openSync");
  assert.equal(computeSchema.additionalProperties, false);
  for (const bad of [null, {}, [], { ...good, bad: true }, { ...good, outputs: [] }, { ...good, nodes: [] },
    { ...good, outputs: ["a", "a"] }, { ...good, outputs: ["x"] }, { ...good, nodes: Array(1) },
    { ...good, nodes: Array(65).fill(a) }, program(a, a), program(read("q"), { id: "x", op: "not", input: "bad" }),
    program(pair("a", "add", "a", "a")), program({ id: "a", op: "not", input: "b" }, { id: "b", op: "not", input: "a" }),
    program({ ...a, op: "exec" }), program({ ...a, command: "run" }), program({ ...a, get value() { assert.fail(); } }),
    program({ ...a, __proto__: { x: 1 } }), program(fixed("constructor", 0)), program(fixed("prototype", 1)),
    program(fixed("value", {})), program(fixed("x", NaN)), program(fixed("x", Infinity)), program(fixed("x", undefined)),
    program(read("x", "/foo~")), program(read("x", "/constructor")), program(read("x", null)),
    program(read("x", "/" + "x".repeat(1024))), program(fixed("x", "z".repeat(65536))),
    program(...Array.from({ length: 9 }, (_, i) => read("n" + i, "", i + ".json")))])
    assert.throws(() => run(bad), e => !(e instanceof assert.AssertionError));
  assert.equal(opened.mock.callCount(), 0);
});

test("workspace confinement, malformed or sensitive files, and bounded arrays and output", t => {
  const { root, workspace, write, run } = fixture(t);
  const p = program(read("a"));
  const outside = path.join(root, "outside.json");
  fs.writeFileSync(outside, '"private"');
  const files = [outside, "../outside.json", "..\\outside.json", ".", "C:\\outside.json"];
  if (process.platform !== "win32") {
    fs.symlinkSync(outside, path.join(workspace, "link.json"));
    files.push("link.json");
  }
  for (const file of files) assert.throws(() => run(program(read("a", "", file))), /workspace/);
  for (const data of [Buffer.from([34, 0xff, 34]), '{"private":1,"priva\\u0074e":2}', '{"__proto__":0}',
    '"sk-' + "x".repeat(28) + '"', "[".repeat(65) + "0" + "]".repeat(65), "0".padEnd(1024 * 1024 + 1),
    JSON.stringify(Array(65537).fill(1))]) {
    write(data);
    assert.throws(() => run(p), e => !/private|sk-|rows\.json/.test(e.message));
  }
  write(JSON.stringify("é".repeat(32768)));
  assert.throws(() => run(p), /outputs exceed/);
  write(JSON.stringify("a".repeat(900000)));
  const many = Array.from({ length: 5 }, (_, i) => read("a" + i));
  assert.throws(() => run(program(...many, fixed("result", 0))), /4 MiB/);
});

test("incremental edits agree with a cold run and an independent integer ledger", t => {
  const { write, run } = fixture(t);
  let cache;
  for (let n = 0; n < 36; n++) {
    const rows = Array.from({ length: n }, (_, i) => ({
      id: i % (n % 2 ? 9 : 41),
      state: (i + n) % 3 ? "paid" : "open",
      value: { cents: (i * 817 + n) % 181 - 80 },
    }));
    const cap = 7 * n - 50;
    write(JSON.stringify(rows));
    write(JSON.stringify({ cap }), "policy.json");
    const current = run(ledger, cache);
    const paid = rows.filter(row => row.state === "paid");
    const total = Number(paid.reduce((sum, row) => sum + BigInt(row.value.cents), 0n));
    const ok = total <= cap && paid.every((row, i) => paid.findIndex(r => r.id === row.id) === i);
    assert.deepEqual(current.outputs, { total, ok, chosen: ok ? total : cap });
    assert.deepEqual(current.values, run(ledger).values);
    cache = copy(current.cache);
  }
});
