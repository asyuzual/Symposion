// A preview never acknowledges delivery. Only an exact local receipt or a
// checked native result supplies a new base, bound to one workspace and name.
import {createHash, randomBytes} from "node:crypto";
import {advanceContext} from "./context.mjs";
import {relayTransaction} from "./lab.mjs";
import {prune} from "./prune.mjs";
import {rotate} from "./rotation.mjs";
import * as brief from "./brief.mjs";
import {scrubSecrets} from "./store.mjs";
import {parseGuestSpec} from "./adapters/index.mjs";
import {routeFor} from "./usage.mjs";
import {getAdapter} from "./adapters/registry.mjs";

const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const bytes=x=>Buffer.byteLength(JSON.stringify(x));
const estimate=n=>Math.ceil(n/3);
const sessionId=x=>typeof x==="string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(x);
const kinds=["rule","pending","failure","correction","task","evidence","archive"];
const fields={
  plan:"ask check put guest receiver correction all compacted boundary remaining limit carry",
  read:"", fetch:"id", ack:"receiver view", run:"",
};
function ensure(ok,why="Invalid relay request.") { if(!ok) throw Error(why); }
function keys(x,allowed) {
  ensure(x && typeof x==="object" && !Array.isArray(x) &&
    Object.keys(x).every(k=>allowed.split(" ").includes(k) && k),"Invalid relay fields.");
}
function text(x,max=8192) {
  ensure(typeof x==="string" && x.trim() && !x.includes("\0") && Buffer.byteLength(x)<=max,
    "Missing or oversized relay text.");
  ensure(!scrubSecrets(x).hits.length,"Remove secrets from the relay.");
  return x;
}
function validate(args) {
  keys(args,"workspace goal relay");
  const {workspace,goal,relay:q}=args;
  ensure(typeof workspace==="string" && workspace && q && typeof q.action==="string" &&
    Object.hasOwn(fields,q.action),"Invalid relay action.");
  keys(q,"name action rev "+fields[q.action]);
  ensure(bytes([goal,q])<=1048576,"Relay input too large.");
  text(goal); text(q.name,64);
  if(q.action!=="plan") ensure(goal==="resume","Use goal=resume.");
  if(q.receiver!==undefined) ensure(sessionId(q.receiver),"Invalid receiver.");
  ensure(!scrubSecrets(JSON.stringify(q)).hits.length,"Remove secrets from the relay.");
  return q;
}

