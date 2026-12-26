// One ordered, workspace-local receipt journal. Research, operations and assets
// are projections of the same records, never three additive cost estimates.
import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {usageRow} from "./meter.mjs";
import {scrubSecrets} from "./store.mjs";

const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const isDigest=x=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x);
const valid=(x,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
function check(ok,message="Invalid books request.") { if(!ok) throw Error(message); }
function keys(x,list) {
  check(x && typeof x==="object" && !Array.isArray(x) && Object.keys(x).every(k=>list.split(" ").includes(k)));
}
function text(x,max=1048576){
  check(typeof x==="string"&&x.trim()&&Buffer.byteLength(x)<=max);
  return x;
}
function label(x){
  if(x==null)return null;
  check(typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,128}$/.test(x)&&!scrubSecrets(x).hits.length,
    "Expected a short, non-secret identifier.");
  return x;
}
export function contractId(goal,accept=""){
  check(typeof accept==="string");
  return digest([text(goal),accept]);
}
const research=e=>["setup","maintenance","research"].includes(e.kind);
const direct=e=>e.kind==="model"||e.kind==="baseline";
const operation=e=>!research(e)&&!direct(e);

// The looser fingerprint only finds candidates to inspect. It never selects a
// program, matches baseline receipts or establishes an acceptance contract.
function discovery(goal,accept){
  const shape=goal.normalize("NFKC").toLowerCase().trim()
    .replace(/\s+/gu," ").replace(/\p{N}+(?:[.,]\p{N}+)*/gu,"#");
  const task=/sum|count|mean|median|average|合计|求和|统计|汇总|平均/.test(shape)?"aggregate":
    /check|validat|audit|verify|校验|核对|检查|验证/.test(shape)?"validate":
    /sort|filter|extract|convert|转换|提取|排序|筛选/.test(shape)?"transform":"other";
  return {family:digest([shape,accept]),task};
}
function cost(raw){
  if(raw==null)return {usage:null,missing:1};
  // A partial meter can have known child usage alongside an unknown host.
  const missing=raw.known?raw.missing:0;
  check(valid(missing,1000000));
  const item=raw.known??raw;
  const u=Object.hasOwn(item,"inputTokens")?
    {input:item.inputTokens,cached:item.cachedInputTokens,output:item.outputTokens}:item;
  const usage=usageRow(u);
  check(valid(usage.total,1e11),"Usage exceeds the receipt limit.");
  return {usage,missing};
}
export function normalize(e){
  keys(e,"kind receipt ref source goal check name rev contract usage quality latencyMs baseline verified failed");
  check(Buffer.byteLength(JSON.stringify(e))<=2097152);
  const {kind,goal,check:accept="",latencyMs=null}=e;
  check(["model","compute","reuse","fallback","baseline","setup","maintenance","research","verify"].includes(kind));
  check(typeof accept==="string" && (latencyMs===null||valid(latencyMs,1e10)));
  const contract=label(e.contract)??contractId(goal,accept);
  if(e.contract!=null&&goal!==undefined)
    check(contract===contractId(goal,accept),"Explicit contract differs from goal and check.");
  const receipt=digest(text(e.receipt,1024));
  const name=label(e.name),rev=label(e.rev),source=label(e.source)??"manual";
  const quality=e.quality??(e.failed?"fail":e.verified?"pass":"unknown");
  check(["pass","fail","unknown"].includes(quality) &&
    [e.failed,e.verified].every(v=>v===undefined||typeof v==="boolean") &&
    (!e.failed||quality==="fail")&&(!e.verified||quality==="pass"));
  const id={kind,receipt,source,name,rev,contract,quality,latencyMs};
  if(kind==="verify"){
    check(quality!=="unknown"&&e.usage==null&&e.baseline==null);
    return {...id,ref:text(e.ref,1024),goal:goal===undefined?null:digest(text(goal))};
  }
  check(e.ref===undefined);
  const baseline=e.baseline==null?null:usageRow(e.baseline);
  check(!baseline||valid(baseline.total,1e11));
  const group=goal!==undefined?
    {...discovery(text(goal),accept),goal:digest(goal),checked:!!accept}:
    {family:contract,task:"other",goal:null,checked:true};
  return {...id,...group,...cost(e.usage),baseline};
}

