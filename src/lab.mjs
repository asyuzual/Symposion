// Local, data-only methods. No executable code or model launches.
import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {isDeepStrictEqual as equal} from "node:util";
import {advanceContext,contextFields} from "./context.mjs";
import {roomUsage,turnBusy} from "./usage.mjs";
import {workMemory} from "./work-memory.mjs";
import {invest} from "./invest.mjs";
import {compute} from "./compute.mjs";
import {meter,usageRow} from "./meter.mjs";
import {books,normalize,record,recordNormalized} from "./books.mjs";
import {forge} from "./forge.mjs";
import {scrubSecrets} from "./store.mjs";
import {assess,revision} from "./team-review.mjs";

export const labSchema = {
  type:"object",required:["op"],additionalProperties:false,
  description:"Local only. books {request:{action:report|opportunities|events|quote|record,...}}, forge {request:{action:observe|inspect|run,name,...}}, memory {name,request:{action:open|resume|take|yield|finish|compute|intend|resolve|refresh,...}}, invest {request:{baseline,runs,options,sunk?,target_bp?}}, context {name,check,put?,drop?,rev?,since?,focus?,max_bytes?}, meter host+rooms, quote costs, compute once, learn on fixtures (confirm rev), run or inspect. Ask field lab.program for DAG.",
  properties:{
    op:{type:"string",enum:["books","forge","memory","invest","context","meter","quote","compute","learn","run","inspect"]},
    ...contextFields,request:{type:"object"},
    name:{type:"string"},check:{type:"string"},program:{type:"object"},
    candidates:{type:"array",maxItems:4,items:{type:"object",description:"{id,program} or {id,room_id,task_id,rev}"}},fixtures:{type:"array",minItems:2,maxItems:16,items:{type:"object",description:"{dir,expect} independent labeled workspace datasets"}},
    files:{type:"array",items:{type:"string"}},dir:{type:"string"},expect:{type:"object"},
    rev:{type:"string"},run:{type:"boolean"},cache_inputs:{type:"boolean"},
    host:{type:"object"},per_run:{type:"object"},expected_runs:{type:"integer",minimum:1},rooms:{type:"array",items:{type:"string"}},baseline:{type:"object"}
  }
};
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
function check(ok,why="Invalid lab request.") { if(!ok) throw new Error(why); }
function keys(value,list) {
  check(value && typeof value==="object" && !Array.isArray(value) &&
    Object.keys(value).every(k=>list.split(" ").includes(k)),"Invalid lab fields.");
}
function name(s) {
  check(typeof s==="string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(s),"Use a short method ID.");
  return s;
}
function folder(root,dir=".") {
  check(typeof dir==="string" && dir && !path.isAbsolute(dir) &&
    !path.win32.isAbsolute(dir) && !dir.split(/[\\/]/).includes(".."),"Invalid dataset.");
  const p=fs.realpathSync(path.resolve(root,dir));
  const rel=path.relative(root,p);
  check(!path.isAbsolute(rel) && rel!==".." && !rel.startsWith(".."+path.sep) &&
    fs.statSync(p).isDirectory(),"Dataset outside workspace.");
  return p;
}
function privateData(data) {
  check(!scrubSecrets(JSON.stringify(data)).hits.length,"Remove secrets before using the lab.");
  return data;
}
function load(file) {
  if(!fs.existsSync(file)) return null;
  const st=fs.lstatSync(file);
  check(st.isFile() && st.size<=32*1024*1024,"Invalid capability file.");
  const {value,hash}=JSON.parse(fs.readFileSync(file,"utf8"));
  check(hash===digest(value) && value.v===1,"Invalid state. Revalidate before use.");
  return value;
}
function save(file,value) {
  const parent=path.dirname(file);
  fs.mkdirSync(parent,{recursive:true,mode:0o700});
  check(fs.lstatSync(parent).isDirectory());
  const temp=file+"."+randomUUID();
  const data=JSON.stringify({value,hash:digest(value)});
  check(Buffer.byteLength(data)<=32*1024*1024,"Capability state exceeds limit.");
  try {
    fs.writeFileSync(temp,data,{flag:"wx",mode:0o600});
    fs.renameSync(temp,file);
  } finally { fs.rmSync(temp,{force:true}); }
}

// A method or relay revision and the workspace books live in separate files.
// Stage one small receipt before publishing its result. Recovery under the
// store lock can distinguish a failed publication from a failed book write.
function pending(store,root) {
  const folder=path.join(store.baseDir,"book-pending");
  if(fs.existsSync(folder))check(fs.lstatSync(folder).isDirectory());
  const scope=digest(root),file=path.join(folder,scope+".json");
  const saved=load(file),events=saved?.events??[];
  check(!saved||saved.scope===scope,"Pending receipt belongs to another workspace.");
  if(saved?.last){
    const {area,id,hash,event}=saved.last;
    check(["methods","relays"].includes(area)&&/^[a-f0-9]{64}\.json$/.test(id));
    const target=path.join(store.baseDir,area);
    if(fs.existsSync(target)){
      check(fs.lstatSync(target).isDirectory());
      if(digest(load(path.join(target,id)))===hash)events.push(event);
    }
  }
  return {file,scope,events,saved};
}
function settle(store,root,{file,events,saved}) {
  for(const event of events)recordNormalized(store,root,event,{locked:true});
  if(saved)fs.rmSync(file,{force:true});
}
function publish(store,root,file,state,result,event) {
  const queue=pending(store,root);
  if(event){
    event=normalize(event);
    const last={area:path.basename(path.dirname(file)),id:path.basename(file),hash:digest(state),event};
    save(queue.file,{v:1,scope:queue.scope,events:queue.events,last});
    queue.events.push(event);
    queue.saved=true;
  }else if(queue.saved)save(queue.file,{v:1,scope:queue.scope,events:queue.events});
  save(file,state);
  try { settle(store,root,queue); }
  catch { result.booksPending=true; } // retain the delivery even if accounting is unavailable
  return result;
}
function publishMethod(store,root,file,s,result,usage,start,repeated=false){
  const {goal,check,name,rev,baseline}=s;
  const kind=result.status==="learned"?"setup":repeated?"maintenance":"reuse";
  const quality=result.status==="paused"?"fail":result.status==="computed"?"unknown":"pass";
  const receipt="method:"+digest([rev,kind,s.runs,quality]);
  return publish(store,root,file,s,result,{receipt,goal,check,name,rev,...(kind==="setup"&&{baseline}),kind,quality,
    source:"method",usage,latencyMs:Math.round(performance.now()-start)});
}
function extract(store,c) {
  if(c.program) { keys(c,"id program");return c.program; }
  keys(c,"id room_id task_id rev");
  const room=store.loadRoom(c.room_id);
  check(room.teamHash);
  const plan=JSON.parse(fs.readFileSync(path.join(store.roomDir(c.room_id),"team.json"),"utf8"));
  check(digest(plan)===room.teamHash);
  const messages=store.readMessages(c.room_id,{limit:0}).filter(m=>m.provenance?.team?.planHash===room.teamHash);
  const ordered=plan.tasks.map(t=>messages.find(m=>m.provenance.team.id===t.id)).filter(Boolean);
  const msg=ordered.find(m=>m.provenance.team.id===c.task_id);
  check(msg && revision(c.room_id,room.teamHash,ordered)===c.rev,
    "Use an intact result revision without gaps.");
  if (msg.provenance.team.gap) {
    const review=store.readMessages(c.room_id,{limit:0}).findLast(m=>m.from==="host" &&
      m.provenance?.review?.planHash===room.teamHash)?.provenance.review;
    check(review?.rev===c.rev && assess(plan,new Map(ordered.map(m=>[m.provenance.team.id,m])),review.proof)
      .every(p=>p.result==="pass" && p.resolve),"Resolve all peer caveats before adoption.");
  }
  return JSON.parse(msg.body);
}

// Include every candidate's investment, even rejected programs. Only real
// meter readings can populate the ledger. Forecasts are scenario arithmetic.
function economics(s) {
  const {runs,verified,setup,baseline,spend,net,unpriced}=s;
  function project(base,investment,recurring) {
    if (base==null || investment==null || unpriced || recurring==null) return null;
    const total=investment+recurring, mean=runs?recurring/runs:null;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(base*runs)) return null;
    const target=f=>{
      if (mean==null || !base || mean>base*f) return null;
      if (!investment) return 1;
      if (mean===base*f) return null;
      const count=Math.max(1,Math.ceil(investment/(base*f-mean)));
      return Number.isSafeInteger(count)?count:null;
    };
    return {baselinePerRun:base,investment,recurring,total,perRun:runs?total/runs:null,
      estimatedSavings:base*runs-total,breakEvenAt:target(1),tenPercentAt:target(.1)};
  }
  return {runs,verified,unpriced,all:project(baseline?.total,setup.total,spend),
    net:project(baseline?.net,setup.net,net)};
}
function retain(result,full) {
  return Object.fromEntries(Object.entries(result.cache).filter(([k])=>{
    const value=result.values[k];
    return full ? !scrubSecrets(result.cache[k].json).hits.length :
      typeof value==="boolean" || typeof value==="number";
  }));
}
// A revision pins the user-approved contract. A CLI caller can invoke it
// directly without resending the text or exposing the source data to a host.
export function replay(store,{workspace,method,rev,dir,standalone}) {
  const root=fs.realpathSync(workspace);
  const file=path.join(store.baseDir,"methods",digest([root,name(method)])+".json");
  return store.withStoreLock(()=>{
    const s=load(file);
    check(s && s.rev===rev,"Expected a pinned method revision for this workspace.");
    return {mode:"lab",calls:0,...run(store,root,{rev,dir,...(standalone && {
      host:{input:0,cached:0,output:0}})},file,s)};
  });
}

