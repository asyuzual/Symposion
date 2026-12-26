// Read-only JSON dataflow. Programs select operations, never code or clients.
import { createHash } from "node:crypto";
import { types } from "node:util";
import { snapshot, readDocument, scalar, shape, parts, lookup } from "./local-checks.mjs";
import { scrubSecrets } from "./store.mjs";

const KiB = 1024, MiB = 1024 * KiB;
const MAX_NODES = 64, MAX_FILES = 8, MAX_ROWS = 65536;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const idPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const reserved = key => ["__proto__", "constructor", "prototype"].includes(key);
const clean = text => text.isWellFormed() && !/-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/.test(text)
  && !scrubSecrets(text).hits.length;
const validId = id => typeof id === "string" && idPattern.test(id) && !reserved(id) && clean(id);
const literal = { type: ["string", "boolean", "number", "null"] };
const name = { type: "string", pattern: idPattern.source };
const pointer = { type: "string", maxLength: 1024 };
const fields = {
  file: { type: "string", minLength: 1, maxLength: 4096 }, pointer, field: pointer,
  value: literal, equals: literal, input: name, left: name, right: name, test: name, then: name, else: name,
};

// The same signatures drive discovery, exact field checks and dependency order.
const signatures = [
  { ops: ["read"], params: ["file"], optional: ["pointer"] },
  { ops: ["const"], params: ["value"] },
  { ops: ["filter"], deps: ["input"], params: ["field", "equals"] },
  { ops: ["project"], deps: ["input"], params: ["field"] },
  { ops: ["sum", "min", "max", "unique", "distinct"], deps: ["input"], optional: ["field"] },
  { ops: ["count", "not"], deps: ["input"] },
  { ops: ["add", "sub", "mul", "div", "eq", "ne", "lt", "lte", "gt", "gte", "and", "or"], deps: ["left", "right"] },
  { ops: ["if"], deps: ["test", "then", "else"] },
];
const nodeSchemas = signatures.map(({ ops, deps = [], params = [], optional = [] }) => ({
  type: "object", additionalProperties: false, required: ["id", "op", ...deps, ...params],
  properties: { id: name, op: { type: "string", enum: ops },
    ...Object.fromEntries([...deps, ...params, ...optional].map(k => [k, fields[k]])) },
}));
const list = items => ({ type: "array", minItems: 1, maxItems: MAX_NODES, items });
export const computeSchema = {
  type: "object", additionalProperties: false, required: ["nodes", "outputs"],
  description: "Local JSON DAG. Use workspace files, JSON Pointers and node IDs. Integer arithmetic. Output up to 64 KiB.",
  properties: {
    nodes: list({ oneOf: nodeSchemas }),
    outputs: { ...list(name), uniqueItems: true },
  },
};

function check(ok, message = "Invalid compute program.") {
  if (!ok) throw new Error(message);
}

function record(obj, allowed, required = allowed) {
  return !types.isProxy(obj) && shape(obj, allowed, required) &&
    Reflect.ownKeys(obj).length === Object.keys(obj).length;
}

function checkList(a) {
  check(!types.isProxy(a) && Array.isArray(a) && Object.getPrototypeOf(a) === Array.prototype &&
    a.length >= 1 && a.length <= MAX_NODES && Reflect.ownKeys(a).length === a.length + 1);
  for (let i = 0; i < a.length; i++) {
    const d = Object.getOwnPropertyDescriptor(a, i);
    check(d?.enumerable && Object.hasOwn(d, "value"));
  }
}

