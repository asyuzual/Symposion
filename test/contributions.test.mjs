import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { desk } from "../.github/contributing/desk.mjs";
import { areas, canApprove, classify, issueNumber, kinds, labels, lightweight, status } from "../.github/contributing/policy.mjs";

const bot = { type: "Bot", login: "github-actions[bot]" };
const user = login => ({ type: "User", login });
const source = "### 涉及领域 / Area\n\nscheduling · 调度\n\n### Scope\n\nReduce retries.";
function fixture() {
  const tickets = new Map(), comments = new Map(), prs = new Map(), writes = [];
  const existing = new Set(["bug", "documentation", "question", "custom"]);
  const permissions = { owner: "admin", lead: "maintain", dev: "write", triager: "triage" };
  let id = 100;
  function issue(number = 1) {
    const value = { number, title: "[contribution] retry", body: source, state: "open", labels: [{ name: "custom" }] };
    tickets.set(number, value);
    return value;
  }
  const one = issue();
  function comment(number, body, actor) {
    const value = { id: ++id, user: actor, body, updated_at: "2026-01-01T00:00:00Z",
      issue_url: "https://api.github.com/repos/example/test/issues/" + number };
    comments.set(value.id, value);
    return value;
  }
  const all = number => [...comments.values()].filter(c => c.issue_url.endsWith("/issues/" + number));
  const notes = number => all(number).filter(c => c.user.type === "Bot");
  const missing = () => { throw Object.assign(Error("not found"), {status:404}); };
  async function api(method, path, data) {
    const url = new URL(path, "https://example.invalid");
    const [, kind, a, op, arg] = url.pathname.split("/");
    const n = Number(a), record = tickets.get(n);
    const paged = items => {
      const start = (Number(url.searchParams.get("page")) - 1) * 100;
      return items.slice(start, start+100);
    };
    if (method !== "GET") writes.push({method,path,data});
    if (kind === "labels" && method === "GET") return paged([...existing].map(name=>({name})));
    if (kind === "labels" && method === "POST") {
      assert.ok(labels.has(data.name) && !existing.has(data.name));
      existing.add(data.name);
      return;
    }
    if (kind === "collaborators" && method === "GET") {
      const role_name = permissions[a];
      if (!role_name) return missing();
      return {role_name,permission:role_name === "maintain"?"write":role_name};
    }
    if (kind === "pulls" && method === "GET") return op === "files" ? prs.get(n).files : prs.get(n);
    assert.equal(kind, "issues");
    if (a === "comments") {
      const row = comments.get(Number(op)) ?? missing();
      if (method === "PATCH") {
        assert.equal(row.user.type,"Bot");
        row.body = data.body;
      }
      return row;
    }
    if (!op && method === "GET") return structuredClone(record ?? missing());
    if (op === "comments" && method === "GET") return paged(all(n));
    if (op === "comments" && method === "POST") return comment(n,data.body,bot);
    if (op === "labels" && method === "DELETE") {
      record.labels = record.labels.filter(l => l.name !== decodeURIComponent(arg));
      return;
    }
    if (op === "labels" && method === "POST") {
      for (const name of data.labels) {
        assert.ok(existing.has(name));
        record.labels.push({name});
      }
      return;
    }
    throw Error("Unhandled request " + method + " " + path);
  }
  const run = (event,payload) => desk(api,event,structuredClone(payload),"trusted");
  const sync = (ticket = one) => run("issues",{ issue:ticket,action:"edited" });
  const send = (c,action = "created",ticket = one) => run("issue_comment",{issue:ticket,comment:c,action});
  const say = async (login,text,ticket = one) => {
    const c = comment(ticket.number,text,user(login));
    await send(c,"created",ticket);
    return c;
  };
  const signal = (number, overrides = {}) => run("workflow_run", {
    repository: { id: 10 },
    workflow_run: { event: "pull_request", path: ".github/workflows/pr-signal.yml", conclusion: "success",
      head_repository: {id: 11}, head_branch: "topic", head_sha: "abc",
      display_title: "Contribution PR #" + number, pull_requests: [{number}], ...overrides },
  });
  const link = (changes = {}, number = 5) => {
    prs.set(number,{number,base:{repo:{id:10}},head:{repo:{id:11},ref:"topic",sha:"abc"},state:"open",draft:false,user:user("alex"),body:"Issue: #1",changed_files:1,
      files:[{filename:"src/team.mjs"}],...prs.get(number),...changes});
    return signal(number);
  };
  const state = (n=1) => JSON.parse(notes(n)[0].body.split(" -->")[0].slice("<!-- symposion-desk-v1 ".length));
  const phase = (n=1) => status(state(n));
  return {api,permissions,existing,writes,issue,one,comment,comments,notes,sync,send,say,link,signal,state,phase};
}

