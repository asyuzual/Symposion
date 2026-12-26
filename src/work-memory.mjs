// Revisioned, workspace-local task memory. No automatic external writes.
import {createHash,randomUUID} from "node:crypto";
import {snapshot} from "./local-checks.mjs";
import {compute} from "./compute.mjs";
import {invest} from "./invest.mjs";
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const text=(x,max=2048)=>typeof x==="string"&&x.trim()&&Buffer.byteLength(x)<=max;
const id=x=>text(x,64)&&/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(x);
const own=(x,k)=>Object.hasOwn(x,k);
function ok(x,msg="Invalid work memory request."){if(!x)throw Error(msg);}
function fields(x,keys){ok(x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.split(" ").includes(k)));}
function unique(xs,valid){ok(Array.isArray(xs)&&xs.length<=32&&xs.every(valid)&&new Set(xs).size===xs.length);}
function source(root,file){return createHash("sha256").update(snapshot(root,file,8*1024*1024)).digest("hex");}
function build(root,scope,goal,q){
  fields(q,"action check steps notes investment");
  ok(text(goal,4096)&&text(q.check,4096)&&Array.isArray(q.steps)&&q.steps.length&&q.steps.length<=32);
  if(q.notes!==undefined)ok(text(q.notes,4096));
  const known=new Set(),files=new Set();
  const budget=q.investment===undefined?null:invest(q.investment);
  const steps=q.steps.map(x=>{
    fields(x,"id task needs files effect expect option program");
    ok(id(x.id)&&!known.has(x.id)&&text(x.task,4096));
    const {needs=[],files:paths=[]}=x;
    unique(needs,t=>known.has(t));unique(paths,t=>text(t,512));
    if(own(x,"effect"))ok(typeof x.effect==="boolean");
    if(own(x,"option"))ok(id(x.option)&&budget?.chosen===x.option,"Investment rejected. Use a direct step or a qualified alternative.");
    if(x.effect)ok(!own(x,"expect"),"External effects need reconciliation receipts, not answer keys.");
    for(const f of paths)files.add(f);
    known.add(x.id);
    const step={id:x.id,task:x.task,needs,files:paths,effect:!!x.effect};
    if(own(x,"program")){
      ok(!step.effect&&x.program&&Array.isArray(x.program.nodes)&&x.program.nodes.every(n=>n.op!=="read"||paths.includes(n.file)),
        "Declare every local read as a source.");
      step.program=x.program;
    }
    if(own(x,"expect"))step.expected=hash(canonical(x.expect));
    return step;
  });
  ok(files.size<=16);
  return {v:1,scope,goal,check:q.check,steps,notes:q.notes??null,budget,rev:randomUUID(),epoch:0,
    files:[...files].map(f=>[f,source(root,f)]),done:[],lease:null,pending:null,events:[]};
}
function canonical(x){
  if(Array.isArray(x))return x.map(canonical);
  if(x&&typeof x==="object")return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));
  return x;
}
function changed(root,s){
  const changes=new Set();
  for(const [f,h] of s.files){
    try{if(source(root,f)!==h)changes.add(f);}catch{changes.add(f);}
  }
  const dirty=new Set();
  for(const x of s.steps)if(x.files.some(f=>changes.has(f))||x.needs.some(k=>dirty.has(k)))dirty.add(x.id);
  return {files:[...changes],steps:[...dirty]};
}
function nextStep(s){return s.steps.find(x=>!s.done.some(v=>v.id===x.id));}
function event(s,type,extra={}){s.events.push({type,...extra});s.events=s.events.slice(-64);}
function change(s){s.rev=randomUUID();}
function take(s,q,step,now){
  ok(id(q.owner)&&!s.pending&&step&&(!s.lease||s.lease.until<=now),"Work already claimed or awaiting a receipt.");
  const ttl=q.ttl_ms===undefined?300000:q.ttl_ms;
  ok(Number.isSafeInteger(ttl)&&ttl>=1000&&ttl<=3600000);
  s.lease={owner:q.owner,until:now+ttl,epoch:++s.epoch};
}
function held(s,q,now){
  ok(s.lease&&s.lease.until>now&&s.lease.epoch===q.epoch&&s.lease.owner===q.owner,"Expired or stale owner.");
}
function done(s,x,value,by,receipt){
  ok(value!==undefined&&Buffer.byteLength(JSON.stringify(value))<=32768,"Bound the result to 32 KiB.");
  if(x.expected)ok(x.expected===hash(canonical(value)),"Result fails the frozen acceptance check.");
  s.done.push({id:x.id,value,by,quality:x.expected?"matched":receipt?"receipt":"reported",...(receipt?{receipt}:{})});
  s.pending=null;s.lease=null;
}
function view(s,dirty,now){
  const step=nextStep(s);
  const state=s.pending?"unresolved":dirty.files.length?"changed":!step?"complete":
    s.lease&&s.lease.until>now?"claimed":"ready";
  const out={status:state,rev:s.rev,goal:s.goal,check:s.check,notes:s.notes,
    finished:s.done.filter(x=>!dirty.steps.includes(x.id)).map(x=>x.id),
    ...(s.budget?{investment:{decision:s.budget.decision,chosen:s.budget.chosen,meetsTarget:s.budget.meetsTarget}}:{})};
  if(s.pending)out.pending=s.pending;
  if(dirty.files.length)out.changed=dirty;
  if(state==="complete")out.results=s.done;
  if(state==="claimed")out.lease=s.lease;
  if(state==="ready"||state==="claimed"){
    out.next={id:step.id,task:step.task,effect:step.effect,...(step.program?{local:true}:{}),files:step.files,
      inputs:s.done.filter(x=>step.needs.includes(x.id))};
  }
  return out;
}
// A model is never handed prior conversations or stored expected values.
export function memoryPacket(m){
  return {goal:m.goal,check:m.check,notes:m.notes,next:m.next};
}
export function workMemory(root,scope,goal,q,previous,{now=Date.now(),readTeam}={}){
  const before=previous?.rev;
  ok(q&&typeof q.action==="string");
  let s=previous;
  if(q.action==="open"){
    ok(!s,"Existing work. Resume it or choose a different name.");
    s=build(root,scope,goal,q);
  } else {
    ok(s&&s.scope===scope,"No work in this workspace under that name.");
    ok(goal==="resume"||goal===s.goal,"The original goal is immutable.");
  }
  const dirty=changed(root,s),x=nextStep(s);
  if(q.action==="plan"){
    fields(q,"action");
    const result=view(s,dirty,now);
    result.lastRoom=s.done.at(-1)?.receipt?.room;
    result.stages=s.steps.filter(x=>!s.done.some(y=>y.id===x.id)).map(x=>({
      id:x.id,task:x.task,needs:x.needs,files:x.files,effect:x.effect,local:!!x.program,checked:!!x.expected,
      ...(x.program?{program:x.program}:{})
    }));
    return {state:s,result,write:false};
  }
  if(q.action==="resume"){
    fields(q,"action");
    // Poll only an already registered room. Never dispatch from a recovery read.
    if(s.pending?.kind==="team"&&readTeam){
      const r=readTeam(s.pending);
      if(r){
        ok(r.room===s.pending.room);
        if (dirty.files.length || r.invalid || (x.expected&&hash(canonical(r.value))!==x.expected)){
          if (!s.pending.review) {
            s.pending.review={room:r.room,seq:r.seq,reason:dirty.files.length?"evidence_changed":"rejected"};
            change(s);
          }
        } else {
          done(s,x,r.value,s.pending.guest,{room:r.room,seq:r.seq});
          change(s);
        }
      }
    }
  } else if(q.action!=="open"){
    ok(q.rev===s.rev,"Work revision conflict. Resume before continuing.");
    if(q.action==="resolve"){
      fields(q,"action rev key evidence outcome value");
      const entry=s.pending;
      ok(entry&&entry.key===q.key&&text(q.evidence,1024),"Explicit reconciliation evidence required.");
      ok(["absent","applied"].includes(q.outcome)||q.outcome==="rejected"&&entry.review);
      if(entry.kind==="team")ok(q.outcome===(entry.review?"rejected":"absent"),"Only the registered room can supply a team result.");
      if(q.outcome==="applied") done(s,x,q.value,"reconciled",{key:q.key,evidence:q.evidence});
      else {s.lease=null;s.pending=null;}
      event(s,q.outcome,{key:q.key,evidence:q.evidence});
    } else if(q.action==="refresh"){
      fields(q,"action rev");
      ok(!s.pending&&dirty.files.length,"No refreshable evidence.");
      ok(!s.steps.some(t=>t.effect&&dirty.steps.includes(t.id)&&s.done.some(z=>z.id===t.id)),
        "A completed external effect is affected. Reconcile outside this workflow. Automatic replay refused.");
      s.done=s.done.filter(v=>!dirty.steps.includes(v.id));
      s.files=s.files.map(([f,h])=>[f,dirty.files.includes(f)?source(root,f):h]);
      event(s,"invalidated",{steps:dirty.steps});
      s.notes=null;
      s.lease=null;
    } else {
      ok(!dirty.files.length&&!s.pending&&x,"Refresh evidence or reconcile pending work first.");
      switch(q.action){
        case "compute": {
          fields(q,"action rev");
          ok(x.program&&!x.effect&&(!s.lease||s.lease.until<=now),"No approved local computation.");
          const r=compute(root,x.program);
          ok(Object.entries(r.sources).every(([k,h])=>s.files.some(([name,d])=>name===k&&h===d)),
            "Source changed during local computation.");
          done(s,x,r.outputs,"local");
          break;
        }
        case "take":
          ok(!x.program,"Use compute for this step.");
          fields(q,"action rev owner ttl_ms");
          take(s,q,x,now);break;
        case "yield":
          fields(q,"action rev owner epoch notes");
          held(s,q,now);if(own(q,"notes")){ok(text(q.notes,4096));s.notes=q.notes;}
          s.lease=null;break;
        case "finish":
          fields(q,"action rev owner epoch value");
          held(s,q,now);ok(!x.effect,"Record intent before external work.");
          done(s,x,q.value,q.owner);break;
        case "intend":
          fields(q,"action rev owner epoch");
          held(s,q,now);ok(x.effect);
          s.pending={kind:"effect",step:x.id,key:hash([scope,s.goal,x.id,s.files,s.done]).slice(0,32)};
          s.lease=null;break;
        case "reserve":
          fields(q,"action rev guest room");
          ok(!x.program&&!x.effect&&text(q.guest,120)&&id(q.room)&&(!s.lease||s.lease.until<=now));
          s.pending={kind:"team",step:x.id,room:q.room,guest:q.guest,key:hash([s.rev,q.room]).slice(0,32)};
          s.lease=null;break;
        default:throw Error("Unknown work action.");
      }
    }
    change(s);
  }
  ok(Buffer.byteLength(JSON.stringify(s))<=1048576,"Work memory is full. Store artifacts separately.");
  const result=view(s,q.action==="refresh"?changed(root,s):dirty,now);
  if(result.changed)result.notes=null;
  return {state:s,result,write:s.rev!==before};
}
