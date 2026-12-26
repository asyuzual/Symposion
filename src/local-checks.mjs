// A single read-only JSON snapshot. The request contains no executable code.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pointerParts } from "./spec.mjs";

const maxBytes = 1024 * 1024;
const ops = ["count", "sum", "unique"];
const pointer = { type: "string", maxLength: 1024 };
export const localSchema = {
  type: "object", additionalProperties: false, required: ["file", "rules"],
  properties: {
    file: { type: "string", description: "Workspace-relative JSON, up to 1 MiB." },
    rules: {
      type: "array", minItems: 1, maxItems: 24,
      items: {
        type: "object", additionalProperties: false, required: ["pointer", "equals"],
        properties: {
          pointer, equals: { type: ["string", "boolean", "number", "null"] },
          op: { type: "string", enum: ops, description: "Array length, safe integer sum or boolean uniqueness." },
          field: { ...pointer, description: "Optional JSON pointer per array item." },
        },
      },
    },
  },
};

function snapshot(workspace, file, limit=maxBytes) {
  if (typeof workspace !== "string" || !workspace.trim() || typeof file !== "string" ||
      !file.trim() || file.length > 4096 || /[\0\r\n:]/u.test(file) ||
      path.isAbsolute(file) || path.win32.isAbsolute(file) || file.split(/[\\/]/).includes(".."))
    throw new Error("Expected a workspace-relative JSON file.");
  let fd;
  try {
    const root = fs.realpathSync(workspace);
    const requested = path.resolve(root, file);
    const source = fs.realpathSync(requested);
    const rel = path.relative(root, source);
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
      throw new Error();
    const before = fs.lstatSync(source, { bigint: true });
    if (!before.isFile() || before.size > limit) throw new Error();
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    fd = fs.openSync(source, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const verify = () => {
      const stat = fs.fstatSync(fd, { bigint: true });
      const current = fs.lstatSync(source, { bigint: true });
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino ||
          stat.dev !== current.dev || stat.ino !== current.ino ||
          stat.size !== before.size || stat.ctimeNs !== before.ctimeNs ||
          stat.mtimeNs !== before.mtimeNs || fs.realpathSync(requested) !== source) throw new Error();
    };
    verify();
    const bytes = Buffer.alloc(Number(before.size));
    for (let pos = 0; pos < bytes.length;) {
      const n = fs.readSync(fd, bytes, pos, bytes.length - pos);
      if (!n) throw new Error();
      pos += n;
    }
    verify();
    return bytes;
  } catch {
    throw new Error("Expected a stable regular file inside the workspace, up to "+(limit/maxBytes)+" MiB.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const scalar = value => value === null || typeof value === "string" || typeof value === "boolean" ||
  (Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)));

// Compare decimal digits across exponent spellings. A token rounded to an
// integer by JSON.parse (e.g. 1.0000000000000001) must not pass an integer sum.
function decimal(text) {
  const [mantissa, exponent] = text.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.replace(/^-/, "").split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  return digits ? digits.replace(/0+$/, "") + "e" + (digits.length - fraction.length + Number(exponent ?? 0)) : "0";
}

function readDocument(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const inexact = Symbol("inexact");
    const document = JSON.parse(text, (_, value, context) => {
      if (typeof value === "number" && (!scalar(value) || context.source.length > 128 ||
          (context.source !== String(value) && decimal(context.source) !== decimal(String(value)))))
        return inexact;
      return value;
    });
    // JSON.parse keeps only the last duplicate key. Scan the validated text
    // for keys at each object depth, including differently escaped spellings.
    const stack = [];
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/gu)) {
      if (token === "{") stack.push(new Set());
      else if (token === "}") stack.pop();
      else if (token.endsWith(":")) {
        const key = JSON.parse(token.slice(0, -1));
        const keys = stack.at(-1);
        if (keys.has(key)) throw new Error();
        keys.add(key);
      }
    }
    return document;
  } catch {
    throw new Error("Expected valid UTF-8 JSON with unique object keys.");
  }
}

function shape(obj, keys, required) {
  return obj && typeof obj === "object" && !Array.isArray(obj) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(obj)) &&
    Reflect.ownKeys(obj).every(key => keys.includes(key) && Object.hasOwn(Object.getOwnPropertyDescriptor(obj, key), "value")) &&
    required.every(key => Object.hasOwn(obj, key));
}

function parts(value) {
  if (typeof value !== "string" || value.length > pointer.maxLength) throw new Error("Invalid JSON pointer.");
  return pointerParts(value);
}

function prepare(rule, index) {
  const invalid = () => new Error("Invalid local rule " + (index + 1) + ".");
  if (!shape(rule, ["pointer", "equals", "field", "op"], ["pointer", "equals"])) throw invalid();
  const { op, equals } = rule;
  if (Object.hasOwn(rule, "op") && !ops.includes(op)) throw invalid();
  if (!scalar(equals) || (op === "unique" && typeof equals !== "boolean") ||
      (op === "count" && (!Number.isSafeInteger(equals) || equals < 0)) ||
      (op === "sum" && !Number.isSafeInteger(equals))) throw invalid();
  if (!op && Object.hasOwn(rule, "field")) throw invalid();
  const field = Object.hasOwn(rule, "field") ? parts(rule.field) : [];
  return { keys: parts(rule.pointer), equals, op, field };
}

function lookup(value, keys) {
  for (const key of keys) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key) ||
        (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key))) return undefined;
    value = value[key];
  }
  return value;
}

function observe(document, { keys, op, field, equals }, n) {
  const fail = reason => ({ n, matched: false, reason });
  const compare = value => value === equals ? { n, matched: true } : fail("Value mismatch.");
  const value = lookup(document, keys);
  if (value === undefined) return fail("Pointer not found.");
  if (!op) return scalar(value) ? compare(value) : fail("Expected a comparable scalar.");
  if (!Array.isArray(value)) return fail("Expected an array.");
  if (op === "count" && !field.length) return compare(value.length);
  const seen = op === "unique" ? new Set() : null;
  let total = 0;
  for (const item of value) {
    const selected = lookup(item, field);
    if (selected === undefined) return fail("Missing item field.");
    if (op === "sum") {
      if (!Number.isSafeInteger(selected) || !Number.isSafeInteger(total + selected))
        return fail("Sum requires safe integers.");
      total += selected;
    } else if (op === "unique") {
      if (!scalar(selected)) return fail("Expected scalar keys.");
      seen.add(selected);
    }
  }
  if (op === "unique") return compare(seen.size === value.length);
  return compare(op === "count" ? value.length : total);
}

export function checkLocal(workspace, spec) {
  if (!shape(spec, ["file", "rules"], ["file", "rules"]) || !Array.isArray(spec.rules) ||
      !spec.rules.length || spec.rules.length > localSchema.properties.rules.maxItems)
    throw new Error("Expected a file and 1 to 24 local rules.");
  const rules = Array.from(spec.rules, prepare);
  const bytes = snapshot(workspace, spec.file);
  const document = readDocument(bytes);
  const observations = rules.map((rule, i) => observe(document, rule, i + 1));
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { digest, verdicts: observations.map(o => o.matched), observations };
}

export { snapshot, readDocument, scalar, shape, parts, lookup };