function summary(s) {
  return {name:s.name,rev:s.rev,state:s.paused?"paused":"active",winner:s.methods[0].id,
    methods:s.methods.map(({id,tries,score})=>({id,tries,score})),
    prior:s.prior??[],economics:economics(s)};
}
function train(store,root,goal,lab,file,old) {
  const start=performance.now();
  keys(lab,"op name check candidates files fixtures cache_inputs host rooms baseline rev run");
  const {candidates,fixtures,files}=lab;
  check(Array.isArray(candidates) && candidates.length>=1 && candidates.length<=4);
  check(Array.isArray(fixtures) && fixtures.length>=2 && fixtures.length<=16);
  check(Array.isArray(files) && files.length>=1 && files.length<=8 &&
    new Set(files).size===files.length && files.every(f=>typeof f==="string" && f.length>0));
  check(new Set(candidates.map(c=>name(c.id))).size===candidates.length);
  check([lab.run,lab.cache_inputs].every(x=>x===undefined || typeof x==="boolean"));
  const feeRooms=lab.rooms??[];
  check(Array.isArray(feeRooms) && new Set(feeRooms).size===feeRooms.length);
  const rooms=[...new Set([...feeRooms,...candidates.filter(c=>!c.program).map(c=>c.room_id)])];
  const setup=meter(store,{host:lab.host,rooms});
  const baseline=usageRow(lab.baseline);
  const sets=fixtures.map(f=>{
    keys(f,"dir expect");
    check(f.expect && typeof f.expect==="object" && !Array.isArray(f.expect) && Object.keys(f.expect).length);
    return {dir:folder(root,f.dir),expect:f.expect};
  });
  check(new Set(sets.map(f=>f.dir)).size===sets.length,"Use distinct dataset directories.");
  check(sets.some(f=>!equal(f.expect,sets[0].expect)),"Supply distinct independently checked examples.");
  const methods=[],ranking=[],snapshots=new Map(),training=new Set();
  for (const c of candidates) {
    let passed=0;
    try {
      const program=privateData(extract(store,c));
      check(program.nodes.every(n=>n.op!=="read" || files.includes(n.file)));
      let cache={},cost=0;
      const datasets=new Set();
      for (const [i,f] of sets.entries()) {
        const r=compute(f.dir,program,cache);
        const inputs=Object.entries(r.sources).sort(([a],[b])=>a.localeCompare(b));
        datasets.add(digest(inputs));
        for (const [key,h] of inputs) {
          const tag=JSON.stringify([i,key]);
          check(!snapshots.has(tag) || snapshots.get(tag)===h,"Inputs changed during qualification.");
          snapshots.set(tag,h);
        }
        if (equal(r.outputs,f.expect)) passed++;
        cost+=r.computed.length;
        cache=retain(r,lab.cache_inputs);
      }
      check(datasets.size>1 && passed===sets.length);
      for(const fingerprint of datasets)training.add(fingerprint);
      const score=cost/sets.length;
      methods.push({id:c.id,program,score,tries:sets.length,cache:{}});
      ranking.push({id:c.id,passed,score,nodes:program.nodes.length});
    } catch {
      ranking.push({id:c.id,passed,rejected:true});
    }
  }
  methods.sort((a,b)=>a.score-b.score || a.program.nodes.length-b.program.nodes.length || a.id.localeCompare(b.id));
  if (!methods.length) return {status:"rejected",ranking,setup};
  const rev=digest([1,root,goal,lab.name,lab.check,methods,ranking,fixtures,files,[...snapshots],
    lab.cache_inputs===true,setup,baseline,old?.rev??null,old?.runs??0,old?.paused??false]);
  const report={rev,ranking,setup,baseline,winner:methods[0].id,fixtures:sets.length,
    replaces:old?.rev??null,cacheInputs:lab.cache_inputs===true};
  if (!lab.run) return {status:"preview",...report};
  check(lab.rev===rev,"Preview the current examples and costs before committing.");
  const state={v:1,name:lab.name,goal,check:lab.check,rev,methods,cacheInputs:lab.cache_inputs===true,
    setup,baseline,runs:0,verified:0,spend:0,net:0,unpriced:0,datasets:[...training],
    prior:old?[{rev:old.rev,investment:old.setup.total,spend:old.unpriced?null:old.spend,runs:old.runs},...(old.prior??[])].slice(0,32):[]};
  return publishMethod(store,root,file,state,{status:"learned",...report},setup,start);
}

