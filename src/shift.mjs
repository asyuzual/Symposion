// One bounded, explicitly approved itinerary. Never infer a new client or retry.
import {fork} from "node:child_process";
import {createHash} from "node:crypto";
import {memoryCall} from "./lab.mjs";
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
export function prepareShift(store,{workspace,goal,wake:w}){
  assert(w&&Object.keys(w).every(k=>["name","guests","run","rev","budget"].includes(k))&&
    typeof w.name==="string"&&Array.isArray(w.guests)&&w.guests.length>=1&&w.guests.length<=6&&
    w.guests.every(g=>typeof g==="string"&&/^(?:local|claude|codex|gemini:antigravity:[a-zA-Z0-9._-]+)$/.test(g))&&
    (w.run===undefined||typeof w.run==="boolean")&&Number.isSafeInteger(w.budget)&&w.budget>=0,
    "Supply name, 1-6 named guests and a total token budget.");
  const m=memoryCall(store,workspace,goal,w.name,{action:"plan"},true);
  assert(m.status==="ready"&&m.stages.length>=w.guests.length,"Work unavailable or schedule too long.");
  const stages=m.stages.slice(0,w.guests.length).map((x,i)=>{
    assert(!x.effect&&x.local===(w.guests[i]==="local"),"Use local only for approved computation. External effects require reconciliation.");
    assert(x.checked||i===w.guests.length-1,"An intermediate result needs an independent acceptance check.");
    return {...x,guest:w.guests[i]};
  });
  assert(w.budget>0||stages.every(x=>x.local),"A zero budget permits local operations only.");
  const rev=digest([m.rev,stages,w.budget]);
  return {mode:"shift",status:"preview",calls:0,name:w.name,goal:m.goal,check:m.check,notes:m.notes,
    next:m.next,budget:w.budget,stages,rev};
}
export async function performShift(store,args,invoke,onStart=()=>{}){
  const {workspace,goal,wake:w}=args;
  const plan=prepareShift(store,args);
  assert(plan.rev===w.rev&&w.run===true,"Review the exact schedule first.");
  const read=q=>memoryCall(store,workspace,goal,w.name,q,true);
  let m=read({action:"resume"}),cost=0;
  assert(digest([m.rev,plan.stages,w.budget])===w.rev,"Schedule changed before handoff.");
  const rooms=[];
  for(const step of plan.stages){
    if(m.status!=="ready"||m.next.id!==step.id)break;
    if(step.local){
      m=read({action:"compute",rev:m.rev});
      onStart({mode:"shift",name:w.name,status:m.status==="complete"?"complete":"running"});
      continue;
    }
    if(cost>=w.budget)break;
    const result=await invoke(m,step,onStart);
    rooms.push(result.room);
    m=result.memory;
    if(!m.finished?.includes(step.id))break;
    if(!Number.isSafeInteger(result.cost)||result.cost<0){cost=null;break;}
    cost+=result.cost;
  }
  return {mode:"shift",name:w.name,status:m.status,cost,rooms};
}
export async function startShift(store,args){
  const plan=prepareShift(store,args);
  if(!args.wake.run)return plan;
  assert(args.wake.rev===plan.rev,"Stale schedule. Preview before dispatch.");
  const worker=fork(new URL("./shift-worker.mjs",import.meta.url),[],{
    execArgv:[],detached:true,stdio:["ignore","ignore","ignore","ipc"]});
  const ready=Promise.withResolvers();
  worker.once("message",m=>m.error?ready.reject(Error(m.error)):ready.resolve(m));
  worker.once("error",ready.reject);
  worker.once("exit",()=>ready.reject(Error("Schedule exited before acknowledgement. Resume to check.")));
  worker.send({baseDir:store.baseDir,args});
  try{return await ready.promise;}
  finally{if(worker.connected)worker.disconnect();worker.unref();}
}
