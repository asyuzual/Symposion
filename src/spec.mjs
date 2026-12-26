import { scrubSecrets } from "./store.mjs";

// Only skip prose separators. Keep operators, negation, decimal points,
// thousands separators, file extensions and other potentially meaningful symbols.
function separator(goal, i) {
  const c = goal[i];
  if (/\s/u.test(c)) return true;
  if (!/[，。；、,;.]/u.test(c)) return false;
  const before = goal[i - 1] ?? "", after = goal[i + 1] ?? "";
  if (/[0-9０-９]/u.test(before) && /[0-9０-９]/u.test(after)) return false;
  if (!before || /[\s`"'“‘「『]/u.test(before) || before === c) return false;
  return /[，。；、,]/u.test(c) || !after || /\s/u.test(after);
}

// Literal coverage checks for missing text. It cannot judge whether a check
// faithfully expresses the user's intention.
function checkCoverage(goal, quotes) {
  const covered = new Uint8Array(goal.length);
  for (const quote of quotes) {
    let start = goal.indexOf(quote);
    if (start < 0) throw new Error("Each spec quote must be an exact substring of the goal.");
    // Include repeated and overlapping occurrences without rewriting the same span.
    let end = 0;
    while (start >= 0) {
      covered.fill(1, Math.max(start, end), start + quote.length);
      end = start + quote.length;
      if (end === goal.length) break;
      start = goal.indexOf(quote, start + 1);
    }
  }
  for (let i = 0; i < goal.length; i++) {
    if (covered[i] || separator(goal, i)) continue;
    let end = i;
    while (end < goal.length && !covered[end] && end - i < 64) end++;
    const missing = goal.slice(i, end).trim().toWellFormed();
    throw new Error("Uncovered goal text in spec: " + JSON.stringify(missing));
  }
}

// JSON Pointer tokens are literal object keys. Decode once, in this order, so
// "~01" denotes the key "~1". The empty pointer addresses the JSON root.
export function pointerParts(pointer) {
  if (pointer === "") return [];
  if (typeof pointer !== "string" || !pointer.startsWith("/") || /~(?![01])/u.test(pointer) ||
      scrubSecrets(pointer).hits.length)
    throw new Error("Expected a JSON pointer without secrets.");
  return pointer.slice(1).split("/").map(token => {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (["__proto__", "prototype", "constructor"].includes(key))
      throw new Error("Prototype keys are not allowed in a JSON pointer.");
    return key;
  });
}

function normalizeExpect(expect, by, label) {
  if (!expect || typeof expect !== "object" || Array.isArray(expect) ||
      Reflect.ownKeys(expect).length !== 3 ||
      !["id", "pointer", "equals"].every(key => Object.hasOwn(expect, key)))
    throw new Error(label + " expect requires exactly id, pointer and equals.");
  const { id, pointer, equals } = expect;
  if (!by.includes(id)) throw new Error(label + " expect.id must appear in by.");
  pointerParts(pointer);
  // Redacting an expected value could turn two different secrets into a match.
  if (equals !== null && typeof equals !== "boolean" && !Number.isFinite(equals) &&
      (typeof equals !== "string" || scrubSecrets(equals).hits.length))
    throw new Error(label + " expect.equals must be a JSON scalar without secrets.");
  return { id, pointer, equals };
}

export function normalizeSpec(goal, tasks, spec) {
  if (spec === undefined) return undefined;
  if (!Array.isArray(spec) || !spec.length || spec.length > 24)
    throw new Error("Expected 1 to 24 spec entries.");
  if (typeof goal !== "string" || !goal.trim()) throw new Error("A goal is required for spec.");
  const known = new Set(tasks.map(task => task.id));
  const unassigned = new Set(known);
  const seen = new Set();
  const quotes = new Set();
  const result = Array.from(spec, (item, index) => {
    const label = "Spec " + (index + 1);
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        !Object.hasOwn(item, "check") || (!Object.hasOwn(item, "by") && tasks.length !== 1))
      throw new Error(label + " requires check and by.");
    if (Reflect.ownKeys(item).some(key => !["quote", "check", "by", "expect"].includes(key)))
      throw new Error(label + " has an unknown field. Use only quote, check, by and expect.");
    const raw = Object.hasOwn(item, "quote") ? item.quote : spec.length === 1 ? goal : undefined;
    if (typeof raw !== "string" || !raw.trim() || raw.includes("\0"))
      throw new Error(label + " requires a non-empty quote.");
    if (typeof item.check !== "string" || !item.check.trim() || item.check.includes("\0"))
      throw new Error(label + " requires a non-empty check.");
    const quote = scrubSecrets(raw).text;
    const check = scrubSecrets(item.check.trim()).text;
    if (check.length > 640 || Array.from(check).length > 320)
      throw new Error(label + " check must fit 320 characters.");
    const key = JSON.stringify([quote.trim(), check]);
    if (seen.has(key)) throw new Error("Duplicate spec entry. Combine its task IDs in by.");
    seen.add(key);
    quotes.add(quote);
    const by = Object.hasOwn(item, "by") ? item.by : [tasks[0].id];
    if (!Array.isArray(by) || !by.length || by.length > known.size || new Set(by).size !== by.length)
      throw new Error(label + " by must list known task IDs without duplicates.");
    for (const id of by) {
      if (typeof id !== "string" || !known.has(id) || scrubSecrets(id).hits.length)
        throw new Error(label + " by must reference known task IDs.");
      unassigned.delete(id);
    }
    const row = { quote, check, by: [...by] };
    if (Object.hasOwn(item, "expect")) row.expect = normalizeExpect(item.expect, by, label);
    return row;
  });
  checkCoverage(goal, quotes);
  if (unassigned.size) throw new Error("Missing spec for task " + scrubSecrets(unassigned.values().next().value).text);
  return result;
}

export function checksFor(spec, taskId) {
  return spec?.flatMap(({ check, by }, i) => by.includes(taskId) ? [[i + 1, check]] : []);
}
