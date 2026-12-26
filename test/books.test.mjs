import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {SymposionStore} from "../src/store.mjs";
import {meter} from "../src/meter.mjs";
import {books,record,contractId,normalize,recordNormalized} from "../src/books.mjs";

const usage=(input,cached=0)=>({input,cached,output:0});
const common={goal:"sum invoices",check:"exact",name:"invoices"};
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"books-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new SymposionStore(path.join(root,"home"));
  const read=(q={})=>books(store,root,q);
  const add=(receipt,kind,u,more={})=>record(store,root,
    {...common,receipt,kind,usage:u,quality:"pass",latencyMs:5,...more});
  return {root,store,read,add};
}

test("receipts survive restart, deduplicate in locked callers and reveal no source text",t=>{
  const {root,store,read}=fixture(t);
  const e={...common,receipt:"private-id",kind:"model",source:"chat",latencyMs:8,
    usage:{inputTokens:10,cachedInputTokens:2,outputTokens:4}};
  const result=read({action:"record",event:e});
  assert.equal(result.status,"recorded");
  assert.equal(result.contract,contractId(common.goal,common.check));
  const duplicate=store.withStoreLock(()=>recordNormalized(store,root,normalize({...e,latencyMs:25}),{locked:true}));
  assert.equal(duplicate.status,"duplicate");
  assert.throws(()=>record(store,root,{...e,usage:usage(10)}),/Conflicting/);
  const report=books(new SymposionStore(store.baseDir),root,{action:"report"});
  assert.equal(report.operations.count,1);
  assert.equal(report.operations.latencyMs,8);
  assert.equal(report.operations.total,14);
  assert.equal(report.operations.net,12);
  assert.equal(report.operations.unverified,1);
  assert.equal(books(store,store.baseDir).operations.count,0);
  const events=read({action:"events"});
  assert.equal(events.events[0].receipt,result.receipt);
  for(const s of [common.goal,common.check,e.receipt])assert(!JSON.stringify(events).includes('"'+s+'"'));
  assert.throws(()=>read({action:"record",event:{...e,receipt:"other",script:"run"}}));
  assert.throws(()=>read({action:"record",event:{...e,receipt:"other",name:"../bad"}}));
  assert.throws(()=>read({action:"record",event:{...e,receipt:"other",usage:usage(3,4)}}));
  assert.throws(()=>read({action:"report",limit:400}));
});

test("the three views include failed investments, maintenance and unverified work without duplicate credit",t=>{
  const {read,add}=fixture(t);
  add("a","research",usage(220),{quality:"fail"});
  add("b","model",usage(110,60));
  add("c","baseline",usage(100,30));
  const asset={rev:"r1"};
  add("d","setup",usage(45,10),asset);
  add("e","reuse",usage(2,1),asset);
  add("f","maintenance",usage(5),asset);
  add("g","reuse",usage(3),asset);
  let {research,operations,assets:[r],opportunities:[life]}=read();
  assert.equal(research.total,270);
  assert.equal(research.failed,1);
  assert.equal(research.byKind.maintenance.total,5);
  assert.equal(operations.total,215);
  assert.equal(operations.byKind.reuse.total,5);
  assert.equal(r.all.investment,50);
  assert.equal(r.all.avoided,200);
  assert.equal(r.all.firstBreakEven,1);
  assert.equal(r.all.saved,145);
  assert.equal(r.net.avoided,100);
  assert.equal(r.all.tenPercentAt,7);
  assert.equal(life.all.investment,270);
  assert.equal(life.all.saved,-75);
  assert.equal(life.all.breakEvenAt,3);
  assert.equal(life.all.tenPercentAt,36);
  assert.equal(life.all.firstBreakEven,null);
  assert.equal(life.marginalMeetsTarget,true);
  assert.equal(life.meetsTarget,false);
  assert.equal(life.decision,"reuse");
  add("h","reuse",usage(4),{...asset,quality:"unknown"});
  assert.equal(read().assets[0].decision,"watch");
  add("i","reuse",usage(2),{...asset,quality:"fail"});
  r=read().assets[0];
  assert.equal(r.decision,"pause");
  assert.equal(r.all.avoided,200);
  assert.equal(r.all.recurring,11);
  assert.equal(r.marginalMeetsTarget,false);
  add("j","setup",usage(5),{rev:"r2"});
  add("k","reuse",usage(0),{rev:"r2",baseline:usage(70)});
  const fresh=read();
  assert.equal(fresh.assets.length,2);
  assert.equal(fresh.assets[0].all.saved,65);
  assert.equal(fresh.assets[0].active,true);
  assert.equal(fresh.assets[1].active,false);
  assert.equal(fresh.opportunities[0].all.saved,-16);
  assert.equal(fresh.opportunities[0].decision,"reuse");
  assert.equal(fresh.research.total+fresh.operations.total,496);
});