test("forms cover every category and area, with type and discussion labels",()=>{
  const root = new URL("../.github/ISSUE_TEMPLATE/",import.meta.url);
  const forms = fs.readdirSync(root).filter(f=>f!=="config.yml");
  assert.equal(forms.length,kinds.length);
  for(const k of kinds) {
    const text=fs.readFileSync(new URL(forms.find(f=>f.endsWith("-"+k+".yml")),root),"utf8");
    assert.ok(text.includes('labels: ["'+k+'", "status: discussion"]'));
    assert.ok(text.includes('title: "['+k+'] "'));
    for(const key of areas) assert.ok(text.includes('"'+key+' · '));
  }
});
test("manual label setup adds missing labels once and preserves custom labels",async()=>{
  const f=fixture();
  await desk(f.api,"workflow_dispatch",{});
  assert.deepEqual([...labels.keys()].filter(k=>!f.existing.has(k)),[]);
  const count=f.writes.length;
  await desk(f.api,"workflow_dispatch",{});
  assert.equal(f.writes.length,count);
});
test("deduplicate metadata, preserve custom labels, and follow form edits",async()=>{
  const f=fixture();
  await f.sync();
  const count=f.writes.length;
  await f.sync();
  assert.equal(f.writes.length,count);
  f.one.body=source.replace("scheduling · 调度","protocol · 协议");
  await f.sync();
  assert.deepEqual(f.one.labels.map(l=>l.name).sort(),["area: protocol","contribution","custom","status: discussion"]);
  assert.equal(f.notes(1).length,1);
  assert.equal(classify({...f.one,body:"### 涉及领域 / Area\n\nready · test"}).area,null);
});
test("write collaborators need an explicit designation. Triage cannot approve",()=>{
  assert.equal(canApprove("dev",{permission:"write",role_name:"write"},""),false);
  assert.equal(canApprove("dev",{permission:"write",role_name:"write"},"first, DEV"),true);
  assert.equal(canApprove("dev",{permission:"read",role_name:"triage"},"dev"),false);
});
test("labels, quoted commands, early claims and forged notes never approve work",async()=>{
  const f=fixture();
  f.one.labels.push({name:"status: ready"});
  f.comment(1,'<!-- symposion-desk-v1 {"number":1} -->',user("alex"));
  await f.sync();
  for(const who of ["alex","triager","dev"])await f.say(who,"/ready");
  await f.say("owner","Please /ready");
  await f.say("alex","/claim");
  assert.equal(f.phase(),"discussion");
  assert.ok(!f.one.labels.some(x=>x.name==="status: ready"));
  assert.equal(await f.link(),"Discussion required");
});
test("approve, claim, prevent takeover and replay, release and defer",async()=>{
  const f=fixture();
  const ready=await f.say("lead","/ready");
  const claim=await f.say("alex","/claim");
  await f.say("pat","/claim");
  await f.say("pat","/release");
  assert.equal(f.state().claim.login,"alex");
  await f.say("alex","/release");
  await f.send(claim);
  assert.equal(f.phase(),"ready");
  await f.say("owner","/defer");
  await f.send(ready);
  assert.equal(f.phase(),"deferred");
  await f.say("owner","/discuss");
  assert.equal(f.phase(),"discussion");
});
test("changes to the approved issue or approval comment invalidate the claim",async()=>{
  const f=fixture();
  const approval=await f.say("owner","/ready");
  await f.say("alex","/claim");
  approval.body="cancelled";
  await f.send(approval,"edited");
  assert.equal(f.phase(),"discussion");
  await f.say("owner","/ready");
  await f.say("alex","/claim");
  f.one.title="different scope";
  await f.sync();
  assert.equal(f.phase(),"discussion");
  assert.equal(await f.link(),"Discussion required");
});
test("a withdrawn claim, revoked maintainer access and closed issue stop review",async()=>{
  const f=fixture();
  await f.say("owner","/ready");
  const c=await f.say("alex","/claim");
  f.comments.delete(c.id);
  await f.send(c,"deleted");
  assert.equal(f.phase(),"ready");
  await f.say("alex","/claim");
  f.permissions.owner="triage";
  assert.equal(await f.link(),"Discussion required");
  assert.equal(f.phase(),"discussion");
  await f.say("lead","/ready");
  f.one.state="closed";
  await f.sync();
  assert.ok(!f.one.labels.some(l=>l.name.startsWith("status: ")));
  f.one.state="open";
  await f.sync();
  assert.equal(f.phase(),"discussion");
});
test("PR must reference one local issue and match the claimant, even after a draft",async()=>{
  const f=fixture();
  assert.equal(issueNumber("Issue: #1\nIssue: #2"),null);
  assert.equal(issueNumber("Issue: owner/repository#1"),null);
  assert.equal(issueNumber("Details\r\nIssue: #1\r\nMore"),1);
  assert.equal(await f.link({body:"Closes #1"}),"Discussion required");
  await f.say("owner","/ready");
  await f.say("pat","/claim");
  assert.equal(await f.link({body:"Issue: #1"}),"Discussion required");
  await f.say("owner","/release");
  await f.say("alex","/claim");
  await f.link({draft:true});
  assert.equal(f.phase(),"claimed");
  await f.link({draft:false});
  assert.equal(f.phase(),"review");
  assert.equal(await f.link({},6),"Discussion required");
  assert.equal(f.state().pr,5);
  await f.link({state:"closed"});
  assert.equal(f.phase(),"claimed");
  assert.equal(f.notes(5).length,1);
});
test("changing the linked issue clears the old review and checks the new one",async()=>{
  const f=fixture();
  const second=f.issue(2);
  await f.say("owner","/ready");
  await f.say("alex","/claim");
  await f.link();
  await f.say("lead","/ready",second);
  await f.say("alex","/claim",second);
  await f.link({body:"Issue: #2"});
  assert.equal(f.phase(1),"claimed");
  assert.equal(f.phase(2),"review");
});
test("only known docs and case files are exempt; check both sides of renames",async()=>{
  const f=fixture();
  assert.equal(lightweight([{filename:"README.md",previous_filename:"src/cli.mjs"}]),false);
  assert.equal(lightweight([{filename:"skill/SKILL.md"}]),false);
  assert.equal(lightweight([{filename:".github/workflows/foo.yml"}]),false);
  assert.equal(await f.link({body:"",files:[{filename:"test/cases/foo.json"}]}),"Closed or exempt");
  assert.equal(f.notes(5).length,0);
  assert.equal(await f.link({changed_files:2}),"Discussion required");
});
test("find an existing bot note across pages, never process PR commands",async()=>{
  const f=fixture();
  for(let i=0;i<101;i++)f.comment(1,"hello",user("dev"));
  await f.sync();
  await f.sync();
  assert.equal(f.notes(1).length,1);
  f.one.pull_request={};
  await f.say("lead","/ready");
  assert.equal(f.phase(),"discussion");
});