function compile(program) {
  check(record(program, ["nodes", "outputs"]));
  checkList(program.nodes);
  checkList(program.outputs);
  const nodes = new Map(), files = new Set();
  for (const node of program.nodes) {
    check(record(node, ["id", "op", ...Object.keys(fields)], ["id", "op"]));
    const index = signatures.findIndex(s => s.ops.includes(node.op));
    check(index >= 0 && validId(node.id) && !nodes.has(node.id), "Invalid compute operation or duplicate node ID.");
    const schema = nodeSchemas[index];
    check(record(node, Object.keys(schema.properties), schema.required), "Invalid fields for compute operation.");
    const { deps = [], params = [], optional = [] } = signatures[index];
    const inputs = deps.map(k => node[k]);
    check(inputs.every(validId), "Invalid compute dependency ID.");
    for (const key of [...params, ...optional]) {
      if (!Object.hasOwn(node, key)) continue;
      const v = node[key];
      check(scalar(v) && (typeof v !== "string" ||
        (v.length <= 64 * KiB && clean(v))), "Invalid compute parameter.");
    }
    if (node.op === "read") {
      check(typeof node.file === "string" && node.file.length <= 4096 && !reserved(node.file));
      files.add(node.file);
      check(files.size <= MAX_FILES, "Compute allows at most eight files.");
    }
    const keys = Object.hasOwn(node, "pointer") ? parts(node.pointer) :
      Object.hasOwn(node, "field") ? parts(node.field) : [];
    const args = [...params, ...optional].map(k => Object.hasOwn(node, k) ? node[k] : "");
    nodes.set(node.id, { node, inputs, args, keys });
  }
  check(program.outputs.every(id => nodes.has(id)) && new Set(program.outputs).size === program.outputs.length,
    "Expected distinct known compute outputs.");
  check(Buffer.byteLength(JSON.stringify(program)) <= 64 * KiB, "Compute program exceeds 64 KiB.");

  const plan = [], active = new Set(), done = new Set();
  function visit(id) {
    if (done.has(id)) return;
    check(nodes.has(id), "Unknown compute dependency.");
    check(!active.has(id), "Compute dependency cycle.");
    active.add(id);
    const step = nodes.get(id);
    step.inputs.forEach(visit);
    active.delete(id);
    done.add(id);
    plan.push(step);
  }
  for (const id of nodes.keys()) visit(id);
  return plan;
}

// readDocument marks rounded numbers with a symbol. Reject them before a
// digest can silently omit an object field or replace an array item by null.
function normalize(value, depth = 0) {
  check(depth <= 64, "Compute document exceeds 64 levels.");
  if (Array.isArray(value)) {
    check(value.length <= MAX_ROWS, "Compute array exceeds 65536 items.");
    return value.map(v => normalize(v, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => {
      check(!reserved(key) && clean(key), "Invalid compute document key.");
      return [key, normalize(value[key], depth + 1)];
    }));
  }
  check(scalar(value) && (typeof value !== "string" || clean(value)),
    "Invalid, sensitive or imprecise compute value.");
  return value === 0 ? 0 : value;
}

function pick(value, keys) {
  const selected = lookup(value, keys);
  check(selected !== undefined, "Compute pointer not found.");
  return selected;
}

function integer(value) {
  check(Number.isSafeInteger(value), "Compute requires safe integers, including intermediate results.");
  return value === 0 ? 0 : value;
}

function group({ op, equals }, keys, rows) {
  check(Array.isArray(rows), "Expected a compute array.");
  if (op === "count") return rows.length;
  if (op === "project") return rows.map(row => pick(row, keys));
  if (op === "filter") return rows.filter(row => {
    const v = pick(row, keys);
    check(scalar(v), "Compute filter expects scalar keys.");
    return v === equals;
  });
  if (op === "unique" || op === "distinct") {
    const seen = new Set();
    for (const row of rows) {
      const v = pick(row, keys);
      check(scalar(v), "Compute uniqueness expects scalar keys.");
      seen.add(v);
    }
    return op === "unique" ? seen.size === rows.length : [...seen];
  }
  let total = op === "sum" ? 0 : undefined;
  for (const row of rows) {
    const v = integer(pick(row, keys));
    if (op === "sum") total = integer(total + v);
    else if (total === undefined || (op === "min" ? v < total : v > total)) total = v;
  }
  check(total !== undefined, "Compute min and max require a non-empty array.");
  return total;
}

