// Exact independent claims only. Keep original positions through batching and proof.
import {createHash} from "node:crypto";
import {checkArguments} from "./arguments.mjs";
import {scrubSecrets} from "./store.mjs";

export const baseSchema = {
  type:"object",additionalProperties:false,required:["room_id","rev"],
  properties:{room_id:{type:"string"},rev:{type:"string"}},
  description:"Verified batch receipt for 1-based indices in items. Same scope required."
};

export const itemsSchema = {
  type:"array", minItems:1, maxItems:128, items:{type:["string","integer"],minimum:1,maximum:128,maxLength:2048},
  description:"Independent Boolean claims as text or 1-based positions from base. Reuse exact host labels. Omit votes. Submit truth in original order."
};

export function itemIds(items,base) {
  if (base!==undefined) {
    checkArguments(base,baseSchema);
    if (!items?.some(x=>typeof x==="number")) throw new Error("Use base with 1-based indices in items.");
  }
  if (items === undefined) return;
  if (!Array.isArray(items) || !items.length || items.length>128 ||
      items.some(x=>typeof x==="number" ? (!base || !Number.isInteger(x) || x<1 || x>128) : typeof x!=="string" || !x.trim() || x.length>2048 || !x.isWellFormed() ||
        x.includes("\0") || scrubSecrets(x).hits.length) ||
      Buffer.byteLength(JSON.stringify(items))>65536)
    throw new Error("Expected 1–128 independent text claims without secrets, at most 64 KiB total.");
  return items.map(x=>typeof x==="number"?x:createHash("sha256").update(x).digest("hex"));
}

// A reused label never renews its own TTL by appearing in a later batch.
export function rememberItems(cache, plan, proof, ref) {
  const block=plan.adaptive?.items;
  if (!cache || !block || block.scope!==cache.scope || proof.length!==1) return;
  const p=proof[0];
  const veto = p.result!=="pass" || !!p.resolve;
  if (!veto && (!p.truth || p.truth.length!==block.ids.length)) return;
  if (!veto && cache.base?.room_id===ref.roomId && cache.base.rev===ref.rev)
    cache.baseIds=block.ids;
  for (const pos of block.pending) {
    const key=block.ids[pos];
    if (cache.wanted && !cache.wanted.has(key)) continue;
    if (veto) { cache.labels.set(key,{conflict:true}); continue; }
    const value=p.truth[pos];
    if (typeof value!=="boolean") continue;
    const existing=cache.labels.get(key);
    if (!existing) cache.labels.set(key,{value,ref});
    else if(existing.value!==value) existing.conflict=true;
  }
}

export function splitItems(items,ids,cache) {
  ids=ids.map(id=>{
    if (typeof id==="string") return id;
    const key=cache?.baseIds?.[id-1];
    const hit=cache?.labels.get(key);
    if (!hit || hit.conflict) throw new Error("Missing or stale base evidence. Send the full claims.");
    return key;
  });
  const pending=[], index=new Map(), origins=new Map();
  const positions=ids.map((key,i)=>{
    const hit=cache?.labels.get(key);
    if (hit && !hit.conflict) {
      const {ref}=hit;
      if(!origins.has(ref)) origins.set(ref,[]);
      origins.get(ref).push(i+1);
      return hit.value;
    }
    if(!index.has(key)) {
      index.set(key,pending.length);
      pending.push(i);
    }
    return index.get(key);
  });
  const sources=[...origins].map(([ref,indices])=>({...ref,indices}));
  const block={ids,positions,pending,sources,...(cache && {scope:cache.scope})};
  return {block,claims:pending.map(i=>items[i])};
}

export function itemReport(block) {
  return {total:block.ids.length, sent:block.pending.map(i=>i+1),
    reused:block.positions.filter(x=>typeof x==="boolean").length, sources:block.sources};
}

// The host grades the original request. Score only positions the peer received.
export function peerTruth(plan,truth) {
  const block=plan.adaptive?.items;
  if(!block) return truth;
  if(truth.length!==block.positions.length || block.positions.some((v,i)=>
    typeof v==="boolean" ? truth[i]!==v : truth[i]!==truth[block.pending[v]]))
    throw new Error("Provide truth for the original items in order. Use fresh for revised labels.");
  return block.pending.map(i=>truth[i]);
}

export function restoreItems(block,list,indices) {
  if (!block) return {list,indices};
  const original=block.positions.map(i=>typeof i==="boolean"?i:list[i]);
  const expanded=indices.map(group=>block.positions.flatMap((j,i)=>
    typeof j==="number" && group.includes(j+1) ? [i+1] : []));
  return {list:original,indices:expanded};
}