// Reuse graph validation and transitive invalidation. Wrap the metadata in
// value so an edit to kind or tags invalidates dependents too.
function encode(b) {
  keys(b,"id kind value needs tags");
  const {id,kind,value,needs,tags}=b;
  ensure(kinds.includes(kind) && id!=="previous" && (id!=="correction" || kind==="correction"),"Invalid relay block kind.");
  text(value,1048576);
  if(tags!==undefined){
    ensure(Array.isArray(tags) && tags.length<=32);
    for(const tag of tags) text(tag,128);
  }
  return {id,value:{kind,value,...(tags?.length && {tags})},...(needs!==undefined && {needs})};
}
function decode({id,value,needs}) { return {id,...value,...(needs && {needs})}; }
function promptSize(packet,guest,session) {
  if(!guest) return bytes(packet);
  return Buffer.byteLength(brief.briefPrompt({packet,session,stamp:"0".repeat(32)}));
}
function plan(store,workspace,scope,goal,q,old) {
  const {ask,put=[],all=false,compacted=false,boundary=false,carry=false,remaining=2,limit=128000}=q;
  ensure(q.rev===old?.rev,"Relay revision conflict. Read before editing.");
  ensure(!old || old.status!=="running","Relay is running.");
  if(old && goal==="resume") goal=old.context.goal;
  ensure(goal!=="resume","Supply the initial relay goal.");
  const check=q.check===undefined ? old?.context.check : q.check;
  text(check); text(ask);
  ensure([all,compacted,boundary,carry].every(x=>typeof x==="boolean") && Array.isArray(put) && put.length<=256);
  ensure(Number.isSafeInteger(remaining) && remaining>=0 && remaining<=10000 &&
    Number.isSafeInteger(limit) && limit>0 && limit<=1e9);
  const edits=put.map(encode);
  if(q.correction!==undefined)
    edits.push(encode({id:"correction",kind:"correction",value:q.correction}));
  const {state:context}=advanceContext(scope,goal,{put:edits,check,rev:old?.context.rev},old?.context);
  ensure(!context.blocked.length,"Stale relay dependencies. Refresh in the same plan: "+context.blocked.join(", "));
  const blocks=context.blocks.map(decode);
  const corrections=blocks.filter(b=>b.kind==="correction").map(b=>b.value);
  const selected=prune(blocks,ask,all);
  // A correction can add relevant evidence, never remove a task required
  // by the ask itself. Ambiguous follow-ups therefore remain conservative.
  const keep=new Set(selected.keep);
  if(!all && corrections.length)
    for(const id of prune(blocks,[ask,...corrections].join("\n")).keep) keep.add(id);
  const hidden=selected.hidden.filter(id=>!keep.has(id));
  const visible=blocks.filter(b=>keep.has(b.id));
  const previous=old?.status==="complete"
    ? {rev:old.rev,answer:old.latest.answer,context:old.context.rev} : old?.previous;
  if(carry){
    ensure(previous && previous.context===context.rev,
      "No current answer to carry. Revalidate changed evidence before supplying it.");
    visible.push({id:"previous",kind:"evidence",value:previous.answer});
    keep.add("previous");
  }
  const index=visible.map(b=>[b.id,hash(b)]);
  const view=hash([scope,goal,check,index]);
  const full={goal,check,ask,view,put:visible,drop:[]};

  ensure(q.guest===undefined || q.receiver===undefined,"Choose a guest or a local receiver.");
  const receiver=q.receiver ? hash([scope,q.receiver]) : null;
  const guest=q.guest===undefined ? (receiver ? null : old?.guest??null) : text(q.guest,256);
  if(guest){
    ensure(/^[a-zA-Z0-9][a-zA-Z0-9_-]*(?::[a-zA-Z0-9_-]+(?::[a-zA-Z0-9][a-zA-Z0-9_.-]*)?)?$/.test(guest),
      "Use a native guest or handle:runtime:model.");
    const {runtime}=routeFor({participants:{}},parseGuestSpec(guest));
    ensure(getAdapter(runtime).kind==="native","Use a native relay guest.");
  }
  const prior=old?.receipt;
  const known=new Map(prior?.index);
  const patch={...full,base:prior?.view,
    put:visible.filter(b=>b.kind==="correction" || b.id==="previous" || known.get(b.id)!==hash(b)),
    drop:[...known.keys()].filter(id=>!keep.has(id))};
  const liveBytes=promptSize(full,guest,false),deltaBytes=promptSize(patch,guest,true);
  const same=!!prior && (guest ? guest===prior.guest && !!prior.session : receiver && receiver===prior.receiver);
  const tasks=visible.filter(b=>b.kind==="task").map(b=>b.id);
  const estimates={hasSession:!!prior,compatible:!!same && !all && deltaBytes<liveBytes,
    compacted:compacted || !!prior?.compacted,boundary:boundary || !!prior && hash(tasks)!==hash(prior.tasks),
    turns:prior?.turns??0,remaining,limit,window:prior?.window??0,cached:prior?.cached??0,cold:prior?.cold??0,fixed:prior?.cold??0,
    live:estimate(liveBytes),delta:estimate(deltaBytes),unstable:q.correction!==undefined || put.some(b=>b.kind==="correction")};
  const decision={...rotate(estimates),heuristic:true,boundary:estimates.boundary};
  const stay=decision.action==="stay";
  ensure(!stay || estimates.compatible && !estimates.compacted,"Unsafe relay resume.");
  const packet=stay ? patch : full, promptBytes=stay ? deltaBytes : liveBytes;
  ensure(estimates.live+(same?estimates.cold:0)<=limit,"Relay snapshot exceeds estimated context limit.");
  ensure(!guest || liveBytes<=100*1024,"Relay prompt too large. Narrow the ask.");
  const deadline=guest ? brief.briefDeadline(store,workspace,guest,packet) : null;
  const created=Date.now();
  const rev=hash([scope,old?.rev,context.rev,packet,guest,receiver,decision,deadline,created]);
  const state={v:1,scope,name:q.name,rev,status:"preview",created,context,index,tasks,hidden,packet,
    decision,guest,receiver,promptBytes,deadline,previous,history:old?.history??[],prior:stay?prior:null};
  return {state,result:preview(state)};
}

