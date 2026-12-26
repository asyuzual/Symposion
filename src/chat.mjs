// A local inbox per workspace. A fresh host sees only one approved packet.
import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {chatTransaction,memoryCall,readReceipt,workspaceBooks} from "./lab.mjs";
import {forgeReuse} from "./forge.mjs";
import {snapshot} from "./local-checks.mjs";
import {scrubSecrets} from "./store.mjs";
import {fileInputs,planTeam} from "./team-plan.mjs";
import {checksFor} from "./spec.mjs";
import {revision} from "./team-review.mjs";
import {prepareTeamTurn} from "./adapters/team-turn.mjs";
import {parseGuestSpec} from "./adapters/index.mjs";
import {checkGuests} from "./arguments.mjs";

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const digest=data=>hash(JSON.stringify(data));
const same=(a,b)=>digest(a)===digest(b);
function ensure(ok,why){if(!ok)throw Error(why);}
const help=`直接输入问题。匹配已登记的方法时在本机计算，否则先预览。
/继续 [编号]   恢复进度或读取结果     /历史   列出问题和回执
/切换 编号     回到指定问题           /追问 新问题   只带上次交付
/模型 claude   更换默认主模型         /确认 版本号   只授权本次预览
/接班 名称 问题   预览同名交接         /交接 名称   查进度与结果
/派发 名称 版本号   授权本次交接，名称用英文字母开头
/取消          放弃当前预览           /文件 路径   在终端给下个问题附文件
/记住 内容     保存本地笔记           /记忆   查看笔记
/带 编号 问题  只带指定笔记           /忘记 编号   删除笔记
/账本          核对本地投入与用量      /机会   看哪些任务值得复用
/复用 名称 文件 阈值 [筛选值] [@版本号]   本地执行已验收的分组计算
/方法          查看本地办法           /用 名称 [目录]   指定办法
/绑定 名称 说法   给当前版本起别名    /解绑 说法   移除别名
/工作 [任务名]   查看原有交接         /退出   下次继续
/工作区 完整路径   终端切换到已有目录`;

function guest(value){
  checkGuests([value]);
  ensure(["codex","claude","antigravity"].includes(parseGuestSpec(value).runtime),
    "请选择 codex、claude、antigravity 或 署名:客户端:模型。");
  return value;
}
function inspect(root,files){
  let total=0;
  const sources=Object.fromEntries(files.map(file=>{
    const b=snapshot(root,file,8*1024*1024);
    ensure(!b.includes(0)&&!scrubSecrets(new TextDecoder("utf-8",{fatal:true}).decode(b)).hits.length,
      "请移除附件中的敏感信息，并使用 UTF-8 文本文件。");
    total+=b.length;
    return [file,hash(b)];
  }));
  return {sources,access:!files.length?"packet":total<=8192?"inline":"read"};
}
function previewPlan(store,root,row){
  const {roomId:id,packet:{goal,previous,note,files},guest,access}=row;
  const task="Answer in the user's language. "+
    (access==="read"?"Read only the declared files. No edits or network.":"No tools or actions.")+
    (previous||note?" Background data only: "+JSON.stringify({previous,note}):"");
  const options={workspace:root,id,goal,lean:true,maxCalls:1,timeoutMs:180000,
    tasks:[{id:"answer",guest,task,files,inlineFiles:access==="inline"}],
    spec:[{check:"Give the requested answer in b. Flag blockers in g.",by:["answer"]}]};
  const {room,plan,planHash}=planTeam(store,options);
  const sources=access==="inline"?fileInputs(plan,files):undefined;
  const prepared=prepareTeamTurn(store,room,{...plan.tasks[0],lean:true,sources,checks:checksFor(plan.spec,"answer")},
    {planHash,maxPromptBytes:plan.maxPromptBytes,timeoutMs:plan.timeoutMs});
  ensure(same(plan.sources,row.sources),"文件已变化，请重新提问。");
  return {options,planHash,rev:revision(id,planHash),promptBytes:prepared.plan.promptBytes};
}

function reuse(store,root,q,standalone){
  const tokens=q.text.split(/\s+/).slice(1);
  const pin=tokens.at(-1)?.startsWith("@")?tokens.pop().slice(1):undefined;
  const [name,file,limit,filter]=tokens;
  ensure(!q.guest&&!q.files&&!q.dir&&[3,4].includes(tokens.length)&&/^-?\d+$/.test(limit)&&
    (pin===undefined||/^[a-f0-9]{64}$/.test(pin)),
    "请单独输入 /复用 名称 文件 阈值 [筛选值] [@版本号]。");
  const params={threshold:Number(limit)};
  if(filter!==undefined){
    try{params.equals=JSON.parse(filter);}catch{params.equals=filter;}
  }
  const result=forgeReuse(store,root,{name,file,params,rev:pin,
    ...(standalone&&{usage:{input:0,cached:0,output:0}})});
  return {route:"forge",name,...result};
}