const byteLimit=32*1024*1024;
function transaction(store,workspace,locked,fn){
  const root=fs.realpathSync(workspace);
  check(fs.statSync(root).isDirectory(),"Expected a workspace.");
  const scope=digest(root),folder=path.join(store.baseDir,"books"),file=path.join(folder,scope+".json");
  const run=()=>{
    const parent=fs.lstatSync(folder,{throwIfNoEntry:false});
    check(!parent||parent.isDirectory(),"Invalid books folder.");
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    let rows=[];
    if(stat){
      check(stat.isFile()&&stat.nlink===1&&stat.size<=byteLimit,"Invalid books file.");
      const {v,hash,events}=JSON.parse(fs.readFileSync(file,"utf8"));
      check(v===1&&Array.isArray(events)&&events.length<=32768&&hash===digest([scope,events]),
        "Invalid books state. Restore an intact journal.");
      rows=events;
    }
    const append=row=>{
      check(rows.length<32768,"Books capacity reached. Archive the workspace ledger.");
      rows.push({...row,at:Date.now()});
      const json=JSON.stringify({v:1,hash:digest([scope,rows]),events:rows});
      check(Buffer.byteLength(json)<=byteLimit,"Books byte limit reached.");
      if(!parent)fs.mkdirSync(folder,{mode:0o700});
      const tmp=file+"."+randomUUID();
      try{
        fs.writeFileSync(tmp,json,{flag:"wx",mode:0o600,flush:true});
        fs.renameSync(tmp,file);
      }finally{fs.rmSync(tmp,{force:true});}
    };
    return fn(rows,append);
  };
  return locked?run():store.withStoreLock(run);
}

export function record(store,root,event,{locked=false}={}){
  return recordNormalized(store,root,normalize(event),{locked});
}

export function recordNormalized(store,root,row,{locked=false}={}){
  return transaction(store,root,locked,(rows,append)=>{
    if(row.kind==="verify"){
      const id=digest(row.ref);
      const target=(isDigest(row.ref)&&rows.find(e=>e.receipt===row.ref))||rows.find(e=>e.receipt===id);
      if(row.source==="forge-observe")check(target&&direct(target),"Expected a direct model receipt.");
      check(target&&(!row.rev||row.rev===target.rev)&&
        ((direct(target)&&!target.checked&&row.goal===target.goal)||
          ((direct(target)||target.kind==="reuse")&&target.contract===row.contract)),
        "Expected a matching original receipt.");
      row={...row,ref:target.receipt};
      check(!rows.some(e=>e.ref===row.ref&&e.receipt!==row.receipt),
        "Receipt has already been assessed.");
      check(target.quality==="unknown"||target.quality===row.quality,"Conflicting quality evidence.");
    }
    const old=rows.find(e=>e.receipt===row.receipt);
    if(old){
      const {at,latencyMs,...before}=old;
      const {latencyMs:ignored,...after}=row;
      check(digest(before)===digest(after),"Conflicting books receipt.");
    }else append(row);
    return {status:old?"duplicate":"recorded",receipt:row.receipt,contract:row.contract};
  });
}

// Apply each assessment to the corresponding operation once. Keep both
// journal entries visible to auditors without charging the assessment twice.
function assessed(rows){
  const refs=new Map(rows.filter(e=>e.kind==="verify").map(e=>[e.ref,e]));
  return rows.filter(e=>e.kind!=="verify").map(e=>{
    const v=refs.get(e.receipt);
    return v?{...e,quality:v.quality,contract:v.contract,
      family:e.contract===v.contract?e.family:v.contract,name:e.name??v.name}:e;
  });
}
function summarize(rows){
  let input=0,output=0,cached=0,missing=0,latencyMs=0,verified=0,failed=0;
  for(const {usage:u,missing:n,quality,latencyMs:ms} of rows){
    if(u){
      input+=u.input;output+=u.output;
      cached=cached===null||u.cached===null?null:cached+u.cached;
    }
    missing+=n;
    latencyMs=latencyMs===null||ms===null?null:latencyMs+ms;
    if(quality==="pass")verified++;
    if(quality==="fail")failed++;
  }
  const known=usageRow({input,cached,output});
  return {count:rows.length,verified,failed,unverified:rows.length-verified-failed,missing,known,
    total:missing?null:known.total,net:missing?null:known.net,latencyMs};
}