function evaluate(node, keys, [a, b, c]) {
  const { op } = node;
  if (op === "const") return node.value === 0 ? 0 : node.value;
  if (op === "if" || op === "not" || op === "and" || op === "or") {
    check(typeof a === "boolean" && ((op !== "and" && op !== "or") || typeof b === "boolean"),
      "Expected compute boolean operands.");
    if (op === "if") return a ? b : c;
    if (op === "not") return !a;
    return op === "and" ? a && b : a || b;
  }
  if (Object.hasOwn(node, "input")) return group(node, keys, a);
  if (op === "eq" || op === "ne") {
    check(scalar(a) && scalar(b), "Compute equality expects scalars.");
    return op === "eq" ? a === b : a !== b;
  }
  integer(a);
  integer(b);
  switch (op) {
    case "add": return integer(a + b);
    case "sub": return integer(a - b);
    case "mul": return integer(a * b);
    case "div":
      check(b !== 0 && a % b === 0, "Compute division requires an exact integer quotient and nonzero divisor.");
      return integer(a / b);
    case "lt": return a < b;
    case "lte": return a <= b;
    case "gt": return a > b;
    case "gte": return a >= b;
    default: throw new Error("Invalid compute operation.");
  }
}

// Cache entries are detached JSON. A checksum detects accidental damage,
// including replacing a value with a valid JSON payload from another entry.
// As with any local memo table, the caller must control its provenance.
function restore(cache, id, key) {
  if (!cache || typeof cache !== "object" || types.isProxy(cache)) return;
  const entry = Object.getOwnPropertyDescriptor(cache, id)?.value;
  if (!record(entry, ["key", "json", "checksum"]) || entry.key !== key ||
      typeof entry.json !== "string" || entry.json.length > MiB ||
      hash(key + entry.json) !== entry.checksum) return;
  try {
    const value = normalize(JSON.parse(entry.json));
    if (JSON.stringify(value) === entry.json) return value;
  } catch {
    // Recompute on any malformed entry.
  }
}

export function compute(workspace, program, cache = {}) {
  const plan = compile(program);
  const files = new Map(), digests = new Map();
  const values = {}, next = {}, computed = [], reused = [];
  let total = 0;
  for (const { node, inputs, args, keys } of plan) {
    const { id, op, file } = node;
    if (op === "read" && !files.has(file)) {
      const bytes = snapshot(workspace, file);
      files.set(file, { bytes, digest: hash(bytes) });
    }
    const source = files.get(file);
    const inputHashes = op === "read" ? [source.digest] : inputs.map(name => digests.get(name));
    const key = hash(JSON.stringify([1, op, args, inputHashes]));
    let value = restore(cache, id, key);
    if (value === undefined) {
      if (op === "read") {
        if (!Object.hasOwn(source, "document")) source.document = normalize(readDocument(source.bytes));
        value = pick(source.document, keys);
      } else value = evaluate(node, keys, inputs.map(name => values[name]));
      computed.push(id);
    } else reused.push(id);

    const json = JSON.stringify(value), size = Buffer.byteLength(json);
    total += size;
    check(size <= MiB && total <= 4 * MiB, "Compute values exceed 1 MiB per node or 4 MiB total.");
    values[id] = value;
    digests.set(id, hash(json));
    next[id] = { key, json, checksum: hash(key + json) };
  }
  const outputs = Object.fromEntries(program.outputs.map(id => [id, values[id]]));
  check(Buffer.byteLength(JSON.stringify(outputs)) <= 64 * KiB, "Compute outputs exceed 64 KiB.");
  const sources = Object.fromEntries([...files].map(([file, { digest }]) => [file, digest]));
  return { outputs, values, computed, reused, sources, cache: next };
}
