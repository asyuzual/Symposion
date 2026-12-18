// Read exported folios locally. Headers are reported metadata, not authenticated receipts.
// No model calls, workspace reads, room mutations, source text or session IDs in output.
import fs from "node:fs";
import { buildDeltaPrompt } from "../src/adapters/index.mjs";

function measure(file) {
  const raw = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const text = raw.split("\n## Discourse\n")[1] || "";
  const headers = [...text.matchAll(/^### #(\d+) `@([a-z0-9._-]+)` — `([A-Z]+)`(.*)\n_[0-9T:.Z-]+_\n/gm)];
  if (!headers.length) throw new Error("Expected a Symposion Markdown folio.");
  const messages = [];
  const last = new Map();
  const totals = new Map();
  const turns = [];
  let fullBytes = 0, compactBytes = 0;
  for (const [i, h] of headers.entries()) {
    const [, seq, from, intent, meta] = h;
    const body = text.slice(h.index+h[0].length,headers[i+1]?.index ?? text.length).trim();
    const meter = meta.match(/turn-in:(\d+) fresh \+ (\d+) cached, out:(\d+)/);
    const client = meta.match(/\((?:BLIND R1 · )?(google|anthropic|openai) · ([^·)]+)/);
    if (meter && client) {
      const key = client[1]+" / "+client[2].trim();
      const row = totals.get(key) ?? {turns:0,fresh:0,cached:0,output:0};
      row.turns++;
      row.fresh += Number(meter[1]);
      row.cached += Number(meter[2]);
      row.output += Number(meter[3]);
      totals.set(key,row);
      if (last.has(from) && !meta.includes("BLIND R1")) {
        // Hypothetical same-thread view. Historical open ledger, pins, precise
        // read receipts and hidden provider context are unavailable in Markdown.
        const options = {room:{id:"replay",mode:"debate",ledger:{}},handle:from,role:"guest",
          isResume:true,deltaMessages:messages.slice(last.get(from)).filter(x=>x.from!==from)};
        const full=buildDeltaPrompt(options);
        const compact=buildDeltaPrompt({...options,compact:true});
        const first=Buffer.byteLength(full), second=Buffer.byteLength(compact);
        fullBytes+=first;
        compactBytes+=second;
        turns.push({seq:Number(seq),client:client[1],fullBytes:first,compactBytes:second,
          retained:options.deltaMessages.every(m=>compact.includes(m.body))});
      }
      last.set(from,i+1);
    }
    messages.push({seq:Number(seq),from,intent,body,provenance:{model:client?.[2].trim()}});
  }
  return {messages:messages.length, reported:Object.fromEntries(totals), simulatedFollowups:turns,
    fullBytes,compactBytes,savedBytes:fullBytes-compactBytes};
}
const files = process.argv.slice(2);
if (!files.length) throw new Error("Pass one or more BANQUET.md paths.");
console.log(JSON.stringify(files.map(measure), null, 2));