function run(store,root,lab,file,s,withSources=false) {
  const start=performance.now();
  keys(lab,"op name check dir expect host rooms rev");
  check(!s.paused,"Method paused. Qualify a correction with independent fixtures.");
  check(lab.rev===s.rev,"Use the confirmed revision of this method.");
  const data=folder(root,lab.dir);
  const bill=meter(store,lab);
  const active=s.methods[0];
  const result=compute(data,active.program,active.cache);
  // A fixture or a repeated input still costs work, but earns no new
  // avoided call in Books. Preserve the historical per-method run counters.
  const sample=digest(Object.entries(result.sources).sort(([a],[b])=>a.localeCompare(b)));
  const repeated=(s.datasets??=[]).includes(sample);
  if(!repeated)s.datasets.push(sample);
  const verified=lab.expect!==undefined;
  if(verified) check(lab.expect && typeof lab.expect==="object" && !Array.isArray(lab.expect),"Expected a complete reference object.");
  const audit=(s.runs+1)%4===0;
  const seen=new Map(Object.entries(result.sources));
  let reason;
  if (verified && !equal(lab.expect,result.outputs)) reason="reference-mismatch";
  if (!reason && audit) {
    // Replay cold with the same source hashes, including alternative programs.
    // Agreement is a consistency check, never independent ground truth.
    for (const method of s.methods) {
      let trial;
      try { trial=compute(data,method.program); }
      catch { reason="audit-failed";break; }
      for (const [k,v] of Object.entries(trial.sources)) {
        check(!seen.has(k) || seen.get(k)===v,"Inputs changed during audit. Recheck the snapshot.");
        seen.set(k,v);
      }
      if (!equal(trial.outputs,result.outputs)) {reason="audit-disagreement";break;}
      // Estimate rework on the same input transition, using the previous
      // audit snapshot for each contender. No timing noise in the ranking.
      const misses=Object.entries(trial.cache).filter(([k,v])=>method.keys?.[k]!==v.key).length;
      if (method.keys && verified) {
        method.score=(method.score*Math.min(7,method.tries)+misses)/(Math.min(7,method.tries)+1);
        method.tries++;
      }
      method.keys=Object.fromEntries(Object.entries(trial.cache).map(([k,v])=>[k,v.key]));
      method.cache=retain(trial,s.cacheInputs);
    }
  }
  if (!audit && !reason) active.cache=retain(result,s.cacheInputs);
  if (bill.total==null) s.unpriced++;
  else s.spend+=bill.total;
  s.net=bill.net==null || s.net===null ? null : s.net+bill.net;
  if (reason) {
    s.paused=true;
    for (const m of s.methods) m.cache={};
    return publishMethod(store,root,file,s,{status:"paused",reason,rev:s.rev},bill,start,repeated);
  }
  s.runs++;
  if (verified) s.verified++;
  if (audit && verified) s.methods.sort((a,b)=>a.score-b.score);
  const outputs=privateData(result.outputs);
  return publishMethod(store,root,file,s,{status:verified?"verified":"computed",method:active.id,next:s.methods[0].id,
    outputs,computed:result.computed,reused:result.reused,audited:audit?s.methods.length:0,
    auditNodes:audit?s.methods.reduce((n,m)=>n+m.program.nodes.length,0):0,
    evidence:digest(result.sources),...(withSources&&{sources:result.sources}),economics:economics(s)},bill,start,repeated);
}