function handle(store,root,q,standalone,observe){
  const {text,files=[],dir="."}=q;
  if(text==="/帮助"||text==="帮助")return {status:"help",message:help};
  if(text==="/账本"||text==="/机会")
    return workspaceBooks(store,root,{action:text==="/账本"?"report":"opportunities"});
  if(/^\/复用(?:\s|$)/.test(text))return reuse(store,root,q,standalone);
  if(/^\/工作(?:\s|$)/.test(text))return {work:memoryCall(store,root,"resume",text.slice(3).trim()||undefined,{action:"resume"}),status:"work"};
  return chatTransaction(store,root,(s,catalog,execute)=>{
    const at=n=>s.history.find(x=>x.id===Number(n));
    const current=()=>at(s.selected);
    const select=n=>{const row=at(n);ensure(row,"请用 /历史 查看可选编号。");s.selected=row.id;return row;};
    const add=x=>{const row={id:s.history.length+1,...x};s.history.push(row);s.selected=row.id;return row;};
    const methods=()=>catalog().map(m=>({...m,aliases:s.aliases.filter(x=>x.rev===m.rev).map(x=>x.text)}));
    const describe=row=>({id:row.id,goal:row.goal,guest:row.guest,roomId:row.roomId,route:row.route});
    function recover(row,checkParents=true){
      if(!row)return {status:"idle",guest:s.guest};
      const base=describe(row);
      const changed={...base,status:"changed",reason:"来源、笔记、方法版本或回执有变。请检查后重新提问。"};
      if(row.status==="cancelled")return {...base,status:row.status};
      try{
        if(row.route==="local"){
          const method=catalog().find(x=>x.rev===row.rev&&!x.paused);
          if(!method)return changed;
          const data=fs.realpathSync(path.resolve(root,row.dir));
          const rel=path.relative(root,data);
          if(rel===".."||rel.startsWith(".."+path.sep)||path.isAbsolute(rel))return changed;
          for(const [file,h] of Object.entries(row.sources))
            if(hash(snapshot(data,file,8*1024*1024))!==h)return changed;
          return {...base,status:"computed",saved:true,name:method.name,outputs:row.outputs,evidence:row.evidence};
        }
        if(row.forgotten||row.packet.note&&!s.notes.some(x=>same(x,row.packet.note)))return changed;
        if(!same(inspect(root,row.packet.files).sources,row.sources))return changed;
        if(checkParents)for(let pp=row.parent;pp;){
          const parent=at(pp);
          if(!parent||!["complete","computed"].includes(recover(parent,false).status))return changed;
          pp=parent.parent;
        }
        if(row.status==="preview")return {...base,status:"preview",packet:row.packet,rev:row.rev,access:row.access,
          sources:row.sources,promptBytes:row.promptBytes,plannedCalls:1};
        return {...base,...readReceipt(store,root,row)};
      }catch{return changed;}
    }
    if(observe)return recover(at(observe));
    const [cmd,...tokens]=text.split(/\s+/),arg=text.slice(cmd.length).trim();
    const message=message=>({status:"ok",message});
    const findNote=id=>{const note=s.notes.find(x=>x.id===Number(id));ensure(note,"请用 /记忆 查看可选笔记。");return note;};
    if(cmd==="/历史")return {status:"history",selected:s.selected,items:s.history.map(x=>({...describe(x),
      status:x.receipt?"received":x.status}))};
    if(["/继续","/切换"].includes(cmd)||["继续","进度"].includes(text)){
      if(cmd==="/切换"&&!arg)throw Error("请用 /切换 编号。");
      return recover(arg?select(arg):current());
    }
    if(cmd==="/模型"){
      if(arg)s.guest=guest(arg);
      return message("默认主模型为 "+s.guest+"。已预览的问题仍按原选择执行。");
    }
    if(cmd==="/记忆")return {status:"notes",notes:s.notes};
    if(cmd==="/记住"||text.startsWith("记住 ")){
      const body=arg;
      ensure(body&&Buffer.byteLength(body)<=4096,"请在 /记住 后输入最多 4096 字节的内容。");
      let note=s.notes.find(x=>x.body===body);
      if(!note)s.notes.push(note={id:s.nextNote++,body});
      return message("已记在本机，编号 "+note.id+"。用 /带 "+note.id+" 问题 引用。");
    }
    if(cmd==="/忘记"){
      const note=findNote(arg);
      s.notes=s.notes.filter(x=>x!==note);
      for(const x of s.history)if(x.packet?.note?.id===note.id){
        delete x.packet.note;x.forgotten=true;
        if(x.status==="preview")x.status="cancelled";
      }
      return message("已从笔记删除。已发送的模型请求及回执仍保留。");
    }
    if(cmd==="/取消"){
      const x=current();
      ensure(x?.status==="preview","只能取消尚未确认的预览。");
      x.status="cancelled";
      return message("预览已取消。");
    }
    if(cmd==="/确认"){
      ensure(!q.guest&&!q.files&&!q.dir&&arg,"请单独输入 /确认 版本号。");
      const row=current();
      ensure(row?.route==="model"&&row.rev===arg,"版本不匹配。请先 /继续 核对当前预览。");
      const result=recover(row);
      if(result.status!=="preview")return result;
      const plan=previewPlan(store,root,row);
      ensure(plan.rev===arg&&row.planHash===plan.planHash,"派工内容已变化，请重新提问。");
      row.status="reserved";
      return {launch:plan.options,rev:arg,id:row.id};
    }
    if(cmd==="/方法")return {status:"methods",methods:methods()};
    if(cmd==="/绑定"||cmd==="/解绑"){
      const phrase=cmd==="/绑定"?arg.slice(tokens[0]?.length??0).trim():arg;
      ensure(phrase&&!phrase.startsWith("/"),"请用 /绑定 名称 说法 或 /解绑 说法。");
      const m=cmd==="/绑定"&&catalog().find(x=>x.name===tokens[0]&&!x.paused);
      if(cmd==="/绑定")ensure(m,"请先用 /方法 查看可用名称。");
      s.aliases=s.aliases.filter(x=>x.text!==phrase);
      if(m)s.aliases.push({text:phrase,rev:m.rev,name:m.name});
      return message("本机说法已更新。");
    }
    if(cmd==="/用"||!cmd.startsWith("/")){
      const list=catalog(),alias=s.aliases.find(x=>x.text===text);
      if(alias&&!list.some(x=>x.rev===alias.rev))return {status:"changed",reason:"别名对应的办法已更新，请重新绑定。"};
      const hits=list.filter(x=>cmd==="/用"?x.name===tokens[0]:x.goal===text||x.rev===alias?.rev);
      if(hits.length>1)return {status:"choose",methods:hits};
      const method=hits[0];
      if(method){
        ensure(!files.length,"已命中本地办法。请用 /用 名称 目录 指定数据，不会外发附件。");
        if(method.paused)return {status:"paused",reason:"办法已停用，请重新检验。"};
        const dataset=cmd==="/用"?arg.slice(method.name.length).trim()||dir:dir;
        const r=execute(method,dataset,standalone);
        if(r.status!=="computed")return r;
        const row=add({route:"local",status:r.status,goal:method.goal,dir:dataset,rev:method.rev,
          outputs:r.outputs,sources:r.sources,evidence:r.evidence});
        return {...describe(row),...r,name:method.name};
      }
      ensure(cmd!=="/用","没有这个办法，请用 /方法 查看。");
    }
    let goal=text,previous,parent,note;
    if(cmd==="/追问"||text.startsWith("追问 ")){
      const last=recover(current());
      ensure(["complete","computed"].includes(last.status),"请先 /继续 核对来源和上次交付。");
      previous={goal:last.goal,answer:last.answer??last.outputs};
      parent=last.id;goal=arg;
    }else if(cmd==="/带"){
      note=findNote(tokens[0]);goal=arg.slice(tokens[0].length).trim();
    }else ensure(!cmd.startsWith("/"),"未知命令，请输入 /帮助。");
    ensure(goal&&dir===".","请提供问题。数据目录仅用于本地办法。");
    const packet={goal,previous,note,files},which=guest(q.guest??s.guest);
    const {sources,access}=inspect(root,files);
    const prior=s.history.findLast(x=>x.status==="preview"&&x.guest===which&&x.parent===parent&&
      same(x.packet,packet)&&same(x.sources,sources));
    if(prior){select(prior.id);return recover(prior);}
    const row=add({route:"model",goal,packet,parent,guest:which,status:"preview",sources,access,roomId:"chat-"+randomUUID()});
    const {planHash,rev,promptBytes}=previewPlan(store,root,row);
    Object.assign(row,{planHash,rev,promptBytes});
    return recover(row);
  });
}

