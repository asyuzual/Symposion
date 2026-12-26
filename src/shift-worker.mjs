import {SymposionStore} from "./store.mjs";
import {dispatchTeam} from "./team-mcp.mjs";
import {performShift} from "./shift.mjs";
import {wake} from "./wake.mjs";
import {memoryCall} from "./lab.mjs";
let sent=false;
function ready(message){
  if(sent)return;
  sent=true;
  if(process.connected) process.send(message,()=>{if(process.connected)process.disconnect();});
}
process.once("message",async({baseDir,args})=>{
  const store=new SymposionStore(baseDir);
  const {workspace,goal,wake:w}=args;
  try{
    const result=await performShift(store,args,async(m,stage,onStart)=>{
      const jobs=new Map();
      const req={workspace,goal,wake:{name:w.name,guest:stage.guest}};
      const pre=await wake(store,jobs,req,dispatchTeam);
      if(pre.status!=="preview"||pre.workRev!==m.rev)throw Error("Schedule interrupted before reservation.");
      const r=await wake(store,jobs,{...req,wake:{...req.wake,run:true,rev:pre.rev}},dispatchTeam);
      if(!r.roomId)throw Error("Unable to reserve the handoff.");
      onStart({mode:"shift",name:w.name,status:"running",roomId:r.roomId});
      const active=jobs.get(r.roomId);
      if(active)await active.done;
      const memory=memoryCall(store,workspace,goal,w.name,{action:"resume"});
      const replies=store.readMessages(r.roomId,{limit:0}).filter(x=>x.provenance?.team?.id==="next");
      const usage=replies[0]?.usage;
      const cost=replies.length===1&&Number.isSafeInteger(usage?.inputTokens)&&Number.isSafeInteger(usage?.outputTokens)
        ?usage.inputTokens+usage.outputTokens:null;
      if(memory.finished?.includes(stage.id)){
        const proof=memoryCall(store,workspace,goal,w.name,{action:"plan"},true);
        if(proof.rev!==memory.rev||proof.lastRoom!==r.roomId)throw Error("Schedule interrupted by another owner.");
      }
      return {memory,cost,room:r.roomId};
    },ready);
    ready(result);
  }catch(e){ready({error:e.message});}
});
