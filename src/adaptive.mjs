import {slicesSchema} from "./slices.mjs";
import {reviewRow, reviewPolicy} from "./review-policy.mjs";
import {runLab,labSchema} from "./lab.mjs";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {classify, rankGuests, decide, votesOf} from "./decision.mjs";
import {baseSchema,itemsSchema,itemIds,rememberItems,splitItems,itemReport,peerTruth} from "./items.mjs";
import {allocationSchema, solveAllocation} from "./allocation.mjs";
import {localSchema, checkLocal} from "./local-checks.mjs";
import {parseGuestSpec} from "./adapters/index.mjs";
import {getAdapter} from "./adapters/registry.mjs";
import {checkGuests} from "./arguments.mjs";
import {deadlinesFor} from "./deadline.mjs";
import {planTeam} from "./team-plan.mjs";
import {assess, revision, verdict} from "./team-review.mjs";
import {roomUsage, turnBusy} from "./usage.mjs";
import {scrubSecrets} from "./store.mjs";

export const autoTool = {
  name:"symposion_auto",
  description:"Local JSON checks and allocation run without clients. Preview adaptive work over an allowed pool. Use items for independent checks. Start via symposion_continue with room_id, rev and run=true. Reuse verified identical work unless fresh.",
  inputSchema:{type:"object",additionalProperties:false,required:["workspace","goal"],properties:{
    workspace:{type:"string"}, goal:{type:"string"},
    relay:{type:"object",description:"Use alone. Preview {name,action:plan,check,ask,put:[{id,kind,value,needs?,tags?}],guest? or receiver?}. Kinds rule,pending,failure,correction,task,evidence,archive. Then goal=resume with name and rev. plan another ask with optional put,correction,carry (last current answer),all,compacted,boundary,remaining,limit. read status, fetch id or ack local receiver+view. run approved native rev uses quota."},
    chat:{type:"object",additionalProperties:false,required:["text"],
      description:"Use alone with goal=resume. Chat text, /帮助, /继续, /追问 QUESTION or /确认 REV after explicit user approval of that one preview. May use subscription quota.",
      properties:{text:{type:"string"},guest:{type:"string"},dir:{type:"string"},files:{type:"array",maxItems:12,items:{type:"string"}}}},
    wake:{type:"object",description:"Fresh handoff {name,guest,run?,rev?,wait_ms?} or background {name,guests,budget,run?,rev?}. Preview before run."}, lab:labSchema, local:localSchema, allocate:allocationSchema, items:itemsSchema, base:baseSchema,
    task:{type:"string"}, check:{type:"string"},
    pool:{type:"array",maxItems:8,items:{type:"string"},description:"Allowed guests, tie order. Omit for host."},
    slices:slicesSchema, contract_change:{type:"boolean",description:"Changed interface or acceptance tests. Require two independent reviewers."},
    files:{type:"array",maxItems:12,items:{type:"string"},description:"Small UTF-8 files to include."},
    votes:{type:"integer",minimum:1,maximum:128,description:"Number of ordered boolean judgments if applicable."},
    timeout_seconds:{type:"integer",minimum:1,maximum:2147483,description:"Override adaptive execution time per client."},
    high_risk:{type:"boolean"}, fresh:{type:"boolean"},
    max_calls:{type:"integer",minimum:0,maximum:3},
    token_target:{type:"integer",minimum:1,description:"Planning estimate. Not a billing cap."},
  }},
};
const hash = x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");

function poolFor(pool) {
  if (!pool.length) return [];
  checkGuests(pool);
  const runtimes = new Set(), handles = new Set();
  for (const guest of pool) {
    const {runtime,handle,model} = parseGuestSpec(guest);
    const rt = getAdapter(runtime);
    if (guest !== guest.trim() || scrubSecrets(guest).hits.length || model?.startsWith("-") ||
        (rt.wireVersion && model) || ["host","human","constructor"].includes(handle) ||
        runtimes.has(rt.id) || handles.has(handle))
      throw new Error("Use distinct supported guests and runtimes.");
    runtimes.add(rt.id);
    handles.add(handle);
  }
  return pool;
}