function groupBy(rows,key){
  const groups=new Map();
  for(const e of rows){
    const k=key(e);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(e);
  }
  return groups;
}
function ledger(rows){
  const kinds=groupBy(rows,e=>e.kind);
  return {...summarize(rows),byKind:Object.fromEntries([...kinds].map(([k,v])=>[k,summarize(v)]))};
}
function min(rows,k){
  if(!rows.length||rows.some(u=>u?.[k]==null))return null;
  return Math.min(...rows.map(u=>u[k]));
}
function reference(rows){
  const models=rows.filter(e=>direct(e)&&e.quality==="pass");
  const labels=rows.filter(e=>e.kind==="setup"&&e.quality==="pass"&&e.baseline);
  const samples=[...models.map(e=>e.missing?null:e.usage),...labels.map(e=>e.baseline)];
  return {samples:models.length,declared:labels.length,total:min(samples,"total"),net:min(samples,"net")};
}
const achieved=(a,b)=>a==null||b==null?null:a&&b;
const within=(spent,base)=>spent<=Math.floor(base/10);
function horizon(investment,runs,avoided,recurring,factor){
  if(!runs||!avoided)return null;
  const gap=BigInt(avoided)-BigInt(recurring)*factor;
  if(gap<0n||(!gap&&investment))return null;
  if(!investment)return 1;
  const n=Number((BigInt(investment)*BigInt(runs)*factor+gap-1n)/gap);
  return valid(n)?n:null;
}

// Explicit run references are paired. Otherwise use the lowest observed
// verified direct cost for the exact contract, independently on each axis.
function metric(rows,base,key,marginal=false){
  const qualified=new Set();
  let investment=0,recurring=0,avoided=0,verified=0,firstBreakEven=null;
  for(const e of rows){
    if(e.kind==="setup"&&e.quality==="pass")qualified.add(e.rev);
    if(e.kind==="reuse"&&!qualified.has(e.rev))return null;
    if(marginal&&research(e))continue;
    const amount=e.usage?.[key];
    if(amount==null||e.missing)return null;
    if(research(e))investment+=amount;
    else recurring+=amount;
    if(e.kind==="reuse"&&e.quality==="pass"){
      const value=e.baseline?e.baseline[key]:base[key];
      if(value==null)return null;
      verified++;avoided+=value;
      if(!firstBreakEven&&avoided>0&&investment+recurring<=avoided)firstBreakEven=verified;
    }
  }
  if(!qualified.size)return null;
  const total=investment+recurring;
  const operating={baselinePerRun:verified?avoided/verified:base[key],recurring,avoided,
    perRun:verified?recurring/verified:null,marginalRatio:avoided?recurring/avoided:null,
    marginalPasses:avoided?within(recurring,avoided):null};
  if(marginal)return operating;
  return {...operating,investment,total,saved:avoided-total,firstBreakEven,paidBack:avoided>0&&avoided>=total,
    ratio:avoided?total/avoided:null,passes:avoided?within(total,avoided):null,
    breakEvenAt:horizon(investment,verified,avoided,recurring,1n),
    tenPercentAt:horizon(investment,verified,avoided,recurring,10n)};
}
const decision=(decision,reason)=>({decision,reason});
function assessAsset(a){
  if(a.failed||a.maintenanceFailed)return decision("pause","failed_check");
  if(!a.qualified)return decision("watch","needs_qualification");
  if(!a.verified||a.unverified)return decision("watch","needs_reference");
  if(!a.all||!a.net)return decision("watch","missing_cost_or_baseline");
  if(!a.all.avoided||!a.net.avoided||a.all.recurring>=a.all.avoided||a.net.recurring>=a.net.avoided)
    return decision("reject","no_marginal_savings");
  return decision("reuse",a.marginalMeetsTarget?"marginal_target":"positive_marginal_savings");
}
function asset(rows,base){
  const setup=rows.findLast(e=>e.kind==="setup"&&e.quality==="pass");
  const last=setup??rows.at(-1);
  const uses=rows.filter(e=>e.kind==="reuse"),verified=uses.filter(e=>e.quality==="pass").length;
  const ops=summarize(rows.filter(operation)),costs=summarize(rows.filter(research));
  const hasSetup=!!setup;
  const all=metric(rows,base,"total"),net=metric(rows,base,"net");
  // Missing historical R&D prevents a payback claim but does not erase
  // independently measured operating costs.
  const marginal={all:metric(rows,base,"total",true),net:metric(rows,base,"net",true)};
  const maintenanceFailed=rows.some(e=>e.kind==="maintenance"&&e.quality==="fail");
  const quality=!!verified&&!ops.unverified&&!ops.failed&&!maintenanceFailed;
  const a={contract:last.contract,name:last.name,source:last.source,rev:last.rev,qualified:hasSetup,runs:uses.length,
    verified,failed:ops.failed,unverified:ops.unverified,maintenanceFailed,
    investment:costs.total,recurring:ops.total,missing:ops.missing+costs.missing,
    all,net,marginal,meetsTarget:quality?achieved(all?.passes,net?.passes):false,
    marginalMeetsTarget:quality?achieved(marginal.all?.marginalPasses,marginal.net?.marginalPasses):false};
  return {...a,...assessAsset(a)};
}

