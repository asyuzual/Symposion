import fs from "node:fs";
import {createInterface} from "node:readline";
import {chat,observeChat} from "./chat.mjs";
import {dispatchTeam} from "./team-mcp.mjs";

function tokenSummary(r){
  const measured=r.total==null?"已知 "+r.known.total+" token，缺 "+r.missing+" 份用量":r.total+" token";
  return measured+"  ·  "+(r.missing?"已知":"")+"缓存读取 "+(r.known.cached??"未知")+"，扣除缓存后 "+(r.net??"未知");
}
function forecast(o){
  if(!o.verified||o.failed||o.unverified||o.maintenanceFailed)return "";
  const point=k=>o.all?.[k]&&o.net?.[k]?Math.max(o.all[k],o.net[k]):null;
  const balance=point("breakEvenAt"),target=point("tenPercentAt");
  return [balance&&"预计第 "+balance+" 次回本",target&&"第 "+target+" 次成本降至一成以内"]
    .filter(Boolean).join("，");
}
export function booksText(x){
  const pending=x.unresolvedChats?"\n另有 "+x.unresolvedChats+" 个问题尚无有效回执。":"";
  if(x.status==="report"){
    const line=(label,r)=>label+"  "+r.count+" 条  ·  "+tokenSummary(r)+
      "  ·  通过 "+r.verified+"，失败 "+r.failed+"，待核验 "+r.unverified;
    const top=x.opportunities.find(o=>o.decision==="reuse"&&o.name&&forecast(o));
    return [line("研发",x.research),line("运行",x.operations),
      "资产  "+x.assetCount+" 个版本  ·  输入 /机会 查看建议",
      top&&top.name+"  ·  "+forecast(top)].filter(Boolean).join("\n")+pending;
  }
  const choices={build:"可试建",reuse:"可复用",watch:"继续观察",reject:"暂缓",pause:"暂停复用"};
  const tips={failed_check:"修正后重新验收",needs_qualification:"先用样本验收",
    needs_reference:"请用独立答案核验",missing_cost_or_baseline:"补齐用量和对照成本",
    no_marginal_savings:"单次运行未省下 token",qualification_failed:"样本验收未通过",
    insufficient_repeats:"重复次数不足",needs_reliable_examples:"先核对失败记录",
    missing_usage:"尚缺用量",no_target_budget:"可投入预算不足",confirm_common_contract:"先核对验收要求是否相同",
    sunk_above_budget:"已投入成本超过预算",verified_repeats_within_budget:"已有可核验的重复任务"};
  const tasks={aggregate:"汇总",validate:"核对",transform:"转换",other:"任务"};
  const rows=x.opportunities.slice(0,8).map(o=>{
    const name=o.name??(tasks[o.task]??"任务")+" "+o.contract.slice(0,8);
    const label=o.source==="chat"?"问题 #"+name.replace(/^chat-/,""):name;
    const number=o.runs==null?"模型 "+o.count+" 次":"复用 "+o.runs+" 次";
    const cmd=o.decision!=="reuse"?null:o.source==="forge"?"/复用 "+name+" 文件 阈值 [筛选值]":
      o.source==="method"?"/用 "+name+" 目录":null;
    const line=[label,choices[o.decision],number,tips[o.reason],cmd].filter(Boolean).join("  ·  ");
    const change=n=>n==null?"未知":(n<0?"多用 ":"节省 ")+Math.abs(n);
    const delta=o.verified&&o.all?.saved!=null?
      "估算"+change(o.all.saved)+" token，扣除缓存后"+change(o.net?.saved):
      o.observed!=null&&o.count?"已用 "+o.observed+" token，扣除缓存后 "+(o.observedNet??"未知"):"";
    const info=[delta,forecast(o)].filter(Boolean).join("  ·  ");
    return info?line+"\n  "+info:line;
  });
  if(x.opportunityCount>8)rows.push("其余 "+(x.opportunityCount-8)+" 项可用 lab 的 offset 分页查看。");
  return (rows.join("\n")||"当前工作区还没有可评估的复用机会。")+pending;
}
function display(x){
  const id=x.id?"#"+x.id+"  ":"";
  if(x.route==="relay"){
    if(x.status==="preview")return JSON.stringify(x.packet,null,2)+"\n"+x.message;
    if(x.status==="complete")return x.message+"\n"+x.answer;
  }
  if(x.message)return x.message;
  switch(x.status){
    case "report":
    case "opportunities":return booksText(x);
    case "idle":return "直接输入问题即可。需要模型时会先请你确认。";
    case "preview":{
      const {goal,previous,note,files}=x.packet;
      return [id+"待确认  ·  "+x.guest+"  ·  新会话，只读 1 次  ·  提示 "+x.promptBytes+" 字节",
        "问题    "+goal,note&&"笔记    "+note.body,
        previous&&"上次    "+previous.goal+"\n"+JSON.stringify(previous.answer),
        files.length?(x.access==="read"?"客户端将获得只读工具，限定读取的文件为 ":"随问题发送文件内容 ")+files.join("，"):"",
        "尚未发送。使用订阅额度请键入 /确认 "+x.rev+"，或 /取消。"].filter(Boolean).join("\n");
    }
    case "computed":return id+x.name+(x.saved?"  ·  来源未变，读取已保存结果":"  ·  本地计算")+"\n"+JSON.stringify(x.outputs,null,2);
    case "history":return x.items.map(i=>(i.id===x.selected?"● ":"  ")+i.id+"  "+i.status+"  "+i.goal).join("\n")||"暂无问题。";
    case "notes":return x.notes.map(n=>n.id+"  "+n.body).join("\n")||"暂无笔记。";
    case "work":return JSON.stringify(x.work,null,2);
    case "choose":
    case "methods":return (x.status==="choose"?"有多个匹配项。请用 /用 名称 目录 指定。\n":"")+
      (x.methods.map(m=>[m.name,m.paused?"已停用":"可用",m.goal,m.check,...(m.aliases??[])].join("  ")).join("\n")||"当前工作区还没有通过验收的方法。");
    case "complete":
    case "review":return id+x.receipt.model+"  ·  主模型回复，尚未独立核验\n"+x.answer+(x.gap?"\n待核对  "+x.gap:"");
    case "cancelled":return id+"已取消。";
    case "running":return id+"正在处理。可稍后输入 /继续 "+x.id+"，关闭终端不会中断。";
    default:return id+[x.reason,x.error,x.roomId].filter(Boolean).join("\n")||x.status;
  }
}
const safe=s=>s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,"");
const output=x=>safe(display(x))+(x.booksPending?"\n回执尚未入账，稍后请用 /账本 核对。":"");
export async function runChat(store,flags,words){
  let workspace=fs.realpathSync(flags.workspace??process.cwd());
  const jobs=new Map();
  jobs.background=true;
  const send=async(text,files,extra={})=>{
    const x=await chat(store,jobs,{workspace,goal:"resume",chat:{text,files,...extra}},dispatchTeam,true);
    console.log(flags.json?JSON.stringify(x):output(x));
    if(!words.length&&process.stdin.isTTY&&x.status==="running"&&x.id){
      const {setTimeout:pause}=await import("node:timers/promises");
      for(let i=0;i<180;i++){
        await pause(1000);
        const report=observeChat(store,workspace,x.id);
        if(report.status!=="running"){
          console.log(output(report));
          return report;
        }
      }
    }
    return x;
  };
  const files=flags.files?.split(",");
  if(words.length){
    await send(words.join(" "),files,{guest:flags.guest,dir:flags.dir});
    return 0;
  }
  if(flags.json)throw Error("请提供问题，或去掉 --json 打开会话。");
  console.log("会饮   ·   "+safe(workspace)+"\n本机保存进度。输入 /帮助 查看命令，/退出 离开。\n");
  const io=createInterface({input:process.stdin,output:process.stdout,prompt:"\n你  › "});
  let pending=files,revision;
  try{
    const initial=await send("/继续");
    revision=initial.rev;
    io.prompt();
    for await(const input of io){
      let text=input.trim();
      if(["/退出","退出"].includes(text))break;
      try{
        if(text.startsWith("/工作区 ")){
          const next=fs.realpathSync(text.slice(5).trim());
          if(!fs.statSync(next).isDirectory())throw Error("工作区应为目录。");
          workspace=next;pending=undefined;revision=undefined;
          console.log("工作区  "+safe(workspace));
          revision=(await send("/继续")).rev;
        }else if(text.startsWith("/文件 ")){
          pending=[...(pending??[]),text.slice(4).trim()];
          console.log("下一问附带 "+safe(pending.join("，"))+"。输入 /文件 清空。");
        }else if(text==="/文件"){pending=undefined;console.log("附件已清空。");}
        else if(text){
          if(text==="/确认"&&revision)text+=" "+revision;
          const question=!text.startsWith("/")||/^\/(带|追问)\s/.test(text);
          const extra=question?{guest:flags.guest,dir:flags.dir}:/^\/接班\s/.test(text)?{guest:flags.guest}:{};
          const x=await send(text,question?pending:undefined,extra);
          if(question)pending=undefined;
          revision=x.route==="model"?x.rev:undefined;
        }
      }catch(e){console.log(safe(e.message));}
      io.prompt();
    }
  }finally{io.close();}
  return 0;
}