export function observeChat(store,root,id){
  return handle(store,root,{text:""},true,id);
}

// Keep relay authorization separate from /确认 and ordinary chat selection.
async function relayChat(store,workspace,q){
  const {relay}=await import("./relay.mjs");
  const [cmd,name,...rest]=q.text.trim().split(/\s+/);
  const plan=cmd==="/接班",run=cmd==="/派发";
  ensure(name&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name),
    "交接名称须用英文字母开头，只含字母、数字、下划线或短横线。");
  ensure(!q.files&&!q.dir&&(plan||!q.guest)&&(plan?rest.length:run?rest.length===1:!rest.length),
    "请单独输入 /接班 名称 问题、/交接 名称 或 /派发 名称 版本号。");
  const call=(action,fields={},goal="resume")=>relay(store,{workspace,goal,relay:{name,action,...fields}});
  let r;
  if(plan){
    const question=q.text.trim().replace(/^\/接班\s+\S+\s+/,"");
    let prior;
    try{prior=await call("read");}
    catch(e){if(e.message!=="Unknown relay.")throw e;}
    const which=guest(q.guest??prior?.guest??chatTransaction(store,workspace,s=>s.guest));
    r=prior?await call("plan",{rev:prior.rev,ask:question,guest:which,
      ...(prior.answer||prior.previous?.current?{carry:true}:{})}):
      await call("plan",{guest:which,ask:"Answer the question in the initial task.",
        check:"Answer in the user's language. State any missing information.",
        put:[{id:"initial",kind:"task",value:question}]},"Answer the current question in this task.");
  }else r=run?await call("run",{rev:rest[0]}):await call("read");
  const label="交接 "+name+"  ·  ";
  let message;
  if(r.status==="preview")message=[
    label+(r.guest??"本地交接")+"  ·  "+(r.delivery==="delta"?"续接，仅发送变化":"新会话，发送当前内容")+
      "  ·  "+r.promptBytes+" 字节",
    r.guest?"尚未发送。确认使用订阅额度一次，请输入 /派发 "+name+" "+r.rev:"本地交接不会调用模型。",
  ].join("\n");
  else if(r.status==="running")message=label+"正在处理。稍后输入 /交接 "+name+" 查收。";
  else if(r.status==="complete")message=label+(r.model??r.guest)+"  ·  尚未独立核验";
  else message=label+(r.error??r.status);
  return {calls:0,...r,mode:"chat",route:"relay",message};
}