export function runLab(store,{goal,workspace,lab}) {
  check(lab && typeof lab.op==="string" && Buffer.byteLength(JSON.stringify(lab))<=1048576);
  if (lab.op==="invest") {
    keys(lab,"op request");
    return {status:"priced",...invest(lab.request)};
  }
  if (lab.op==="memory") {
    keys(lab,"op name request");
    return memoryCall(store,workspace,goal,lab.name,lab.request);
  }
  if (lab.op==="meter") {
    keys(lab,"op host rooms");
    return {status:"metered",...meter(store,lab)};
  }
  if (lab.op==="quote") {
    keys(lab,"op host rooms baseline per_run expected_runs");
    const setup=meter(store,lab),baseline=usageRow(lab.baseline),per=usageRow(lab.per_run);
    const n=lab.expected_runs;
    check(baseline && per && Number.isSafeInteger(n) && n>0 && n<=1000000);
    const forecast=economics({runs:n,verified:0,setup,baseline,spend:per.total*n,
      net:per.net===null?null:per.net*n,unpriced:0});
    return {status:"forecast",investment:setup,forecast,
      economic:forecast.all?forecast.all.estimatedSavings>0:null};
  }
  const root=fs.realpathSync(workspace);
  check(fs.statSync(root).isDirectory());
  if(lab.op==="books"||lab.op==="forge"){
    keys(lab,"op request");
    const q=lab.request;
    check(q&&typeof q==="object"&&!Array.isArray(q)&&typeof q.action==="string");
    privateData([goal,q]);
    if(lab.op==="books")return workspaceBooks(store,root,q);
    return forge(store,root,q.goal===undefined&&goal!=="resume"?{...q,goal}:q);
  }
  if (lab.op==="context") {
    keys(lab,"op name check put drop rev since focus max_bytes");
    privateData([goal,lab.check,lab.put]);
    const scope=digest([root,name(lab.name)]);
    const file=path.join(store.baseDir,"contexts",scope+".json");
    return store.withStoreLock(()=>{
      const {state,result,changed}=advanceContext(scope,goal,lab,load(file));
      if (changed) save(file,state);
      return result;
    });
  }
  if (lab.op==="compute") {
    keys(lab,"op program expect");
    const r=compute(root,lab.program);
    const status=lab.expect===undefined?"computed":equal(r.outputs,lab.expect)?"verified":"mismatch";
    return {status,outputs:privateData(r.outputs),computed:r.computed,evidence:digest(r.sources)};
  }
  check(typeof goal==="string" && goal.trim() && ((lab.op==="run" && lab.check===undefined) || (typeof lab.check==="string" && lab.check.trim())),
    "Supply a stable goal and an explicit acceptance check.");
  privateData([goal,lab.check]);
  const file=path.join(store.baseDir,"methods",digest([root,name(lab.name)])+".json");
  return store.withStoreLock(()=>{
    const s=load(file);
    if (lab.op==="learn") return train(store,root,goal,lab,file,s);
    check(s && s.goal===goal && (lab.check===undefined || s.check===lab.check),"No matching method for this workspace, goal and check.");
    if(lab.op==="inspect") {
      keys(lab,"op name check");
      return {status:"inspected",...summary(s)};
    }
    check(lab.op==="run");
    return run(store,root,lab,file,s);
  });
}

