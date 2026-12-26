// Induce a deterministic grouped comparison from labeled workspace examples.
// Persist only a finite program, hashes and support counts, never row values.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual as equal} from "node:util";
import {shape} from "./local-checks.mjs";
import {books,contractId,record} from "./books.mjs";
import {check,clean,examples,execute,hash,match,reference,schema} from "./forge-program.mjs";

const zero = {input:0,cached:0,output:0};
const version = "group-compare-v1";
function load(file,scope) {
  if (!fs.existsSync(file)) return null;
  const st = fs.lstatSync(file);
  check(st.isFile() && st.nlink===1 && st.size<=1024*1024, "Invalid forge file.");
  const {state,digest} = JSON.parse(fs.readFileSync(file,"utf8"));
  check(state?.scope===scope && state.version===version && digest===hash(state),
    "Invalid forge state. Qualify under a new name.");
  return state;
}
function save(file,state) {
  const temp = file+"."+randomUUID();
  const data = JSON.stringify({state,digest:hash(state)});
  check(Buffer.byteLength(data)<=1024*1024, "Forge state exceeds 1 MiB.");
  try {
    fs.writeFileSync(temp,data,{mode:0o600,flag:"wx",flush:true});
    fs.renameSync(temp,file);
  } finally {fs.rmSync(temp,{force:true});}
}
function validate(q) {
  const common = ["action","name","goal","check","file","contract","params"];
  const inputs = [...common,"receipt","usage","expect"];
  const required = q?.action==="run" ? [...common,"rev"] : [...common,"expect","receipt"];
  if (q?.action==="inspect") {
    check(shape(q,["action","name","goal"],["action","name"]));
  } else {
    check(["run","observe"].includes(q?.action));
    check(shape(q,q.action==="run" ? [...inputs,"rev"] : [...inputs,"observed","ref","research"],required));
    check([q.goal,q.check].every(s=>clean(s) && s.trim() && s.length<=4096),
      "Supply a stable goal and acceptance check.");
    if (q.receipt!==undefined) check(clean(q.receipt) && q.receipt.trim() && q.receipt.length<=256);
    if (q.action==="observe") {
      check(q.receipt && (q.research===undefined || typeof q.research==="boolean"));
      if (q.ref!==undefined) check(clean(q.ref) && q.ref && !q.research && q.usage===undefined);
      check((q.ref===undefined && q.usage===undefined && !q.research) || q.observed!==undefined,
        "Compare the observed result to an independent reference before claiming model usage.");
    }
  }
  check(clean(q.name) && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(q.name),"Expected a short forge name.");
  const text=JSON.stringify(q);
  check(Buffer.byteLength(text)<=256*1024 && clean(text), "Invalid, oversized or sensitive forge request.");
}

function classify(s) {
  const datasets = new Set(s.samples.map(x=>x.dataset));
  const needed = [];
  if (datasets.size<3) needed.push("distinct-datasets");
  if (new Set(s.samples.map(x=>x.threshold)).size<2) needed.push("vary-threshold");
  if (new Set(s.samples.map(x=>x.answer)).size<2) needed.push("vary-answer");
  if (s.choices.length>1) {
    if (new Set(s.choices.map(x=>x.comparison)).size>1) needed.push("test-below-equal-above");
    if (new Set(s.choices.map(x=>x.aggregate)).size>1) needed.push("vary-group-values-and-sizes");
    if (new Set(s.choices.map(x=>x.transform)).size>1) needed.push("vary-second-field");
  }
  if (!s.holdout) needed.push("fresh-validation");
  return {datasets:datasets.size,needed};
}
function review(store,root,s) {
  const report=books(store,root,{action:"report",contract:s.contract,limit:100},{locked:true});
  if (s.rev && !s.conflict) {
    const asset=report.assets.find(a=>a.rev===s.rev);
    check(asset?.qualified,"Missing forge qualification receipt.");
    if (asset.decision==="pause") s.conflict="failed-external-check";
  }
  return report;
}
function summary(store,root,s) {
  const {datasets,needed}=classify(s);
  const report=review(store,root,s);
  const opportunity=report.opportunities[0];
  return {status:s.conflict?"conflict":s.rev?"ready":"collecting",calls:0,name:s.name,
    examples:s.samples.length,datasets,candidates:s.choices.length,
    ...(s.conflict ? {reason:s.conflict} : s.rev ?
      {rev:s.rev,program:{version,...s.spec,...s.choices[0]},holdout:s.holdout} : {needed}),
    decision:s.conflict?"pause":opportunity?.decision??"watch",
    ...(opportunity && {opportunity})};
}