function summary(s) {
  const {name,status,rev,guest,decision,promptBytes,deadline}=s;
  return {mode:"relay",name,status,rev,guest,decision,promptBytes,deadline,delivery:s.packet.base?"delta":"snapshot"};
}
function preview(s) {
  const {packet,hidden,previous}=s;
  const progress=previous && {rev:previous.rev,canCarry:previous.context===s.context.rev};
  return {...summary(s),packet,hidden,calls:0,...(progress && {progress})};
}
function read(s) {
  const {previous,history}=s;
  return {...(s.status==="preview"?preview(s):summary(s)),...s.latest,history,
    ...(previous && {previous:{rev:previous.rev,answer:previous.answer,current:previous.context===s.context.rev}})};
}
function receipt(s,session=null,usage=null,answer="",compacted=false) {
  const {index,tasks,packet:{view},guest,receiver,prior,stamp}=s;
  const turn=estimate(s.promptBytes), output=usage?.outputTokens??estimate(Buffer.byteLength(answer));
  const window=(usage?.inputTokens??((prior?.window??0)+turn))+output;
  return {index,tasks,view,guest,receiver,session,stamp,compacted,turns:(prior?.turns??0)+1,
    window,cached:Math.min(window,usage?.cachedInputTokens??0),
    cold:prior?.cold??Math.max(0,(usage?.inputTokens??turn)-turn)};
}
function acknowledge(s,q) {
  ensure(!s.guest && s.receiver && q.receiver && s.receiver===hash([s.scope,q.receiver]) &&
    q.view===s.packet.view && q.rev===s.rev,"Expected this local receiver, revision and view.");
  if(s.status==="preview"){
    s.status="acknowledged";
    s.receipt=receipt(s);
    delete s.prior;
    return {state:s,result:summary(s)};
  }
  ensure(s.status==="acknowledged");
  return {result:summary(s)};
}

function attempt(s,result) {
  const {status,usage,ms,error,model,compacted}=result;
  const row={...summary(s),status,usage:usage??null,ms,model,compacted,error};
  s.status=status;
  s.history=[...s.history,row].slice(-64);
  s.latest={usage:row.usage,ms,error,model,compacted,answer:result.answer};
  if(status==="complete") delete s.previous;
  if(status==="complete" && result.session)
    s.receipt=receipt(s,result.session,usage,result.answer,compacted);
  delete s.started; delete s.prior; delete s.stamp;
  const {ask,put,check}=s.packet;
  const goal=ask==="Answer the question in the initial task."
    ? put.find(b=>b.id==="initial")?.value??ask : ask;
  const event={kind:"model",source:"relay",name:s.name,rev:s.rev,goal,check,
    receipt:"relay:"+s.rev,quality:status==="complete"?"unknown":"fail",usage:row.usage,latencyMs:ms};
  return {state:s,result:read(s),event};
}
function transaction(store,args,claim=false) {
  const q=validate(args);
  return relayTransaction(store,args.workspace,q.name,(s,scope,workspace)=>{
    const expired=s?.status==="running" && Date.now()-s.started>=s.deadline.ms+30000;
    const event=expired?attempt(s,{status:"failed",ms:null,
      error:"Missing worker receipt. Verify client status before replanning."}).event:undefined;
    if(q.action==="plan") return {...plan(store,workspace,scope,args.goal,q,s),event};
    ensure(s,"Unknown relay.");
    ensure(q.rev===undefined || q.rev===s.rev,"Relay revision conflict.");
    if(q.action==="ack") return acknowledge(s,q);
    if(q.action==="fetch"){
      const block=s.context.blocks.find(b=>b.id===q.id);
      ensure(block,"Unknown relay block.");
      return {result:{mode:"relay",status:"fetched",rev:s.rev,block:decode(block)},...(expired && {state:s,event})};
    }
    if(q.action==="run"){
      ensure(q.rev===s.rev && s.guest,"Approve one previewed guest revision.");
      if(s.status==="preview"){
        ensure(Date.now()>=s.created && Date.now()-s.created<600000,"Relay preview expired. Plan again.");
        if(!claim) return {result:null};
        s.status="running";
        s.started=Date.now();
        s.stamp=s.prior?.stamp??randomBytes(16).toString("hex");
        return {state:s,result:{...summary(s),status:"reserved",workspace,packet:s.packet,
          session:s.prior?.session??null,stamp:s.stamp,timeoutMs:s.deadline.ms}};
      }
    }
    return {result:read(s),...(expired && {state:s,event})};
  });
}

// The child claims the exact, unexpired revision after it starts. Run replays
// return a public status even if they race with a second detached worker.
export function reserve(store,args) {
  ensure(args.relay?.action==="run");
  return transaction(store,args,true);
}
export function finish(store,job,result) {
  return relayTransaction(store,job.workspace,job.name,s=>{
    ensure(s?.status==="running" && s.rev===job.rev && job.stamp===s.stamp,"Stale relay worker.");
    return attempt(s,result);
  });
}
export async function relay(store,args) {
  const result=transaction(store,args);
  return result??brief.startBrief(store,args);
}