function examples(rows){
  return rows.slice(-3).map(({name,source,receipt})=>({name,source,receipt}));
}
// A repeated question is a lead, not a valid direct comparator. Quote only
// the maximum combined future budget at 10%, over half the observed volume.
function prospect(rows){
  const calls=rows.filter(direct),s=summarize(calls),last=calls.at(-1)??rows.at(-1);
  const contracts=new Set(rows.map(e=>e.contract));
  const runs=Math.floor(calls.length/2);
  const budget=k=>{
    if(!runs||s.missing)return null;
    const low=min(calls.map(e=>e.usage),k);
    return low==null?null:Math.floor(low*runs/10);
  };
  const ceiling={runs,all:budget("total"),net:budget("net")};
  const sunk=summarize(rows.filter(e=>!direct(e)));
  const advise=()=>{
    if(rows.findLast(e=>e.kind==="setup")?.quality==="fail")return decision("reject","qualification_failed");
    if(calls.length<2)return decision("watch","insufficient_repeats");
    if(s.failed)return decision("watch","needs_reliable_examples");
    if(s.missing||s.net==null||sunk.net==null)return decision("watch","missing_usage");
    if(!ceiling.net)return decision("reject","no_target_budget");
    if(contracts.size>1)return decision("watch","confirm_common_contract");
    if(s.verified!==s.count)return decision("watch","needs_reference");
    if(ceiling.net<sunk.net||ceiling.all<sunk.total)return decision("watch","sunk_above_budget");
    return decision("build","verified_repeats_within_budget");
  };
  return {contract:last.contract,name:last.name,source:last.source,rev:null,count:s.count,task:last.task,
    variants:contracts.size,examples:examples(calls),verified:s.verified,failed:s.failed,
    observed:s.total,observedNet:s.net,sunk:sunk.total,sunkNet:sunk.net,ceiling,
    all:null,net:null,meetsTarget:null,marginalMeetsTarget:null,...advise()};
}
function portfolio(rows){
  const assets=[],opportunities=[],pending=new Map();
  const contracts=groupBy(rows,e=>e.contract);
  for(const entries of contracts.values()){
    const costs=entries.filter(e=>!direct(e));
    if(!costs.some(e=>e.kind==="reuse"||e.kind==="setup"&&e.quality==="pass")){
      // An assessment can attach an existing plain chat receipt to this
      // exact contract. Keep it together with later structured examples.
      const family=entries.find(e=>e.family!==e.contract)?.family??entries[0].contract;
      if(!pending.has(family))pending.set(family,[]);
      pending.get(family).push(...entries);
      continue;
    }
    const base=reference(entries);
    const revisions=groupBy(costs,e=>e.rev);
    const active=costs.findLast(e=>e.kind==="setup"&&e.quality==="pass")??costs.at(-1);
    for(const [rev,events] of revisions){
      if(!events.some(e=>e.kind==="reuse"||e.kind==="setup"&&e.quality==="pass"))continue;
      assets.push({...asset(events,base),active:rev===active.rev});
    }
    // The contract projection includes rejected work and older revisions,
    // including unassigned pre-qualification research. Never sum projections.
    const lifetime=asset(costs,base),current=asset(revisions.get(active.rev),base);
    const observed=summarize(entries.filter(direct));
    opportunities.push({...lifetime,count:observed.count,observed:observed.total,observedNet:observed.net,
      baseline:base,examples:examples(entries.filter(direct)),decision:current.decision,reason:current.reason});
  }
  // Group loose variants only when they have no established asset.
  for(const family of pending.values())opportunities.push(prospect(family));
  opportunities.sort((a,b)=>(b.observedNet??-1)-(a.observedNet??-1)||b.count-a.count);
  return {assets:assets.reverse(),opportunities};
}