test("unpriced attempts and unknown cache hits remain unknown on the affected axes",t=>{
  const {read,add}=fixture(t);
  const rev={rev:"v1"};
  add("direct","model",usage(950,900));
  add("setup","setup",usage(50),rev);
  add("run","reuse",{input:25,output:10},rev);
  let report=read();
  assert.equal(report.operations.total,985);
  assert.equal(report.operations.net,null);
  assert.equal(report.assets[0].net,null);
  assert.equal(report.assets[0].all.saved,865);
  assert.equal(report.assets[0].meetsTarget,null);
  const partial=meter(null,{peers:[usage(12)]});
  add("unpriced","maintenance",partial,rev);
  add("failed","model",null,{quality:"fail"});
  report=read();
  assert.equal(report.research.total,null);
  assert.equal(report.research.known.total,62);
  assert.equal(report.research.missing,1);
  assert.equal(report.operations.total,null);
  assert.equal(report.operations.missing,1);
  assert.equal(report.operations.known.total,985);
  assert.equal(report.assets[0].all,null);
});

test("discover expensive numeric variants in chat and relay without treating approximate matches as evidence",t=>{
  const {read,add}=fixture(t);
  const one=add("a","model",usage(1100,200),{goal:"汇总 2024 年的支出",name:"chat-1",source:"chat",quality:"unknown"});
  add("b","model",usage(1100,300),{goal:"汇总 2025 年的支出",name:"audit",source:"relay",quality:"unknown"});
  add("c","model",usage(15),{goal:"汇总 2025 年的支出",check:"other"});
  const list=read({action:"opportunities"});
  assert.equal(list.opportunityCount,2);
  const o=list.opportunities[0];
  assert.equal(o.task,"aggregate");
  assert.equal(o.count,2);
  assert.equal(o.variants,2);
  assert.equal(o.decision,"watch");
  assert.equal(o.reason,"confirm_common_contract");
  assert.equal(o.all,null);
  assert.equal(o.ceiling.net,80);
  assert.equal(o.examples[0].receipt,one.receipt);
  assert.equal(read({action:"report",contract:one.contract}).operations.count,1);
  assert.equal(read({action:"events",offset:1,limit:1}).events[0].source,"relay");
});

test("late independent checks bind to the original operation exactly once",t=>{
  const {read,add}=fixture(t);
  const m=add("original","model",usage(100),{quality:"unknown",check:undefined,source:"chat"});
  add("v","verify",undefined,{ref:m.receipt,source:"forge-observe"});
  add("direct","model",usage(150));
  assert.equal(read().opportunities[0].decision,"build");
  assert.equal(read().operations.count,2);
  assert.equal(read().operations.total,250);
  assert.throws(()=>add("w","verify",undefined,{ref:m.receipt}),/already/);
  add("setup","setup",usage(0),{rev:"1"});
  add("attempt","reuse",usage(1),{quality:"unknown",rev:"1"});
  assert.throws(()=>add("v2","verify",undefined,{source:"forge-observe",ref:"attempt"}),/direct/);
  assert.throws(()=>add("v2","verify",undefined,{ref:"attempt",check:"different"}),/matching/);
  assert.throws(()=>add("v2","verify",undefined,{ref:"attempt",rev:"2"}),/matching/);
  add("v2","verify",undefined,{ref:"attempt",rev:"1"});
  const result=read();
  assert.equal(result.assets[0].all.saved,99);
  assert.equal(result.assets[0].decision,"reuse");
  assert.equal(result.operations.count,3);
  assert.equal(result.operations.total,251);
  assert.equal(result.operations.verified,3);
  add("attempt2","reuse",usage(1),{quality:"unknown",rev:"1"});
  add("fail2","verify",undefined,{ref:"attempt2",quality:"fail"});
  assert.equal(read().assets[0].decision,"pause");
});

test("a quote includes past failed work and whole fallback calls but never mutates any book",t=>{
  const {read,add}=fixture(t);
  const {contract}=add("a","baseline",usage(1000,500));
  add("b","research",usage(300),{quality:"fail"});
  const before=read();
  const q={action:"quote",contract,runs:20,setup:usage(50),per_run:usage(1),maintenance:usage(30),
    risk_bp:1,passed:10,tested:10};
  const result=read(q);
  assert.equal(result.status,"forecast");
  assert.equal(result.fallbacks,1);
  assert.equal(result.all.sunk,300);
  assert.equal(result.all.future,1100);
  assert.equal(result.net.total,900);
  assert.equal(result.net.saved,9100);
  assert.equal(result.meetsTarget,true);
  assert.equal(result.decision,"build");
  assert.equal(read({...q,passed:9}).decision,"reject");
  assert.equal(read({...q,runs:10}).reason,"target");
  assert.equal(read({...q,maintenance:undefined}).decision,"watch");
  assert.equal(read({...q,risk_bp:10000}).reason,"no_future_savings");
  assert.throws(()=>read({...q,sunk:usage(0)}));
  assert.throws(()=>read({...q,setup:usage(Number.MAX_SAFE_INTEGER)}),/safe integer/);
  assert.deepEqual(read(),before);
});