// Names are unique per workspace. No search across users, rooms or arbitrary session logs.
export function memoryCall(store,workspace,goal,job,q,internal=false){
  const root=fs.realpathSync(workspace);
  check(fs.statSync(root).isDirectory() && q && (internal||!["reserve","plan"].includes(q.action)),"Invalid memory action.");
  privateData([goal,q]);
  const folder=path.join(store.baseDir,"work",digest(root));
  return store.withStoreLock(()=>{
    if(fs.existsSync(folder))check(fs.lstatSync(folder).isDirectory(),"Invalid work folder.");
    if(job===undefined){
      check(q.action==="resume"&&Object.keys(q).length===1&&goal==="resume","Supply a work name.");
      const files=fs.existsSync(folder)?fs.readdirSync(folder).filter(x=>/^[a-f0-9]{64}\.json$/.test(x)):[];
      const jobs=files.map(f=>load(path.join(folder,f))).filter(s=>s&&s.done.length<s.steps.length)
        .map(s=>({name:s.name,goal:s.goal,finished:s.done.length,total:s.steps.length}));
      if(jobs.length!==1)return {status:jobs.length?"choose":"idle",jobs};
      job=jobs[0].name;
    }
    const scope=digest([root,name(job)]),file=path.join(folder,scope+".json");
    const old=load(file);
    const readTeam=entry=>{
      if(!store.roomExists(entry.room))return null;
      const room=store.loadRoom(entry.room);
      const plan=JSON.parse(fs.readFileSync(path.join(store.roomDir(entry.room),"team.json"),"utf8"));
      check(room.workspace===root&&room.teamHash===digest(plan)&&plan.tasks.length===1&&
        plan.tasks[0].guest===entry.guest&&plan.tasks[0].id==="next","Unexpected team plan.");
      const rows=store.readMessages(entry.room,{limit:0}).filter(r=>r.provenance?.team?.id==="next"&&
        r.provenance.team.planHash===room.teamHash&&r.provenance.attemptId);
      if(!rows.length)return null;
      const res={room:entry.room,seq:rows[0].seq};
      if(rows.length!==1||rows[0].gap||rows[0].revisions?.length)return {...res,invalid:true};
      try{return {...res,value:privateData(JSON.parse(rows[0].body))};}
      catch{return {...res,invalid:true};}
    };
    if(q.action==="resolve"&&old?.pending?.kind==="team"&&q.outcome==="absent"){
      check(!turnBusy(store,old.pending.room)&&!readTeam(old.pending),
        "Active or published team work cannot be cleared as absent. Resume it.");
    }
    const {state,result,write}=workMemory(root,scope,goal,q,old,{readTeam});
    if(write)save(file,privateData({...state,name:job}));
    return {name:job,...result};
  });
}