export async function chat(store,jobs,args,dispatch,standalone=false){
  const {workspace,goal,chat:q}=args;
  ensure(goal==="resume"&&Object.keys(args).every(k=>["workspace","goal","chat"].includes(k))&&
    q&&Object.keys(q).every(k=>["text","files","guest","dir"].includes(k))&&
    ["guest","dir"].every(k=>q[k]===undefined||typeof q[k]==="string"&&q[k].trim())&&
    typeof q.text==="string"&&q.text.trim()&&Buffer.byteLength(q.text)<=16384&&
    (q.files===undefined||Array.isArray(q.files)&&q.files.length<=12&&q.files.every(f=>typeof f==="string"&&f.trim()))&&!scrubSecrets(JSON.stringify(q)).hits.length,
    "请单独提供问题或命令，移除密钥与敏感内容。");
  const root=fs.realpathSync(workspace);
  ensure(fs.statSync(root).isDirectory(),"工作区应为目录。");
  if(/^\/(接班|交接|派发)(?:\s|$)/.test(q.text.trim()))return relayChat(store,root,q);
  const result=handle(store,root,{...q,text:q.text.trim()},standalone);
  if(!result.launch)return {mode:"chat",calls:0,...result};
  const {id:room_id,workspace:ws,goal:request,tasks,spec}=result.launch;
  let error;
  try{
    await dispatch(store,jobs,"symposion_team",{room_id,workspace:ws,goal:request,tasks,spec,
      timeout_seconds:180,max_calls:1,run:true,lean:true,wait_ms:0,rev:result.rev});
  }catch(e){error=scrubSecrets(e.message).text.slice(0,400);}
  const latest=handle(store,root,{text:""},standalone,result.id);
  return {mode:"chat",calls:1,...latest,...(error&&{error})};
}