test("ordinary discussion does not reset approval, edited chat cannot become a command", async () => {
  const f = fixture();
  const chat = await f.say("lead", "Looks interesting.");
  chat.body = "/ready";
  await f.send(chat, "edited");
  assert.equal(f.notes(1).length, 0);
  await f.say("owner", "/ready");
  await f.say("alex", "/claim");
  await f.say("pat", "I can help.");
  assert.equal(f.phase(), "claimed");
  assert.equal(f.state().claim.login, "alex");
});

test("stale scope and cross-issue command deliveries cannot approve a new issue", async () => {
  const f = fixture();
  const old = structuredClone(f.one);
  f.one.body += " Changed scope.";
  const c = f.comment(1, "/ready", user("owner"));
  assert.equal(await f.send(c, "created", old), "Stale command");
  assert.equal(await f.send(c, "created", f.issue(2)), "Stale command");
  assert.equal(f.writes.length, 0);
});

test("fork signals require matching repository, head ref, SHA and workflow metadata", async () => {
  const f = fixture();
  await f.link({body:""});
  const count = f.writes.length;
  for (const change of [
    {event:"push"}, {path:"other.yml"}, {conclusion:"failure"}, {head_repository:{id:8}},
    {head_branch:"other"}, {head_sha:"old"}, {pull_requests:[{number:99}]},
    {display_title:"Contribution PR #5 /ready"}, {head_repository:null},
  ]) {
    assert.notEqual(await f.signal(5, change), "Discussion required");
    assert.equal(f.writes.length, count);
  }
  await f.say("owner","/ready");
  await f.say("alex","/claim");
  await f.link({body:"Issue: #1"});
  assert.equal(await f.signal(5, {pull_requests:[]}), "PR linked");
  assert.equal(f.phase(), "review");
});
