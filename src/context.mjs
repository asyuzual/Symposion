// Named context blocks. We retain one set of prior fingerprints, not a transcript.
import {createHash} from "node:crypto";
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,32);
const bytes = v => Buffer.byteLength(JSON.stringify(v));
const id = x => typeof x==="string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(x);
function requireThat(ok,why="Invalid context request.") { if (!ok) throw new Error(why); }
function names(xs) {
  requireThat(Array.isArray(xs) && xs.length<=256 && xs.every(id) && new Set(xs).size===xs.length);
  return xs.slice().sort();
}
export const contextFields = {
  put:{type:"array",maxItems:256,items:{type:"object",description:"{id,value,needs?:string[]} stable named evidence or derived note"}},
  drop:{type:"array",items:{type:"string"}}, focus:{type:"array",items:{type:"string"}},
  since:{type:"string",description:"Acknowledged view, otherwise deliver snapshot."},
  max_bytes:{type:"integer",minimum:1,maximum:1048576}
};
function block(x) {
  requireThat(x && typeof x==="object" && id(x.id) && Object.hasOwn(x,"value") &&
    Object.keys(x).every(k=>["id","value","needs"].includes(k)));
  const needs=names(x.needs===undefined?[]:x.needs);
  return {id:x.id,value:x.value,...(needs.length?{needs}:{})};
}
function index(blocks) {
  return {edges:blocks.map(x=>[x.id,hash(x),x.needs??[]])};
}
// Projection order is canonical. Any view change without an exact prior basis is a snapshot.
function projection(frame,focus,scope) {
  const edges=new Map(frame.edges.map(([k,h,refs])=>[k,{h,refs}]));
  const visible=new Set(), open=new Set();
  function visit(k) {
    if(visible.has(k))return;
    requireThat(!open.has(k),"Cyclic context dependency.");
    const edge=edges.get(k);
    requireThat(edge,"Missing context dependency or focus. Read the full snapshot.");
    open.add(k);
    edge.refs.forEach(visit);
    open.delete(k);
    visible.add(k);
  }
  (focus??Array.from(edges.keys())).forEach(visit);
  const values=new Map(frame.edges.filter(([k])=>visible.has(k)).map(([k,h])=>[k,h]));
  return {values,view:hash([scope,focus,[...values]])};
}
export function advanceContext(scope,goal,q,old) {
  const {check}=q;
  requireThat(typeof goal==="string" && goal.trim() && typeof check==="string" && check.trim(),
    "Context requires a fixed goal and acceptance check.");
  requireThat(!old || old.scope===scope && goal===old.goal && check===old.check,
    "Contract changed. Use a new name and revalidate.");
  const put=q.put===undefined?[]:q.put, drop=names(q.drop===undefined?[]:q.drop);
  requireThat(Array.isArray(put) && put.length<=256);
  const write=put.length>0 || drop.length>0;
  requireThat(old || put.length>0,"No saved context.");
  if (write || q.rev!==undefined) requireThat(q.rev===old?.rev,"Context revision conflict. Read before editing.");
  const current=new Map((old?.blocks??[]).map(v=>[v.id,v]));
  const supplied=new Set(), touched=new Set(), blocked=new Set(old?.blocked??[]);
  for(const k of drop){
    requireThat(current.has(k)||blocked.has(k),"Unknown context block.");
    current.delete(k);blocked.delete(k);touched.add(k);
  }
  for (const raw of put) {
    const x=block(raw),k=x.id;
    requireThat(!supplied.has(k) && !drop.includes(k),"Duplicate context edit.");
    supplied.add(k);
    if (!current.has(k) || hash(x)!==hash(current.get(k))) touched.add(k);
    current.set(k,x);blocked.delete(k);
  }
  // A dependent may be refreshed atomically, including when its new value equals the old.
  let again=true;
  while(again){
    again=false;
    for(const [k,x] of current) if(!supplied.has(k) && x.needs?.some(n=>touched.has(n))){
      current.delete(k);blocked.add(k);touched.add(k);again=true;
    }
  }
  requireThat(current.size+blocked.size<=256,"Context exceeds 256 blocks.");
  const blocks=Array.from(current.keys()).sort().map(k=>current.get(k));
  const frame=index(blocks), stale=[...blocked].sort();
  const rev=hash([scope,goal,check,frame,stale]);
  // Check even hidden dependencies, and disallow silent loss of a required block.
  const viewScope=hash([scope,goal,check]);
  const all=projection(frame,null,viewScope);
  const focus=q.focus===undefined?null:names(q.focus);
  requireThat(focus===null||focus.length>0);
  const next=focus?projection(frame,focus,viewScope):all;
  const prior=old?.rev===rev ? old?.prior : old && index(old.blocks);
  const state={v:1,scope,goal,check,blocks,blocked:stale,rev,prior};
  requireThat(bytes(state)<=1048576,"Context too large. Split it or keep only references.");
  const visible=blocks.filter(x=>next.values.has(x.id));
  const header={goal,check,rev,view:next.view,blocked:stale};
  const full={...header,status:"snapshot",put:visible,drop:[]};
  let result=full;
  if(q.since!==undefined){
    requireThat(typeof q.since==="string" && /^[a-f0-9]{32}$/.test(q.since));
    let base;
    if(q.since===next.view) base=next;
    else if(prior && (!focus || focus.every(k=>prior.edges.some(([s])=>s===k)))) base=projection(prior,focus,viewScope);
    if(base?.view===q.since){
      const patch=visible.filter(x=>base.values.get(x.id)!==next.values.get(x.id));
      const removed=[...base.values.keys()].filter(k=>!next.values.has(k));
      const delta={...header,status:"delta",base:base.view,put:patch,drop:removed};
      if(bytes(delta)<bytes(full))result=delta;
    }
  }
  const cap=q.max_bytes===undefined?1048576:q.max_bytes;
  requireThat(Number.isSafeInteger(cap)&&cap>=1&&cap<=1048576);
  requireThat(bytes({mode:"lab",calls:0,...result})<=cap,"Context over budget. Narrow focus or raise max_bytes. No edits committed.");
  return {state,result,changed:rev!==old?.rev};
}