function observe(store,root,file,s,q,data,expect,event) {
  const {threshold,equals}=q.params;
  const receipt=hash(q.receipt);
  const sample={receipt,dataset:data.dataset,evidence:data.evidence,threshold,
    selector:hash(equals??null),answer:hash(expect)};
  const prior=s.samples.find(x=>x.receipt===receipt);
  check(!prior || equal(prior,sample),"A forge receipt cannot identify two different observations.");
  if (q.observed!==undefined) {
    const passed=equal(q.observed,expect);
    record(store,root,{...event,receipt:q.receipt,quality:passed?"pass":"fail",
      ...(q.ref ? {kind:"verify",source:"forge-observe",ref:q.ref} :
        {kind:q.research?"research":"model",usage:q.usage??null,verified:passed})},{locked:true});
    if (!passed) return {status:"rejected",calls:0,reason:"unverified-observation"};
  }
  if (prior || s.conflict) return summary(store,root,s);
  check(s.samples.length<128,"Forge observation limit reached. Use run for fresh inputs.");
  const fits=match(s.spec,data,threshold,expect);
  // Keep only the intersection. Reserve fresh validation until after a single
  // formula is identified, without using its answer to choose the winner.
  const unique=s.choices.length===1;
  s.choices=s.samples.length ? s.choices.filter(x=>fits.some(y=>equal(x,y))) : fits;
  if (!s.choices.length) s.conflict="no-consistent-program";
  if (!s.conflict && !s.rev && unique && classify(s).datasets>=2 &&
      !s.samples.some(x=>x.dataset===data.dataset))
    s.holdout=data.evidence;
  s.samples.push(sample);
  if (!s.conflict && !s.rev && s.choices.length===1 && !classify(s).needed.length) {
    s.rev=hash([version,s.scope,s.rule,s.spec,s.choices[0],s.samples]);
    record(store,root,{...event,receipt:"forge-setup-"+s.rev,kind:"setup",rev:s.rev,
      usage:zero,quality:"pass",verified:true},{locked:true});
  }
  save(file,s);
  if (s.conflict) {
    record(store,root,{...event,receipt:"forge-conflict-"+hash([s.scope,sample]),
      kind:s.rev?"maintenance":"setup",rev:s.rev,usage:zero,quality:"fail"},{locked:true});
  }
  return summary(store,root,s);
}

function run(store,root,file,s,q,data,expect,event) {
  review(store,root,s);
  check(!s.conflict,"Forge revision paused by independent assessment.");
  const outputs=execute(data,s.choices[0],q.params.threshold);
  const verified=expect!==undefined;
  const mismatch=verified && !equal(outputs,expect);
  const receipt=q.receipt??"forge-run-"+randomUUID();
  const id=hash(receipt);
  const signature=hash([data.evidence,q.params.threshold,q.params.equals??null,expect??null]);
  const prior=s.runs?.find(x=>x.id===id);
  check(!prior || prior.signature===signature,"Run receipt already identifies a different input.");
  const replay=prior?.replay ?? (s.samples.some(x=>x.dataset===data.dataset) ||
    !!s.runs?.some(x=>x.dataset===data.dataset));
  if (mismatch) {
    s.conflict="reference-mismatch";
    save(file,s);
  }
  const bill=record(store,root,{...event,receipt,kind:replay?"maintenance":"reuse",
    rev:s.rev,usage:q.usage??null,quality:!verified?"unknown":mismatch?"fail":"pass",
    verified:verified && !mismatch},{locked:true});
  if (mismatch) return {calls:0,status:"conflict",reason:s.conflict};
  if (!prior && (!replay || q.receipt)) {
    (s.runs??=[]).push({id,dataset:data.dataset,signature,replay});
    save(file,s);
  }
  return {calls:0,status:verified?"verified":"computed",rev:s.rev,receipt:bill.receipt,
    replay,evidence:data.evidence,outputs};
}

// The local chat shorthand selects an exact method name. Pin lookup and
// execution share the same store lock. No plaintext goal is needed on disk.
export function forgeReuse(store,workspace,q) {
  check(shape(q,["name","file","params","rev","usage","expect","receipt"],["name","file","params"]));
  validate({action:"inspect",name:q.name});
  const root=fs.realpathSync(workspace);
  const scope=hash([root,q.name]);
  const folder=path.join(store.baseDir,"forge"),file=path.join(folder,scope+".json");
  return store.withStoreLock(()=>{
    check(fs.lstatSync(folder,{throwIfNoEntry:false})?.isDirectory(),"Missing forge storage.");
    const s=load(file,scope);
    check(s?.rev && !s.conflict && (q.rev===undefined || q.rev===s.rev),
      "Expected an active pinned forge revision.");
    check(equal(s.spec,schema(s.spec.fields,q.params)),"Forge parameter type changed.");
    const data=examples(root,q.file,s.spec,q.params);
    const expect=q.expect===undefined?undefined:reference(q.expect);
    return run(store,root,file,s,q,data,expect,{name:q.name,contract:s.contract,source:"forge"});
  });
}

export function forge(store,workspace,q) {
  validate(q);
  const root=fs.realpathSync(workspace);
  check(fs.statSync(root).isDirectory());
  const scope=hash([root,q.name]);
  const folder=path.join(store.baseDir,"forge"),file=path.join(folder,scope+".json");
  return store.withStoreLock(()=>{
    if (fs.existsSync(folder)) check(fs.lstatSync(folder).isDirectory(),"Invalid forge storage.");
    const old=load(file,scope);
    if (q.action==="inspect") {
      check(old,"No forge observations in this workspace.");
      return summary(store,root,old);
    }
    const spec=schema(q.contract,q.params);
    const rule=hash([version,q.goal,q.check,spec]);
    check(!old || old.rule===rule,"Forge contract changed. Qualify the new meaning under a new name.");
    const state=old??{scope,version,rule,contract:contractId(q.goal,q.check),name:q.name,spec,
      samples:[],choices:[]};
    if (q.action==="run")
      check(!state.conflict && state.rev && q.rev===state.rev,"Expected an active pinned forge revision.");
    const expect=q.expect===undefined?undefined:reference(q.expect);
    check(q.action!=="observe" || expect,"Supply an independent groups reference.");
    const data=examples(root,q.file,spec,q.params);
    const event={name:q.name,goal:q.goal,check:q.check,source:"forge"};
    if (q.action==="run") return run(store,root,file,state,q,data,expect,event);
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    return observe(store,root,file,state,q,data,expect,event);
  });
}
