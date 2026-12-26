// Explicit line slices, plus one lexical hop into other approved files.
// No file discovery, import resolution, dynamic code or model calls.
import { checkArguments } from "./arguments.mjs";
import { scrubSecrets } from "./store.mjs";

const lineNumber = { type: "integer", minimum: 1 };
export const slicesSchema = {
  type: "array", minItems: 1, maxItems: 24,
  description: "Inclusive line ranges in files (1-based). Adds matching lines ±1 in other listed files. Partial context only.",
  items: {
    type: "object", additionalProperties: false, required: ["file", "from", "to"],
    properties: { file: { type: "string" }, from: lineNumber, to: lineNumber },
  },
};

export function normalizeSlices(raw, files) {
  checkArguments({ slices: raw }, { properties: { slices: slicesSchema } });
  if (!files.length || files.length > 12) throw new Error("Slices need 1 to 12 declared files.");
  const slices = Array.from(raw, range => {
    checkArguments(range, slicesSchema.items);
    const { file, from, to } = range;
    if (!files.includes(file)) throw new Error("A slice must name an entry in files.");
    if (from > to) throw new Error("Invalid slice range. Expected from <= to.");
    return { file, from, to };
  });
  return slices.sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file) || a.from - b.from || a.to - b.to);
}

function linesOf(bytes) {
  let text;
  try {
    if (bytes.includes(0)) throw new Error();
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { throw new Error("All slice inputs must be UTF-8 text."); }
  // Redact the entire source before selecting a line. A multiline replacement
  // would shift later line numbers or expose the middle of a credential.
  if (/-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/.test(text))
    throw new Error("Cannot slice a source with private key material.");
  const clean = scrubSecrets(text);
  const newline = /\r\n|[\r\n]/;
  const lines = clean.text.split(newline);
  if (clean.hits.length && lines.length !== text.split(newline).length)
    throw new Error("Cannot slice through multiline secret redaction.");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

// Deliberately small grammar. Match named declarations, not arbitrary words
// in a slice. Lexical matches can include comments or miss aliases.
const declaration = /^\s*(?:(?:export|default|declare|abstract|async|pub)\s+)*(?:function\s*\*\s*|(?:function|class|interface|type|enum|const|let|var|def|fn|func|struct|trait)\s+)([$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*)/u;
const identifiers = /[$\u200c\u200d\p{ID_Continue}]+/gu;

function merge(ranges) {
  const merged = [];
  for (const { file, from, to } of ranges.sort((a, b) => a.from - b.from)) {
    const prev = merged.at(-1);
    if (prev && prev.to + 1 >= from) prev.to = Math.max(to, prev.to);
    else merged.push({ file, from, to });
  }
  return merged;
}

// snapshots contains only approved, fingerprinted bytes in declared order.
// The report is safe to persist. Keep all text and identifiers transient.
export function sliceContext(slices, snapshots, budget) {
  const documents = [];
  let inputBytes = 0, selectedBytes = 0;
  const names = new Map();
  const overBudget = () => new Error("Slice text exceeds the inline budget. Narrow the review.");
  for (const [file, bytes] of snapshots) {
    inputBytes += bytes.length;
    const lines = linesOf(bytes);
    const ranges = merge(slices.filter(r => r.file === file));
    documents.push({ file, lines, ranges });
    for (const { from, to } of ranges) {
      if (to > lines.length) throw new Error("Slice outside source lines: " + file);
      for (let n = from; n <= to; n++) {
        selectedBytes += Buffer.byteLength(lines[n - 1]) + 2;
        if (selectedBytes > budget) throw overBudget();
        const name = declaration.exec(lines[n - 1])?.[1];
        if (!name) continue;
        if (!names.has(name)) names.set(name, new Set());
        names.get(name).add(file);
      }
    }
  }

  const seen = new Set();
  let references = 0;
  for (const { file, lines, ranges } of documents) {
    if (![...names.values()].some(owners => !owners.has(file) || owners.size > 1)) continue;
    for (const [i, line] of lines.entries()) {
      let match = false;
      for (const [word] of line.matchAll(identifiers)) {
        const owners = names.get(word);
        if (owners && (!owners.has(file) || owners.size > 1)) {
          seen.add(word);
          match = true;
        }
      }
      if (!match) continue;
      if (++references > 64) throw new Error("Too many slice reference lines (limit 64). Narrow the review.");
      ranges.push({ file, from: Math.max(1, i), to: Math.min(lines.length, i + 2) });
    }
  }
  const reason = !names.size ? "no-declarations" : documents.length === 1 ? "no-other-files"
    : !references ? "no-references" : seen.size < names.size ? "unmatched-declarations" : "lexical-only";
  const ranges = [], inputs = [];
  let sentBytes = 0;
  for (const document of documents) {
    const { file, lines } = document;
    if (!document.ranges.length) continue;
    const parts = ["[Partial source, " + reason + ", original line numbers]"];
    sentBytes += Buffer.byteLength(parts[0]);
    for (const range of merge(document.ranges)) {
      ranges.push(range);
      for (let n = range.from; n <= range.to; n++) {
        const line = n + "|" + lines[n - 1];
        sentBytes += 1 + Buffer.byteLength(line);
        if (sentBytes > budget) throw overBudget();
        parts.push(line);
      }
    }
    inputs.push({ file, text: parts.join("\n") });
  }
  const report = { v: 1, status: "partial", reason, ranges, references, inputBytes, sentBytes };
  return { inputs, report };
}