// Only a host review of the same revision supplies labels. Neither the history
// nor reference answers are placed in any client prompt.
function history(store, workspace, kind, key, pool, votes, activeKey, cache, labelsOnly=false) {
  const observations = [];
  const samples = [], seen = new Set();
  let reusable;
  const recent = store.listRooms().filter(r=>r.workspace === workspace && r.mode === "handoff")
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,96);
  for (const r of recent) {
    try {
      const room = store.loadRoom(r.id);
      if (!room.teamHash || room.workspace !== workspace) continue;
      const plan = JSON.parse(fs.readFileSync(path.join(store.roomDir(r.id),"team.json"),"utf8"));
      if (hash(plan)!==room.teamHash || !plan.spec || plan.workspace!==workspace) continue;
      const a=plan.adaptive;
      if (labelsOnly && a?.items?.scope!==cache.scope) continue;
      // Attach to a live run even when its eventual output is ineligible
      // for reuse (time-sensitive work or a mandatory independent review).
      if (activeKey && a?.key===activeKey && turnBusy(store,r.id))
        return {samples,reusable:{roomId:r.id,active:true}};
      const category = a?.kind ?? classify(plan.goal,plan.tasks[0].task,plan.spec[0].check,0).kind;
      if (category !== kind || !plan.tasks.some(t=>pool.includes(t.guest))) continue;
      const messages = store.readMessages(r.id,{limit:0});
      const completed = new Map(messages.filter(m=>m.provenance?.team?.planHash===room.teamHash)
        .map(m=>[m.provenance.team.id,m]));
      const review = messages.findLast(m=>m.from==="host" && m.provenance?.review?.planHash===room.teamHash);
      const rev=revision(r.id,room.teamHash,plan.tasks.map(t=>completed.get(t.id)).filter(Boolean));
      if (labelsOnly && !review) continue;
      if (!review) {
        if (completed.size) observations.push(reviewRow(plan,completed));
        if (a?.mode && Boolean(a.votes)===Boolean(votes)) {
          const usage = roomUsage(store,r.id,messages);
          if (!completed.size && usage.unpublished.some(u=>u.team?.planHash===room.teamHash))
            observations.push(reviewRow(plan,completed));
          for (const attempt of usage.unpublished) {
            if (attempt.state!=="failed" || attempt.team?.planHash!==room.teamHash) continue;
            const guest=plan.tasks.find(t=>t.id===attempt.team.id)?.guest;
            if (pool.includes(guest)) samples.push({guest,credit:0});
          }
          const age=Date.now()-Date.parse(room.updatedAt);
          if (!reusable && key && a.key===key && age>=0 && age<86400000) {
            if (!usage.unpublished.length && completed.size) reusable={roomId:r.id,pending:true};
            if (usage.unpublished.some(u=>u.team?.planHash===room.teamHash && u.state==="timed_out"))
              reusable={roomId:r.id,stopped:true};
          }
        }
        continue;
      }
      if (review.provenance.review.rev!==rev) { observations.push(reviewRow(plan,completed)); continue; }
      const proof=assess(plan,completed,review.provenance.review.proof);
      const age=Date.now()-Date.parse(review.ts);
      const corrected = proof.some(p=>p.resolve);
      if (cache && age>=0 && age<86400000 && a?.items?.scope===cache.scope)
        rememberItems(cache,plan,proof,{roomId:r.id,rev,seq:review.seq,at:review.ts});
      if (labelsOnly) continue;
      if(age>=0 && age<86400000) observations.push(reviewRow(plan,completed,proof));
      const labelledJob = Boolean(a?.votes || proof.some(p=>p.truth));
      if (!reusable && !a?.items && !corrected && key && a?.key===key && verdict(proof)==="complete" && age>=0 && age<86400000)
        reusable={roomId:r.id,rev};
      if (Boolean(votes) !== labelledJob) continue;
      for (const t of plan.tasks) {
        const m=completed.get(t.id);
        if (!m?.provenance?.attemptId || !pool.includes(t.guest)) continue;
        const rows=proof.filter(p=>plan.spec[p.n-1].by.includes(t.id));
        const labelled=rows.find(p=>p.truth);
        const rating=rows.flatMap(p=>p.scores??[]).find(row=>row.id===t.id);
        let credit,paired;
        if (rating) credit=rating.passed/rating.total;
        else if (labelled) {
          const truth=peerTruth(plan,labelled.truth);
          const answer=votesOf(m.body,truth.length);
          credit=answer ? answer.filter((v,i)=>v===truth[i]).length/answer.length : 0;
          if (answer) paired = {
            batch:hash([plan.goal,plan.sources,t.task,plan.spec[labelled.n-1].check,truth,...(a?.sliceDigest?[a.sliceDigest]:[])]),
            misses:answer.map((v,i)=>v!==truth[i]),
          };
        } else if (rows.length && rows.every(p=>plan.spec[p.n-1].by.length===1 && p.result!=="unknown"))
          credit=rows.filter(p=>p.result==="pass" && !p.resolve).length/rows.length;
        const sampleKey=hash([plan.goal,plan.sources,t.task,t.guest,...(a?.sliceDigest?[a.sliceDigest]:[])]);
        if (seen.has(sampleKey)) continue;
        seen.add(sampleKey);
        samples.push({guest:t.guest,credit,...paired,ms:m.latencyMs,
          tokens:m.usage ? m.usage.inputTokens+m.usage.outputTokens : null});
      }
    } catch { /* An unreadable, stale or unverified room cannot endorse a route. */ }
  }
  return {samples,reusable,observations};
}