// An explicit forward scenario. Never persist the quote, charge historical
// direct operations again or let the caller replace a recorded investment.
function quote(rows,q){
  keys(q,"action contract runs setup per_run maintenance risk_bp passed tested");
  const {runs,passed,tested,risk_bp:risk}=q;
  check(label(q.contract)&&valid(runs,1000000)&&runs>0&&valid(risk,10000)&&
    valid(tested,1000000)&&valid(passed,tested),"Supply a contract, runs, risk_bp, passed and tested.");
  const amount=x=>{
    if(x==null)return null;
    keys(x,"input cached output");
    return usageRow(x);
  };
  const setup=amount(q.setup),per=amount(q.per_run),maintenance=amount(q.maintenance);
  const base=reference(rows);
  const costs=rows.filter(e=>!direct(e));
  const fallbacks=Math.ceil(runs*risk/10000);
  const previous=summarize(costs);
  const history=costs.some(e=>e.kind==="reuse");
  function project(key){
    const b=base[key],s=previous[key],p=per?.[key],initial=setup?.[key],m=maintenance?.[key];
    if([b,s,p,initial,m].some(x=>x==null))return null;
    const prior=history?metric(costs,base,key):null;
    if(history&&!prior)return null;
    const direct=b*runs,recurring=p*runs+b*fallbacks,future=initial+m+recurring;
    const total=s+future,avoided=(prior?.avoided??0)+direct;
    check([avoided,total].every(x=>valid(x)),"Quote exceeds safe integer range.");
    const unrecovered=Math.max(0,s+initial+m-(prior?.avoided??0));
    return {baselinePerRun:b,sunk:s,priorAvoided:prior?.avoided??0,direct,future,futureSaved:direct-future,
      recurring,total,avoided,saved:avoided-total,
      breakEvenIn:unrecovered?horizon(unrecovered,runs,direct,recurring,1n):0,
      marginalPasses:direct>0&&within(recurring,direct),passes:avoided>0&&within(total,avoided)};
  }
  const all=project("total"),net=project("net");
  const current=portfolio(rows).assets.find(a=>a.active);
  const quality=tested>0&&passed===tested&&current?.decision!=="pause";
  const meetsTarget=quality?achieved(all?.passes,net?.passes):false;
  const marginalMeetsTarget=quality?achieved(all?.marginalPasses,net?.marginalPasses):false;
  function advise(){
    if(current?.decision==="pause")return decision("pause","failed_check");
    if(!tested)return decision("watch","needs_reference");
    if(passed!==tested)return decision("reject","quality");
    if(!all||!net)return decision("watch","missing_cost_or_baseline");
    if(all.futureSaved<=0||net.futureSaved<=0)return decision("reject","no_future_savings");
    if(current?.decision==="reuse")return decision("reuse","positive_future_savings");
    if(!meetsTarget||!marginalMeetsTarget)return decision("reject","target");
    return decision("build","forecast_within_target");
  }
  return {status:"forecast",contract:q.contract,baseline:base,previous,runs,passed,tested,risk_bp:risk,
    fallbacks,all,net,meetsTarget,marginalMeetsTarget,...advise()};
}

export function books(store,root,request={},options={}){
  const {action="report",contract,event,offset=0,limit=20}=request;
  if(action==="record"){
    keys(request,"action event");
    return record(store,root,event,options);
  }
  if(action!=="quote"){
    keys(request,"action contract offset limit");
    check(["report","opportunities","events"].includes(action)&&
      valid(offset,32768)&&valid(limit,100)&&limit>0);
  }
  check(contract===undefined||label(contract));
  const page=items=>items.slice(offset,offset+limit);
  return transaction(store,root,options.locked,rows=>{
    if(action==="events"){
      const events=rows.filter(e=>!contract||e.contract===contract).reverse();
      return {status:action,count:events.length,offset,events:page(events)};
    }
    const entries=assessed(rows).filter(e=>!contract||e.contract===contract);
    if(action==="quote")return quote(entries,request);
    const {assets,opportunities}=portfolio(entries);
    const result={status:action,offset,opportunityCount:opportunities.length,opportunities:page(opportunities)};
    if(action==="opportunities")return result;
    return {...result,research:ledger(entries.filter(research)),
      operations:ledger(entries.filter(e=>!research(e))),assetCount:assets.length,assets:page(assets)};
  });
}