// A published, fresh team receipt must still belong to the authorized plan.
// A failed, missing or duplicate delivery never becomes a new launch.
export function readReceipt(store,root,row){
  const {roomId:id}=row;
  if(turnBusy(store,id))return {status:"running"};
  if(!store.roomExists(id))return {status:"unresolved",reason:"未查到派工回执。请先核实客户端状态。"};
  const room=store.loadRoom(id);
  const plan=JSON.parse(fs.readFileSync(path.join(store.roomDir(id),"team.json"),"utf8"));
  check(room.workspace===root&&room.teamHash===row.planHash&&digest(plan)===row.planHash,"派工记录已变化。");
  const messages=store.readMessages(id,{limit:0});
  const usage=roomUsage(store,id,messages);
  const rows=messages.filter(m=>m.provenance?.team?.planHash===row.planHash);
  const account=(id,quality,usage,latencyMs)=>{
    if(row.booked)return {};
    try{
      const event={kind:"model",source:"chat",goal:row.goal,name:"chat-"+row.id,
        receipt:"chat:"+id,quality,usage,latencyMs};
      row.booked=record(store,root,event,{locked:true}).receipt;
      return {};
    }catch{return {booksPending:true};}
  };
  const failed=usage.unpublished[0];
  if(!rows.length&&!usage.unreadableRows&&usage.unpublished.length===1&&
     ["failed","timed_out","paused_quota","publish_failed"].includes(failed.state)&&
     failed.attemptId&&failed.team?.planHash===row.planHash&&failed.team.id==="answer"&&
     failed.resume===false&&failed.promptBytes===row.promptBytes)
    return {status:"unresolved",reason:failed.state,...account(failed.attemptId,"fail",null)};
  const m=rows[0],p=m?.provenance;
  if(rows.length!==1||!p.attemptId||p.resumed!==false||p.team.id!=="answer"||m.revisions?.length||
    usage.unreadableRows||usage.unpublished.length)
    return {status:"unresolved",reason:usage.unpublished.map(a=>a.state).join(", ")||"未收到唯一有效回执。"};
  const attempts=fs.readFileSync(path.join(store.roomDir(id),"attempts.jsonl"),"utf8")
    .split("\n").filter(Boolean).map(JSON.parse);
  const a=attempts[0];
  check(attempts.length===1&&a.state==="started"&&a.attemptId===p.attemptId&&a.team?.planHash===row.planHash&&
    a.team.id==="answer"&&a.resume===false&&p.runtime===a.runtime&&m.from===a.handle&&p.promptBytes===row.promptBytes,
    "回执和派工不一致。");
  const receipt={seq:m.seq,attemptId:p.attemptId,model:p.model,usage:m.usage??null,promptBytes:p.promptBytes,
    digest:digest([m.body,p.team,m.seq,p.attemptId])};
  if(row.receipt&&digest(row.receipt)!==digest(receipt))throw Error("回执内容已变化。");
  row.receipt=receipt;
  return {status:p.team.gap?"review":"complete",answer:m.body,gap:p.team.gap,receipt,
    ...account(p.attemptId,p.team.gap?"fail":"unknown",m.usage??null,m.latencyMs)};
}

