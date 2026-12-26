import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SymposionStore } from "../src/store.mjs";
import { summonIntoRoom, runBlindRound, runRelay, normalizeTurnUsage } from "../src/adapters/index.mjs";
import { parseAgyStreamJson } from "../src/adapters/antigravity.mjs";
import { roomUsage } from "../src/usage.mjs";
import { createMcpHandler } from "../src/mcp-server.mjs";
import { createUiServer } from "../src/ui-server.mjs";
import { CODEX_AUTO_APPROVE_TOOLS } from "../src/setup.mjs";

const bin = fileURLToPath(new URL("../bin/symposion.mjs", import.meta.url));
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-offline-"));
  const store = new SymposionStore(root);
  const id = "review";
  store.createRoom({ id, goal: "Review two proposed changes", workspace: root });
  const fake = path.join(root, "client.mjs");
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const isAgy = args.includes("--sandbox");
const prompt = isAgy ? args[args.indexOf("-p")+1] : fs.readFileSync(0,"utf8");
const emit = obj => console.log(JSON.stringify(obj));
const keyPresent = !!(process.env.ANTHROPIC_AUTH_TOKEN || process.env.GOOGLE_APPLICATION_CREDENTIALS);
fs.appendFileSync("calls",JSON.stringify({prompt,keyPresent,args})+"\\n");
if (prompt.includes("FAIL-HERE")) { console.error("failed"); process.exit(1); }
if (prompt.includes("PAUSE-HERE")) { console.error("429 quota exceeded"); process.exit(1); }
const payload = {intent:"proposal",body:"Independent finding",handoff_to: /as @alpha/.test(prompt) ? "gamma" : null};
if(isAgy) {
  emit({event:"init",init:{model:"claude-sonnet-5-5-medium"}});
  emit({event:"result",result:{status:"SUCCESS",conversation_id:"abc",structured_output:payload,
    usage:{input_tokens:45,cache_read_tokens:12,output_tokens:8}}});
} else {
  emit({type:"system",subtype:"init",model:"claude-local"});
  emit({type:"result",session_id:"test",is_error:false,structured_output:payload,
    usage:{input_tokens:35,cache_creation_input_tokens:10,cache_read_input_tokens:12,output_tokens:8}});
}`, {mode:0o700});
  const env = { SYMPOSION_CODEX_BIN:fake, SYMPOSION_CLAUDE_BIN:fake, SYMPOSION_AGY_BIN:fake, GOOGLE_APPLICATION_CREDENTIALS:"sentinel", ANTHROPIC_AUTH_TOKEN:"sentinel" };
  for (const [k,v] of Object.entries(env)) {
    const prev = process.env[k];
    process.env[k] = v;
    t.after(() => { if (prev === undefined) delete process.env[k]; else process.env[k] = prev; });
  }
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  return {store,id,root, call: (o={}) => summonIntoRoom(store,id,{runtime:"claude",...o}),
    log: () => fs.existsSync(path.join(root,"calls")) ? fs.readFileSync(path.join(root,"calls"),"utf8").trim().split("\n").map(JSON.parse) : [],
    post: (body,from="human",extra={}) => store.postMessage(id,{body,from,intent:"proposal",...extra}) };
}

test("naming a Google-hosted Claude or resuming one requires explicit consent",async t=>{
  const {store,id,call,log} = fixture(t);
  const opts = {runtime:"agy",model:"claude-sonnet-5-5-medium"};
  await assert.rejects(call(opts), /Google quota/);
  await assert.rejects(call({runtime:"agy",viaConversationService:true}), /credit setting/);
  await assert.rejects(runBlindRound(store,id,["claude","other:agy:claude-opus"]),/Google quota/);
  await assert.rejects(runBlindRound(store,id,["claude","@Claude:claude"]),/Duplicate/);
  assert.equal(log().length,0);
  await call({...opts,allowClaudeViaGoogle:true});
  await assert.rejects(call({runtime:"agy"}),/Google quota/);
  await assert.rejects(call({handle:"antigravity"}),/separate handle/);
  await call();
  assert.equal(log().length,2);
  assert.ok(log()[0].args.includes('{"useG1Credits":false}'));
  assert.ok(log().every(x=>!x.keyPresent));
  const report=roomUsage(store,id);
  assert.deepEqual(report.routes.map(x=>[x.provider,x.fresh,x.cached,x.output]),[["Google",45,12,8],["Anthropic",45,12,8]]);
  assert.equal(report.receipts[0].provider,"Google");
  assert.equal(report.receipts[1].fresh,45);
  assert.ok(!JSON.stringify(report).includes("Independent finding"));
  assert.equal(report.credits,null);
  assert.equal(report.unpublished.length,0);
});

test("G1 credits require an explicit invocation opt-in, including after a quota pause",async t=>{
  const {store,id,root,call,log}=fixture(t);
  const opts={runtime:"agy",allowClaudeViaGoogle:true};
  const paused=await call({...opts,instruction:"PAUSE-HERE"});
  assert.equal(paused.mode,"paused_quota");
  const resumed=await call({...opts,allowG1Credits:true});
  assert.equal(resumed.message.provenance.googleCreditGuard,"useG1Credits=true requested");
  assert.equal(store.loadRoom(id).participants.antigravity.quotaState.status,"ok");
  await call(opts);
  await call({...opts,allowG1Credits:"true"});
  const blind=await runBlindRound(store,id,["claude","other:agy"],{allowG1Credits:true});
  assert.equal(blind.errors.length,0);
  await runRelay(store,id,["other:agy"],{maxTurns:1,allowClaudeViaGoogle:true,allowG1Credits:true});
  const agyCalls=log().filter(x=>x.args.includes("--sandbox"));
  assert.deepEqual(agyCalls.map(x=>JSON.parse(x.args[x.args.indexOf("--settings")+1]).useG1Credits),
    [false,true,false,false,true,true]);
  assert.ok(log().every(x=>!x.keyPresent));
  assert.ok(log().filter(x=>!x.args.includes("--sandbox")).every(x=>!x.args.includes("--settings")));
  await assert.rejects(call({...opts,viaConversationService:true,pureSubscription:false,allowG1Credits:true}),/credit setting/);
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[bin,...args,"--home",root,"--json"],{encoding:"utf8"}));
  assert.equal(run("summon",id,"--runtime","agy","--as","new","--dry-run","--allow-g1-credits").googleCreditGuard,"useG1Credits=true requested");
  assert.equal(run("summon",id,"--runtime","agy","--as","new","--dry-run").googleCreditGuard,"useG1Credits=false requested");
  assert.equal(run("blind",id,"--guests","new:agy","--dry-run","--allow-g1-credits").results[0].googleCreditGuard,"useG1Credits=true requested");
  assert.equal(run("relay",id,"--between","new:agy","--dry-run","--allow-g1-credits").turns[0].googleCreditGuard,"useG1Credits=true requested");
});

test("Claude web research is a read-only per-invocation opt-in, not a permission-mode bypass",async t=>{
  const {store,id,root,call,log}=fixture(t);
  await call();
  const first=await call({allowClaudeWeb:true});
  assert.equal(first.message.provenance.claudeWebAccess,"WebSearch/WebFetch requested");
  await call(); // native resume: previous consent must not carry over
  await call({allowClaudeWeb:"true"});
  const blind=await runBlindRound(store,id,["claude","agy"],{allowClaudeWeb:true});
  assert.equal(blind.errors.length,0);
  await runRelay(store,id,["claude"],{maxTurns:1,allowClaudeWeb:true});
  const calls=log().filter(x=>!x.args.includes("--sandbox"));
  const arg=(x,key)=>x.args[x.args.indexOf(key)+1];
  assert.deepEqual(calls.map(x=>arg(x,"--allowedTools")),[
    "Read,Glob,Grep","Read,Glob,Grep,WebSearch,WebFetch","Read,Glob,Grep","Read,Glob,Grep",
    "Read,Glob,Grep,WebSearch,WebFetch","Read,Glob,Grep,WebSearch,WebFetch"]);
  assert.deepEqual(calls.map(x=>arg(x,"--disallowedTools")),[
    "WebSearch,WebFetch,Bash,Edit,Write,NotebookEdit","Bash,Edit,Write,NotebookEdit","WebSearch,WebFetch,Bash,Edit,Write,NotebookEdit","WebSearch,WebFetch,Bash,Edit,Write,NotebookEdit",
    "Bash,Edit,Write,NotebookEdit","Bash,Edit,Write,NotebookEdit"]);
  assert.ok(calls.every(x=>arg(x,"--permission-mode")==="dontAsk" && !x.keyPresent));
  assert.ok(log().filter(x=>x.args.includes("--sandbox")).every(x=>!x.args.includes("--allowedTools")));
  await assert.rejects(call({allowClaudeWeb:true,access:"edit"}),/requires read access/);
  await assert.rejects(runBlindRound(store,id,["claude"],{allowClaudeWeb:true,access:"edit"}),/requires read access/);
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[bin,...args,"--home",root,"--json"],{encoding:"utf8"}));
  assert.equal(run("summon",id,"--runtime","claude","--dry-run","--allow-claude-web").claudeWebAccess,"WebSearch/WebFetch requested");
  assert.equal(run("summon",id,"--runtime","claude","--dry-run").claudeWebAccess,"not requested");
  assert.equal(run("blind",id,"--guests","claude","--dry-run","--allow-claude-web").results[0].claudeWebAccess,"WebSearch/WebFetch requested");
  assert.equal(run("relay",id,"--between","claude","--dry-run","--allow-claude-web").turns[0].claudeWebAccess,"WebSearch/WebFetch requested");
});

test("CLI previews and byte caps do not launch providers or advance room state",async t=>{
  const {store,id,root,log,call} = fixture(t);
  const run = (...args) => JSON.parse(execFileSync(process.execPath,[bin,...args,"--home",root,"--json"],{encoding:"utf8"}));
  const plan = run("summon",id,"--runtime","claude","--dry-run");
  assert.equal(plan.provider,"Anthropic");
  assert.ok(plan.promptBytes > 0);
  assert.equal(run("blind",id,"--guests","claude,antigravity","--dry-run").results.length,2);
  assert.equal(run("relay",id,"--between","claude","--dry-run").maxTurnsApplied,0);
  assert.deepEqual(run("usage",id).routes,[]);
  await assert.rejects(call({maxPromptBytes:1}),/No call/);
  await assert.rejects(runBlindRound(store,id,["claude","antigravity"],{maxPromptBytes:2}),/No call/);
  assert.equal(log().length,0);
  assert.equal(store.loadRoom(id).seq,0);
});

test("blind turns with prior posts omit peers, ledger and folio without losing unread messages",async t=>{
  const {store,id,post,call,log} = fixture(t);
  post("Never show this before intake","alice",{objections:[{text:"Anchoring risk"}]});
  await runBlindRound(store,id,["claude"]);
  assert.doesNotMatch(log()[0].prompt,/Never show|Anchoring risk|BANQUET.md/);
  post("New review","human");
  store.readDeltaForParticipant(id,"claude");
  const answer=await call();
  assert.equal(answer.deltaCount,2);
  assert.match(log()[1].prompt,/Never show/);
  assert.match(log()[1].prompt,/New review/);
});

test("compact preserves dissent, revision, attribution and changed context",async t=>{
  const {store,id,post,call,log}=fixture(t);
  const body="Use a one-day cache only for versioned URLs. ".repeat(12);
  post(body,"alice",{objections:[{text:"Do not expire references."}]});
  post(body,"bob");
  post(body+"I disagree.","chris",{revisions:[{from:"one",to:"two",because:"new test"}]});
  const full = await call({dryRun:true});
  const res = await call({compact:true});
  assert.equal(res.savedBytes,full.promptBytes-res.promptBytes);
  assert.ok(res.savedBytes>0);
  assert.match(log()[0].prompt,/@bob[^]*identical to #1/);
  assert.match(log()[0].prompt,/I disagree/);
  assert.match(log()[0].prompt,/new test/);
  await call({compact:true});
  assert.match(log()[1].prompt,/ledger unchanged/);
  store.pinContext(id,{kind:"note",label:"Later",note:"PIN-CHANGE"});
  post("Follow-up","alice",{objections:[{text:"CHANGED-LEDGER"}]});
  await call({compact:true});
  assert.match(log()[2].prompt,/CHANGED-LEDGER/);
  assert.match(log()[2].prompt,/PIN-CHANGE/);
  assert.equal(roomUsage(store,id).unmeteredPeerPosts,4);
});

test("directed relay follows explicit in-roster handoffs and stops on silence",async t=>{
  const {store,id,log}=fixture(t);
  const r=await runRelay(store,id,["alpha:claude","beta:claude","gamma:claude"],{directed:true});
  assert.deepEqual(r.turns.map(x=>x.message.from),["alpha","gamma"]);
  assert.equal(r.stopReason,"no_handoff");
  assert.equal(log().length,2);
  const blocked=await runRelay(store,id,["alpha:claude","beta:claude"],{directed:true});
  assert.equal(blocked.stopReason,"handoff_unavailable");
  assert.equal(log().length,3);
});

test("unpublished attempts remain visible and never contain prompts",async t=>{
  const {store,id,call,root}=fixture(t);
  await assert.rejects(call({instruction:"FAIL-HERE"}));
  const r=await call({instruction:"PAUSE-HERE"});
  assert.equal(r.mode,"paused_quota");
  assert.deepEqual(roomUsage(store,id).unpublished.map(x=>x.state),["failed","paused_quota"]);
  assert.doesNotMatch(fs.readFileSync(path.join(root,"rooms",id,"attempts.jsonl"),"utf8"),/HERE|sentinel/);
  assert.equal(store.loadRoom(id).seq,0);
});

test("overlapping calls to one guest cannot spend twice",async t=>{
  const {call,log}=fixture(t);
  const results=await Promise.allSettled([call(),call()]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  assert.match(results.find(x=>x.status==="rejected").reason.message,/in progress/);
  assert.equal(log().length,1);
});

test("MCP and Salon preview, route controls, usage and origin checks",async t=>{
  const {root,id,log}=fixture(t);
  assert.ok(!CODEX_AUTO_APPROVE_TOOLS.includes("symposion_summon"));
  const {handleRequest}=createMcpHandler({baseDir:root});
  const m=await handleRequest({id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"symposion_summon",arguments:{room_id:id,runtime:"claude",dry_run:true}}});
  assert.equal(JSON.parse(m.result.content[0].text).mode,"preview");
  const server=createUiServer({baseDir:root,port:0});
  const {url}=await server.listen();
  t.after(()=>server.close());
  const base=url+"/api/rooms/"+id;
  const post=(body,origin=url)=>fetch(base+"/summon",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify(body)});
  for (const [path, body] of [
    [base+"/blind", {guests:["claude"],dry_run:true}],
    [base+"/blind", {guests:["claude"],dryRun:"true"}],
    [url+"/api/setup", {client:"claude-code",workspace:root,apply:"false"}],
  ]) {
    const response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",Origin:url},body:JSON.stringify(body)});
    assert.equal(response.status,400);
  }
  assert.ok(!fs.existsSync(path.join(root,".mcp.json")));
  assert.equal((await post({runtime:"claude"},"https://example.org")).status,403);
  assert.equal((await post({runtime:"antigravity",model:"claude-opus"})).status,400);
  for (const fields of [{pureSubscription:false}, {dry_run:true}, {dryRun:"true"}, {allowG1Credits:"true"}, {allowClaudeWeb:"true"}])
    assert.equal((await post({runtime:"claude", ...fields})).status,400);
  assert.equal((await (await post({runtime:"claude",dryRun:true,model:null,effort:null})).json()).stripKeys,true);
  for(const value of [undefined,false,true]){
    const plan=await (await post({runtime:"antigravity",dryRun:true,allowG1Credits:value})).json();
    assert.equal(plan.googleCreditGuard,`useG1Credits=${value===true} requested`);
    assert.equal(plan.stripKeys,true);
  }
  const blind=await (await fetch(base+"/blind",{method:"POST",headers:{"Content-Type":"application/json",Origin:url},body:JSON.stringify({guests:["antigravity"],dryRun:true,allowG1Credits:true})})).json();
  assert.equal(blind.results[0].googleCreditGuard,"useG1Credits=true requested");
  const agent=await handleRequest({id:2,jsonrpc:"2.0",method:"tools/call",params:{name:"symposion_summon",arguments:{room_id:id,runtime:"antigravity",dry_run:true,allowG1Credits:true,allow_g1_credits:true}}});
  assert.equal(agent.result.isError,true);
  for(const value of [undefined,false,true]){
    const plan=await (await post({runtime:"claude",dryRun:true,allowClaudeWeb:value})).json();
    assert.equal(plan.claudeWebAccess,value===true?"WebSearch/WebFetch requested":"not requested");
  }
  const webBlind=await (await fetch(base+"/blind",{method:"POST",headers:{"Content-Type":"application/json",Origin:url},body:JSON.stringify({guests:["claude"],dryRun:true,allowClaudeWeb:true})})).json();
  assert.equal(webBlind.results[0].claudeWebAccess,"WebSearch/WebFetch requested");
  const webAgent=await handleRequest({id:3,jsonrpc:"2.0",method:"tools/call",params:{name:"symposion_summon",arguments:{room_id:id,runtime:"claude",dry_run:true,allowClaudeWeb:true,allow_claude_web:true}}});
  assert.equal(webAgent.result.isError,true);
  assert.equal(log().length,0);
  assert.equal((await post({runtime:"claude"})).status,200);
  assert.equal((await (await fetch(base)).json()).usage.routes[0].provider,"Anthropic");
});

test("step-only telemetry and reset counters cannot masquerade as turn totals",()=>{
  const stream=[{event:"step_update",step_update:{usage:{input_tokens:300}}},{status:"SUCCESS",response:"ok"}].map(x=>JSON.stringify(x)).join("\n");
  assert.equal(parseAgyStreamJson(stream).usage,null);
  const prior={threadCumulativeUsage:{sessionId:"a",inputTokens:500}};
  assert.equal(normalizeTurnUsage({usageScope:"thread_cumulative",sessionId:"a",usage:{inputTokens:1}},prior,true),null);
});

test("Salon event handlers respect an empty selection and a declined Google route", async t=>{
  const {renderSalonHtml}=await import("../src/ui-page.mjs");
  const html=renderSalonHtml();
  const js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = new Map();
  const seat = { dataset:{guest:"codex"},classList:{toggle(){}},setAttribute(){},addEventListener(type,fn){this[type]=fn;} };
  const get=id=>{
    assert.ok(html.includes('id="'+id+'"'),"missing #"+id);
    if(!elements.has(id)) elements.set(id,{style:{},value:"",hidden:true,focus(){},setAttribute(){},classList:{add(){},remove(){},toggle(){}},
      addEventListener(type,fn){this[type]=fn;},
      querySelectorAll(){return id==="guestGrid"?[seat]:[];}});
    return elements.get(id);
  };
  const document={documentElement:{dataset:{}},getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
  const {id,store}=fixture(t);
  const paths=[];
  const fetch=async (p,opts)=>{
    paths.push([p,opts.method]);
    const data=p==="/api/doctor"?{runtimes:{codex:{canSummon:true}}}:
      p==="/api/models"?{models:JSON.parse(opts.body).runtime==="antigravity"?[{id:"gemini-4-neon-high",label:"Gemini 4 Neon (High)"}]:[{id:"codex-model",label:"Codex model"}],note:"Client catalog"}:
      {room:store.roomSummary(store.loadRoom(id)),messages:[],matchingPrecedents:[],usage:roomUsage(store,id)};
    return {ok:true,json:async()=>data};
  };
  let confirmed=0;
  get("optBlindStart").checked=true;
  const run=new Function("document","fetch","EventSource","confirm","matchMedia",js);
  run(document,fetch,class {addEventListener(){}},()=>{confirmed++;return false;},()=>({matches:false}));
  await new Promise(r=>setImmediate(r));
  assert.match(get("seatCost").textContent,/No calls/);
  seat.click();
  assert.match(get("seatCost").textContent,/1 CLI guest/);
  seat.click();
  assert.match(get("seatCost").textContent,/No calls/);
  get("newGoal").value="Review";
  await get("btnTakeSeat").click();
  assert.equal(get("welcomeStatus").textContent,"");
  assert.match(get("routeTotals").innerHTML,/Credits unknown/);
  get("invRuntime").value="antigravity";
  get("invRuntime").change();
  await new Promise(r=>setImmediate(r));
  assert.match(get("invModelSelect").innerHTML,/gemini-4-neon-high/);
  get("invModelSelect").value="gemini-4-neon-high";
  get("invModelSelect").change();
  assert.equal(get("invModel").value,"gemini-4-neon-high");
  assert.equal(get("invModel").hidden,true);
  get("invModelSelect").value="__custom";
  get("invModelSelect").change();
  assert.equal(get("invModel").hidden,false);
  get("invModel").value="claude-sonnet";
  assert.match(get("invRoute").textContent,/Google quota/);
  await get("btnConfirmInvite").click();
  assert.equal(confirmed,1);
  get("invModel").value="";
  get("invCredits").checked=true;
  await get("btnConfirmInvite").click();
  assert.equal(confirmed,2);
  get("invRuntime").value="codex";
  get("invRuntime").change();
  assert.equal(get("invCredits").checked,false);
  await new Promise(r=>setImmediate(r));
  assert.match(get("invModelSelect").innerHTML,/codex-model/);
  assert.doesNotMatch(get("invModelSelect").innerHTML,/gemini-4-neon-high/);
  assert.equal(get("invModel").value,"");
  get("invRuntime").value="claude";
  get("invRuntime").change();
  assert.equal(get("invClaudeWebRow").hidden,false);
  get("invClaudeWeb").checked=true;
  await get("btnConfirmInvite").click();
  assert.equal(confirmed,3);
  get("invRuntime").value="codex";
  get("invRuntime").change();
  assert.equal(get("invClaudeWeb").checked,false);
  assert.ok(!paths.some(([p])=>/\/(blind|summon)$/.test(p)));
});

test("v0.2 delivery receipt avoids replaying a whole room after upgrade",async t=>{
  const {id,store,call,log,post}=fixture(t);
  post("OLD-DISCUSSION");
  store.joinParticipant(id,{handle:"claude",runtime:"claude",nativeSessionId:"test"});
  store.postMessage(id,{from:"claude",intent:"answer",body:"Prior result",deliveredThroughSeq:1,
    provenance:{runtime:"claude",nativeSessionId:"test",promptBytes:1200,deliveredThroughSeq:1}});
  post("NEW-DISCUSSION");
  await call();
  assert.doesNotMatch(log()[0].prompt,/OLD-DISCUSSION|Prior result/);
  assert.match(log()[0].prompt,/NEW-DISCUSSION/);
});

test("two-page backlog never acknowledges a hidden peer message",async t=>{
  const {store,id,call,log}=fixture(t);
  const room=store.loadRoom(id);
  room.seq=201;
  fs.writeFileSync(store.roomFile(id),JSON.stringify(room));
  const messages=Array.from({length:201},(_,i)=>JSON.stringify({seq:i+1,from:"peer",body:"ITEM-"+(i+1),intent:"proposal"}));
  fs.writeFileSync(store.transcriptFile(id),messages.join("\n")+"\n");
  const first=await call();
  assert.equal(first.message.provenance.deliveredThroughSeq,200);
  assert.equal(first.message.provenance.hasMoreUnread,true);
  const second=await call();
  assert.equal(second.deltaCount,1);
  assert.match(log()[1].prompt,/ITEM-201/);
  assert.doesNotMatch(log()[0].prompt,/ITEM-201/);
});

test("Salon keeps drafts and intent separate across rooms and ignores stale room responses", async () => {
  const {renderSalonHtml}=await import("../src/ui-page.mjs");
  const html=renderSalonHtml({baseDir:'a"b'});
  assert.match(html,/title="a&quot;b"/);
  const script=html.split('<script>')[1].split('</script>')[0];
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id,{style:{},value:"",hidden:true,focus(){},setAttribute(){},classList:{add(){},remove(){},toggle(){}},
      addEventListener(type, fn){this[type]=fn;},querySelectorAll(){return [];}});
    return elements.get(id);
  };
  const document={documentElement:{dataset:{}},getElementById:get,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
  let release;
  const wait = new Promise(done=>release=done);
  const fetch = async path=>{
    const id=path.split("/").at(-1);
    if (id==="slow") await wait;
    return {ok:true,json:async()=>({room:{id,goal:id,mode:"review",status:"open",seq:0},messages:[],matchingPrecedents:[]})};
  };
  const app=new Function("document","fetch","EventSource","matchMedia",script+"\nreturn {openBanquet,showWelcome,state}")(document,fetch,class {addEventListener(){}},()=>({matches:false}));
  await app.openBanquet("one");
  get("humanBody").value="Private draft";
  app.state.activeIntent="critique";
  const pending=app.openBanquet("slow");
  await app.openBanquet("two");
  release();
  await pending;
  assert.equal(get("folioGoal").textContent,"two");
  assert.equal(get("humanBody").value,"");
  assert.equal(app.state.activeIntent,"proposal");
  get("humanBody").value="Another draft";
  app.showWelcome();
  await app.openBanquet("one");
  assert.equal(get("humanBody").value,"Private draft");
  assert.equal(app.state.activeIntent,"critique");
  await app.openBanquet("two");
  assert.equal(get("humanBody").value,"Another draft");
});