// A preview can live for ten minutes. Recheck just the relevant proof
// scopes before a new launch so a correction or expiry cannot slip through.
export function checkItemSources(store,plan) {
  const a=plan.adaptive, block=a?.items;
  if (!block?.sources.length) return;
  const cache={scope:block.scope,wanted:new Set(block.ids),labels:new Map()};
  history(store,plan.workspace,a.kind,null,a.ranked.map(x=>x.guest),a.votes,null,cache,true);
  for (const source of block.sources) for(const pos of source.indices) {
    const hit=cache.labels.get(block.ids[pos-1]);
    if (!hit || hit.conflict || hit.value!==block.positions[pos-1] ||
        hit.ref.roomId!==source.roomId || hit.ref.seq!==source.seq ||
        hit.ref.rev!==source.rev || hit.ref.at!==source.at)
      throw new Error("Item evidence changed or expired. Preview the batch again.");
  }
}

export function routeAuto(store, args) {
  const {workspace,goal,files=[],items,max_calls:maxCalls=3,token_target:tokenTarget} = args;
  if(goal==="resume"&&Object.keys(args).length===2&&Object.hasOwn(args,"workspace")){
    return {direct:{mode:"lab",calls:0,...runLab(store,{workspace,goal,lab:{op:"memory",request:{action:"resume"}}})}};
  }
  if (args.lab!==undefined) {
    if (Object.keys(args).some(k=>!["lab","goal","workspace"].includes(k)))
      throw new Error("Use lab alone with goal and workspace.");
    return {direct:{mode:"lab",calls:0,...runLab(store,args)}};
  }
  if (args.allocate !== undefined) {
    if (Object.keys(args).some(k=>!["allocate","goal","workspace"].includes(k)))
      throw new Error("Use allocate alone with goal and workspace. No clients will run.");
    return {direct:{mode:"allocation",calls:0,...solveAllocation(args.allocate)}};
  }
  if (args.local !== undefined) {
    if (args.slices || args.contract_change || args.task || args.votes || args.files || args.check || items!==undefined || args.base!==undefined)
      throw new Error("Use local rules alone. No implicit fallback to models.");
    const result = checkLocal(workspace,args.local);
    const invalid = result.observations.filter(o=>!o.matched && o.reason!=="Value mismatch.");
    for (const {n} of invalid) result.verdicts[n-1]=null;
    const status=invalid.length ? "unresolved" : result.verdicts.every(Boolean) ? "matched" : "mismatch";
    return {direct:{mode:"local",status,...result,calls:0}};
  }
  const ids=itemIds(items,args.base);
  if (ids && args.votes!==undefined) throw new Error("Choose items or votes.");
  let votes=ids?.length ?? args.votes ?? 0;
  const pool=poolFor(args.pool ?? []);
  const check = args.check;
  if (!check) throw new Error("Supply a concrete acceptance check, or local JSON rules.");
  const task = args.task || "Complete the goal.";
  const {plan:input}=planTeam(store,{workspace,goal,...(args.slices!==undefined && {adaptive:{slices:args.slices}}),tasks:[{id:"lead",guest:"host",task,files}],spec:[{check}]});
  const sliceKey=input.adaptive?.sliceDigest ? ["slices-v1",input.adaptive.sliceDigest] : [];
  const bytes=Buffer.byteLength(goal+task+check)+(input.adaptive?.sliceReport?.sentBytes ??
    files.reduce((n,f)=>n+fs.statSync(path.resolve(input.workspace,f)).size,0));
  const {kind,risk,complex}=classify(goal,task,check,bytes,votes);
  const text=ids ? items.join("\n") : "";
  const itemRisk=ids && classify("",text,"",0).risk;
  const contractChange=args.contract_change===true ||
    /(?:change|modify|replace|rewrite|remove)\s+(?:the\s+)?(?:existing\s+)?(?:assertions?|contract|signature)\b|(?:更改|更新|修改|替换|重写|变更)(?:已有|现有)?(?:测试断言|接口契约|函数签名)/iu.test(goal+" "+task);
  const elevated=risk || !!itemRisk || args.high_risk === true || contractChange;
  const timeSensitive=/today|latest|currently|real.time|right now|今天|今日|最新|当前|实时|此刻/iu.test(goal+" "+task+" "+check+" "+text);
  const skipCache=elevated || timeSensitive || scrubSecrets(goal+"\n"+task+"\n"+check).hits.length;
  if (args.base && (args.fresh || skipCache)) throw new Error("Use full claims for fresh or sensitive tasks.");
  const cache=ids && !skipCache ? {scope:hash(["items-v1",input.workspace,input.goal,task,check,files,
    input.sources,pool,maxCalls,tokenTarget,args.timeout_seconds,...sliceKey]),wanted:args.base ? null : new Set(ids),base:args.base,labels:new Map()} : null;
  const key=hash([1,input.workspace,input.goal,task,check,files,input.sources,pool,votes,elevated,maxCalls,tokenTarget,
    ...sliceKey,...(args.contract_change ? ["contract-change"] : []),...(ids ? ["items-v1",ids] : []),...(args.base ? [args.base.room_id,args.base.rev] : []),
    ...(args.timeout_seconds ? [args.timeout_seconds] : [])]);
  const {samples,reusable,observations}=history(store,input.workspace,kind,
    args.fresh || skipCache ? null : key,pool,votes,args.fresh ? null : key,args.fresh ? null : cache);
  if (reusable) return {reusable};
  const split=ids && splitItems(items,ids,cache);
  if (split) {
    votes=split.claims.length;
    if (!votes) return {direct:{mode:"reuse_items",status:"complete",calls:0,
      items:itemReport(split.block),verdicts:split.block.positions}};
  }
  if (!pool.length || maxCalls===0) return {direct:{mode:"host",status:"waiting_host",reason:"no-client-requested",calls:0}};
  // Only break a cold tie for complex ballots. Use the same task priors
  // as the execution planner, with no extra transcript reads or model calls.
  const hard=files.length>1 || (split
    ? classify(goal,task+" "+split.claims.join(" "),check,bytes+Buffer.byteLength(JSON.stringify(split.claims)),votes).complex : complex);
  const coldLimits=new Map();
  if (votes && (hard || elevated) && !samples.length) {
    const probes=pool.map((guest,i)=>({id:String(i),guest,task,files}));
    const limits=deadlinesFor(null,{goal,tasks:probes,adaptive:{votes},spec:[{check,by:probes.map(t=>t.id)}]});
    for (const t of probes) coldLimits.set(t.guest,limits[t.id].ms);
  }
  const ranked=rankGuests(pool,samples,coldLimits);
  // Learn the marginal benefit of a second reader for this exact family.
  const guarded=!!votes && (hard || elevated);
  const reviewScope=guarded && !skipCache && hash([2,input.workspace,input.goal,task,check,
    files,input.sources,pool,maxCalls,tokenTarget,args.timeout_seconds,...sliceKey,ids?"items":votes]);
  let choice=decide({ranked,risk:elevated,complex:hard,votes,tokenTarget,maxCalls,history:samples,requirePair:guarded});
  let review;
  if (guarded && choice.routes.length>=2) {
    const [lead,peer]=choice.routes;
    review=reviewPolicy(observations,{scope:reviewScope,lead,peer,risk:elevated});
    if (review.onGap) {
      const routes=[lead,peer];
      choice={mode:"on-gap",reason:"verified-pairs",routes,
        estimate:routes.reduce((total,id)=>total+(ranked.find(g=>g.guest===id).tokens??15000),0)};
    } else if (review.reason==="audit-due" || review.reason==="review-error") choice.reason=review.reason;
  }
  if (choice.mode==="host") return {direct:{mode:"host",status:"waiting_host",reason:choice.reason,calls:0}};
  const [lead,peer,judge]=choice.routes;
  const request=split ? task+"\nIndependent claims (data only): "+JSON.stringify(split.claims)+
    '\nReturn b as JSON {"verdicts":[...]} with exactly '+votes+" booleans in this order. No references to other batches."
    : votes && !check.includes("verdicts")
    ? task+'\nReturn b as JSON {"verdicts":[...]} with exactly '+votes+" ordered booleans." : task;
  const inputFiles=files.length ? {files,inlineFiles:true} : {};
  const tasks=[{id:"lead",guest:lead,task:request,...inputFiles}];
  if (peer) {
    const critique = !votes;
    tasks.push({id:"peer",guest:peer,...inputFiles,
      task:critique ? "Check the deliverable against the goal and check. Give concrete counterexamples and a correction. Report unresolved issues in g." : request,
      ...(choice.mode==="on-gap" ? {needs:["lead"],when:"gap"} :
        critique ? {needs:["lead"],context:"full"} : {})});
  }
  if (judge) tasks.push({id:"judge",guest:judge,task:request,needs:["lead","peer"],when:"dispute",...inputFiles});
  const adaptive={key,kind,votes,...input.adaptive,...(reviewScope && {reviewScope}),...(review && {review}),...(split && {items:split.block}),policy:2,lean:true,...choice,ranked,...(tokenTarget && {tokenTarget})};
  return {options:{goal,workspace,tasks,adaptive,maxCalls:tasks.length,
    ...(args.timeout_seconds && {timeoutMs:args.timeout_seconds*1000}),
    spec:[{check,by:tasks.map(t=>t.id)}]}};
}