test("corrupt, substituted and symlinked journals cannot be read or overwritten",t=>{
  const {store,read,add}=fixture(t);
  add("a","model",usage(1));
  const folder=path.join(store.baseDir,"books"),file=path.join(folder,fs.readdirSync(folder)[0]);
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  const saved=fs.readFileSync(file,"utf8"),tampered=JSON.parse(saved);
  tampered.events[0].quality="fail";
  fs.writeFileSync(file,JSON.stringify(tampered));
  assert.throws(()=>read(),/Invalid books state/);
  assert.throws(()=>add("b","model",usage(1)),/Invalid books state/);
  fs.renameSync(file,file+".bak");
  fs.symlinkSync(file+".bak",file);
  assert.throws(()=>read(),/Invalid books file/);
  fs.renameSync(folder,folder+".bak");
  fs.symlinkSync(folder+".bak",folder);
  assert.throws(()=>read(),/Invalid books folder/);
});

test("unknown historical spend blocks payback while a measured marginal comparison remains available",t=>{
  const {read,add}=fixture(t);
  add("a","research",null,{quality:"fail"});
  add("b","model",usage(1000,900));
  add("c","setup",usage(0),{rev:"v1"});
  add("d","reuse",usage(15),{rev:"v1"});
  const {assets:[a],opportunities:[life]}=read();
  assert.equal(a.all.marginalPasses,true);
  assert.equal(a.net.marginalPasses,false);
  assert.equal(a.marginalMeetsTarget,false);
  assert.equal(life.all,null);
  assert.equal(life.net,null);
  assert.equal(life.meetsTarget,null);
  assert.equal(life.marginal.net.marginalRatio,0.15);
  assert.equal(life.marginalMeetsTarget,false);
  assert.equal(read({action:"quote",contract:a.contract,runs:100,setup:usage(0),maintenance:usage(0),
    per_run:usage(0),tested:7,passed:7,risk_bp:0}).all,null);
});

test("the 10% boundary is exact and churn can undo realized break-even",t=>{
  const {read,add}=fixture(t);
  const current={rev:"v1"};
  add("base","model",usage(100));
  add("train","setup",usage(0),current);
  add("run","reuse",usage(10),current);
  const inspect=()=>read().assets[0];
  assert.equal(inspect().meetsTarget,true);
  assert.equal(inspect().all.tenPercentAt,1);
  add("repair","maintenance",usage(91),current);
  const asset=inspect();
  assert.equal(asset.all.paidBack,false);
  assert.equal(asset.all.firstBreakEven,1);
  assert.equal(asset.all.tenPercentAt,null);
  assert.equal(asset.all.breakEvenAt,2);
  add("too-expensive","reuse",usage(195),current);
  assert.equal(inspect().decision,"reject");
  assert.equal(inspect().all.breakEvenAt,null);
});

test("explicit contract receipts, missing qualification and missing comparisons fail closed",t=>{
  const {read,add}=fixture(t);
  const asset={rev:"r1",goal:undefined,check:undefined,contract:"legacy"};
  add("first","reuse",usage(1),{...asset,quality:"unknown"});
  add("v","verify",undefined,{...asset,ref:"first"});
  assert.equal(read().assets[0].all,null);
  add("setup","setup",usage(1),{...asset,baseline:usage(200)});
  assert.equal(read().assets[0].all,null);
  assert.throws(()=>add("wrong","reuse",usage(0),{contract:"legacy"}),/contract/);
  add("test","setup",usage(0),{rev:"different"});
  add("no-base","reuse",usage(1),{rev:"different"});
  assert.equal(read().assets[0].decision,"watch");
  assert.equal(read().assets[0].all,null);
});

test("failed qualification and real fallback spend remain costs without inflating baseline or asset count",t=>{
  const {read,add}=fixture(t);
  add("direct","model",usage(100));
  add("rejected","setup",usage(25),{rev:"discard",quality:"fail"});
  assert.equal(read().assetCount,0);
  assert.equal(read().opportunities[0].decision,"reject");
  const asset={rev:"v1"};
  add("candidate","setup",usage(5),asset);
  add("first","reuse",usage(2),asset);
  add("failure","reuse",usage(5),{...asset,quality:"fail"});
  add("fallback","fallback",usage(80),asset);
  const r=read();
  assert.equal(r.assetCount,1);
  assert.equal(r.research.total,30);
  assert.equal(r.operations.total,187);
  assert.equal(r.operations.byKind.fallback.count,1);
  const life=r.opportunities[0];
  assert.equal(life.all.avoided,100);
  assert.equal(life.all.recurring,87);
  assert.equal(life.all.saved,-17);
  assert.equal(life.decision,"pause");
  const quote=read({action:"quote",contract:life.contract,runs:100,setup:usage(0),
    maintenance:usage(0),per_run:usage(0),risk_bp:0,passed:2,tested:2});
  assert.equal(quote.all.sunk,117);
  assert.equal(quote.all.priorAvoided,100);
  assert.equal(quote.decision,"pause");
  assert.equal(quote.meetsTarget,false);
});