// A detached chat may finish after the calling host has exited. Reconcile
// only the workspace's reserved jobs, without touching any client or cursor.
export function workspaceBooks(store,root,request){
  if(!["report","opportunities","events","quote"].includes(request.action))return books(store,root,request);
  return chatTransaction(store,root,state=>{
    settle(store,root,pending(store,root));
    let unresolved=0;
    for(const row of state.history){
      if(row.route!=="model"||row.status!=="reserved"||row.booked)continue;
      try{readReceipt(store,root,row);}catch{/* untrusted or incomplete receipt */}
      if(!row.booked)unresolved++;
    }
    const result=books(store,root,request,{locked:true});
    return unresolved?{...result,unresolvedChats:unresolved}:result;
  });
}

// Keep catalog access, pinned execution and the workspace inbox serialized
// with lab.learn. The filename binds each qualified method to its workspace.
export function chatTransaction(store,root,fn) {
  const methods=path.join(store.baseDir,"methods");
  const file=path.join(store.baseDir,"chat",digest(root)+".json");
  return store.withStoreLock(()=>{
    for(const folder of [methods,path.dirname(file)])
      if(fs.existsSync(folder))check(fs.lstatSync(folder).isDirectory(),"Invalid storage folder.");
    const state=load(file)??{v:1,notes:[],nextNote:1,aliases:[],history:[],guest:"codex"};
    const before=JSON.stringify(state);
    const methodFile=id=>path.join(methods,digest([root,name(id)])+".json");
    const catalog=()=>{
      const list=[];
      for(const entry of fs.existsSync(methods)?fs.readdirSync(methods):[]){
        if(!/^[a-f0-9]{64}\.json$/.test(entry))continue;
        const p=path.join(methods,entry),m=load(p);
        if(m&&p===methodFile(m.name))list.push({name:m.name,goal:m.goal,check:m.check,rev:m.rev,paused:m.paused});
      }
      return list;
    };
    const execute=(m,dir,standalone)=>{
      const p=methodFile(m.name),active=load(p);
      check(active&&active.rev===m.rev,"Method changed. Select again.");
      return run(store,root,{rev:m.rev,dir,...(standalone&&{host:{input:0,cached:0,output:0}})},p,active,true);
    };
    const result=fn(state,catalog,execute);
    if(JSON.stringify(state)!==before)save(file,privateData(state));
    return result;
  });
}

// The relay worker reserves and publishes in two separate transactions.
// A native launch never runs under the store lock.
export function relayTransaction(store,workspace,id,fn) {
  const root=fs.realpathSync(workspace);
  check(fs.statSync(root).isDirectory(),"Expected a relay workspace.");
  const scope=digest([root,name(id)]);
  const folder=path.join(store.baseDir,"relays"),file=path.join(folder,scope+".json");
  return store.withStoreLock(()=>{
    if(fs.existsSync(folder))check(fs.lstatSync(folder).isDirectory(),"Invalid relay storage.");
    const old=load(file);
    check(!old || old.scope===scope,"Relay workspace mismatch.");
    const {state,result,event}=fn(old,scope,root);
    if(state){
      check(state.scope===scope && state.v===1 && Buffer.byteLength(JSON.stringify(state))<=4*1024*1024,
        "Invalid or oversized relay state.");
      publish(store,root,file,privateData(state),result,event);
    }
    return result;
  });
}
