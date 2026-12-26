// Explicit host receipts only. Never scan for vendor logs or count a missing turn as free.
import fs from "node:fs";
import {createInterface} from "node:readline";
import {roomUsage} from "./usage.mjs";

const valid=x=>Number.isSafeInteger(x) && x>=0;
function exact(n) {
  if (!valid(n)) throw new Error("Expected safe nonnegative token counts.");
  return n;
}
export function usageRow(raw) {
  if (raw==null) return null;
  const input=exact(raw.input),output=exact(raw.output);
  const cached=raw.cached==null ? null : exact(raw.cached);
  if (cached>input) throw new Error("Cached input exceeds input.");
  return {input,cached,output,total:exact(input+output),net:cached==null?null:input-cached+output};
}
function sum(rows) {
  const add=k=>exact(rows.reduce((v,r)=>v+r[k],0));
  return usageRow({input:add("input"),cached:rows.every(r=>r.cached!=null)?add("cached"):null,output:add("output")});
}
export function meter(store,{host,rooms=[],peers=[]}) {
  if (!Array.isArray(peers) || peers.length>64) throw new Error("Invalid peer receipts.");
  if (!Array.isArray(rooms) || rooms.length>64 || new Set(rooms).size!==rooms.length ||
      rooms.some(id=>typeof id!=="string")) throw new Error("Provide distinct room IDs.");
  let main;
  if (host?.before || host?.after) {
    const b=usageRow(host.before),a=usageRow(host.after);
    if (!a || !b || Object.keys(host).some(k=>!["before","after"].includes(k))) throw new Error("Provide both host snapshots.");
    main=usageRow({input:a.input-b.input,output:a.output-b.output,
      cached:a.cached==null || b.cached==null?null:a.cached-b.cached});
  } else main=usageRow(host);
  const seen=new Set(), rows=[];
  let missing=main?0:1;
  for (const raw of peers) {
    const peer=usageRow(raw);
    if(peer) rows.push(peer); else missing++;
  }
  for (const id of rooms) {
    const messages=store.readMessages(id,{limit:0});
    const usage=roomUsage(store,id,messages);
    missing+=usage.unpublished.length+usage.unreadableRows;
    for (const m of messages) {
      const key=m.provenance?.attemptId;
      if (!key && !m.usage) continue;
      if (key && seen.has(key)) throw new Error("Duplicate attempt in meter.");
      if (key) seen.add(key);
      const u=m.usage;
      if (!valid(u?.inputTokens) || !valid(u?.outputTokens)) {missing++;continue;}
      rows.push(usageRow({input:u.inputTokens,cached:u.cachedInputTokens,output:u.outputTokens}));
    }
  }
  const known=sum([...(main?[main]:[]),...rows]);
  return {host:main,rooms:rooms.length,measuredCalls:rows.length,children:sum(rows),
    missing,known,total:missing?null:known.total,net:missing?null:known.net};
}

// CLI only. Never emit message content, IDs or file paths. Prefer turn counters
// when the client emits both per-turn and whole-thread accounting.
export async function sessionMeter(file,turnId,budget) {
  if(budget!==undefined && (!valid(budget)||!budget)) throw new Error("Expected a positive integer token budget.");
  let count=0,last=null,peak=0,prior=0,currentId;
  function reset(){ count=0;last=null;peak=0;prior=0; }
  if (!fs.statSync(file).isFile()) throw new Error("Expected a regular usage log.");
  let latest, previous, start, event, timestamp;
  const lines=createInterface({input:fs.createReadStream(file),crlfDelay:Infinity});
  for await(const line of lines) {
    if (!/"(token_usage_record|event_msg)"/.test(line.slice(0,220))) continue;
    let row;
    try {row=JSON.parse(line);} catch {throw new Error("Incomplete log. Read again after the writer has finished.");}
    const r=row.payload;
    if (row.type==="token_usage_record" && r?.turn_token_usage && (!turnId || r.turn_id===turnId)) {
      if (currentId!==r.turn_id) {currentId=r.turn_id;reset();}
      latest=r.turn_token_usage;
      const inc=latest.input_tokens-prior;
      if(valid(inc)){
        count++;last=inc;peak=Math.max(peak,inc);
      } else { reset(); }
      prior=latest.input_tokens;
      timestamp=row.timestamp;
    } else if (row.type==="event_msg" && !turnId) {
      if (r?.type==="task_started") {start=previous;event=null;latest=null;reset();}
      if (r?.type==="token_count" && r.info?.total_token_usage) {
        previous=r.info.total_token_usage;
        if (start) event={timestamp:row.timestamp,data:previous};
      }
    }
  }
  function convert(x) {return usageRow({input:x.input_tokens,cached:x.cached_input_tokens,output:x.output_tokens});}
  if (latest) {
    const host=convert(latest);
    const history={records:count,lastInput:last,peakInput:peak,
      averageInput:count?Math.round(host.input/count):null};
    if(budget!==undefined){
      const remaining=Math.max(0,budget-host.total);
      history.budget={limit:budget,remaining,advice:!remaining?"stop":
        last===null?"unknown":last>=remaining?"checkpoint":"continue"};
    }
    return {source:"turn_token_usage",through:timestamp,host,history};
  }
  if (event && !turnId) return {source:"counter_delta",through:event.timestamp,
    host:meter(null,{host:{before:convert(start),after:convert(event.data)}}).host};
  throw new Error("No reliable usage for this turn.");
}
