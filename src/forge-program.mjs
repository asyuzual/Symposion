// The entire search space is a small, finite data language. Program fields
// select fixed operators, never callbacks, file names or client commands.
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {lookup, parts, readDocument, shape, snapshot} from "./local-checks.mjs";
import {scrubSecrets} from "./store.mjs";

export const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
export function check(ok, why = "Invalid forge request.") {
  if (!ok) throw new Error(why);
}
export function clean(text) {
  return typeof text === "string" && text.isWellFormed() &&
    !text.includes("-----BEGIN ") && !scrubSecrets(text).hits.length;
}
function integer(n) {
  if (!Number.isSafeInteger(n)) throw new RangeError("Forge requires safe integer fields and intermediate results.");
  return n || 0;
}
const comparisons = {
  gt:(a,b)=>a>b, gte:(a,b)=>a>=b, lt:(a,b)=>a<b, lte:(a,b)=>a<=b, eq:(a,b)=>a===b, ne:(a,b)=>a!==b
};
const transforms = {identity:x=>x, add:(x,y)=>integer(x+y), sub:(x,y)=>integer(x-y)};
const aggregates = {
  count:xs=>xs.length,
  sum:xs=>xs.reduce((a,b)=>integer(a+b),0),
  min:xs=>xs.reduce((a,b)=>Math.min(a,b)),
  max:xs=>xs.reduce((a,b)=>Math.max(a,b)),
  range:xs=>integer(aggregates.max(xs)-aggregates.min(xs)),
  distinct:xs=>new Set(xs).size
};

export function schema(contract, params) {
  const fields = ["rows","group","value","other","filter"];
  check(shape(contract,fields,fields.slice(0,3)), "Expected rows, group and value pointers.");
  const columns = fields.filter(k=>Object.hasOwn(contract,k));
  const pointers = columns.map(k=>[k,contract[k]]);
  for (const [,pointer] of pointers) check(clean(pointer) && parts(pointer).length<=32);
  const filter = columns.includes("filter");
  const expected = filter ? ["threshold","equals"] : ["threshold"];
  check(shape(params,expected,expected), "Supply threshold and exactly the declared filter parameters.");
  integer(params.threshold);
  if (filter) check(clean(params.equals) || typeof params.equals==="boolean" || Number.isSafeInteger(params.equals),
    "Use a string, boolean or integer filter.");
  return {fields:Object.fromEntries(pointers),filterType:filter?typeof params.equals:null};
}

export function examples(root, file, spec, params) {
  const bytes = snapshot(root,file);
  const cols = Object.fromEntries(Object.entries(spec.fields).map(([k,v])=>[k,parts(v)]));
  const rows = lookup(readDocument(bytes),cols.rows);
  check(Array.isArray(rows) && rows.length<=65536, "Expected at most 65536 rows.");
  const map = new Map();
  for (const row of rows) {
    const key = lookup(row,cols.group);
    check(clean(key) && key.length<=1024, "Expected short nonsensitive string group keys.");
    const x = integer(lookup(row,cols.value));
    const y = cols.other ? integer(lookup(row,cols.other)) : null;
    if (cols.filter) {
      const field = lookup(row,cols.filter);
      check(typeof field===spec.filterType && (clean(field) || typeof field==="boolean" || Number.isSafeInteger(field)),
        "Missing or incompatible filter value.");
      if (field!==params.equals) continue;
    }
    if (!map.has(key)) map.set(key,[]);
    map.get(key).push([x,y]);
  }
  check(map.size>=1 && map.size<=1024, "Expected 1 to 1024 nonempty groups.");
  const groups = [...map.keys()].sort().map(key=>[key,map.get(key)]);
  // Renaming a file, adding ignored columns or reordering rows cannot turn a
  // training case into a new validation set.
  const dataset = hash(groups.map(([key,values])=>[key,values.slice().sort()]));
  return {groups,dataset,evidence:createHash("sha256").update(bytes).digest("hex")};
}

export function reference(expect) {
  check(shape(expect,["groups"],["groups"]) && Array.isArray(expect.groups) &&
    expect.groups.length>=1 && expect.groups.length<=1024, "Supply an independent groups reference.");
  const keys = ["key","value","n","pass"];
  let last;
  const groups = Array.from(expect.groups,g=>{
    check(shape(g,keys,keys) && clean(g.key) && (last===undefined || last<g.key) &&
      Number.isSafeInteger(g.n) && g.n>0 && g.n<=65536 && typeof g.pass==="boolean",
      "Expected ordered, distinct {key,value,n,pass} groups.");
    last=g.key;
    return {key:g.key,value:integer(g.value),n:g.n,pass:g.pass};
  });
  check(Buffer.byteLength(JSON.stringify(groups))<=65520,"Forge output exceeds 64 KiB.");
  return {groups};
}

function* formulas(spec) {
  const dual = Object.hasOwn(spec.fields,"other");
  // count is independent of arithmetic, so it has just one spelling.
  for (const aggregate of Object.keys(aggregates)) {
    for (const transform of dual && aggregate!=="count" ? ["add","sub"] : ["identity"]) {
      yield {transform,aggregate};
    }
  }
}

function summarize(groups, {transform,aggregate}) {
  return groups.map(([key,rows])=>({
    key, value:aggregates[aggregate](rows.map(([x,y])=>transforms[transform](x,y))), n:rows.length
  }));
}
function compare(totals,comparison,threshold) {
  return {groups:totals.map(g=>({...g,pass:comparisons[comparison](g.value,threshold)}))};
}
export function match(spec, data, threshold, expect) {
  const matches = [];
  for (const formula of formulas(spec)) {
    let totals;
    try {
      totals = summarize(data.groups,formula);
    } catch (error) {
      // A candidate requiring unsafe arithmetic cannot qualify.
      if (!(error instanceof RangeError)) throw error;
      continue;
    }
    for (const comparison of Object.keys(comparisons)) {
      if (isDeepStrictEqual(compare(totals,comparison,threshold),expect))
        matches.push({...formula,comparison});
    }
  }
  return matches;
}

export function execute(data, program, threshold) {
  return reference(compare(summarize(data.groups,program),program.comparison,threshold));
}
