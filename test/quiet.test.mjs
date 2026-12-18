import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderSalonHtml } from "../src/ui-page.mjs";
import { createUiServer } from "../src/ui-server.mjs";

test("Quiet ships a complete local page with a matching script hash and live routes", () => {
  const html = renderSalonHtml({baseDir:'A"<b>&$&'});
  const script = html.split("<script>")[1].split("</script>")[0];
  const hash = createHash("sha256").update(script).digest("base64");
  assert.ok(html.includes("script-src 'sha256-" + hash + "'"));
  assert.ok(html.includes('title="A&quot;&lt;b&gt;&amp;$&amp;"'));
  assert.match(html, /connect-src 'self'/);
  assert.match(html, /data:font\/woff;base64,/);
  assert.doesNotMatch(html, /installDemo|review-preview\.md|Offline preview|backdrop-filter:\s*blur/);
  assert.match(script, /new EventSource\("\/api\/events"\)/);
  assert.match(script, /startViewTransition/);
  const ids = Array.from(html.split("<script>")[0].matchAll(/\bid="([^"]+)"/g), m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for (const id of ["noteDecisions","historyView","palette","btnRefreshDoctor","btnApplySetup","btnExportMd"]) {
    assert.ok(ids.includes(id), id);
  }
});

test("Full-text search includes message bodies, stays private to loopback and returns only room ids", async t=>{
  const baseDir=mkdtempSync(join(tmpdir(),"quiet-search-"));
  const app=createUiServer({baseDir,port:0});
  const {url}=await app.listen();
  t.after(async()=>{await app.close();rmSync(baseDir,{recursive:true,force:true});});
  for(const id of ["first","second"])app.store.createRoom({id,goal:"Discuss "+id,workspace:baseDir});
  app.store.postMessage("first",{from:"author",body:"Sensitive project note"});
  app.store.postMessage("second",{from:"reviewer",body:"A different note"});
  const search=(query,origin=url)=>fetch(url+"/api/search",{
    method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({query})
  });
  assert.deepEqual(await (await search("FIRST sensitive")).json(),{ids:["first"]});
  assert.deepEqual(await (await search("reviewer note")).json(),{ids:["second"]});
  assert.deepEqual(await (await search("   ")).json(),{ids:[]});
  assert.equal((await search("note","https://example.org")).status,403);
  assert.equal((await search("a".repeat(513))).status,400);
  assert.doesNotMatch(await (await fetch(url+"/api/rooms")).text(),/Sensitive project note/);
});

test("Quiet renders real pinned content and a single complete decision with a source link", async t=>{
  const baseDir=mkdtempSync(join(tmpdir(),"quiet-notes-"));
  const app=createUiServer({baseDir,port:0});
  const {url}=await app.listen();
  t.after(async()=>{await app.close();rmSync(baseDir,{recursive:true,force:true});});
  app.store.createRoom({id:"notes",goal:"Notes",workspace:baseDir});
  app.store.pinContext("notes",{kind:"note",note:"Shared <context>"});
  const long="First line\n"+"A".repeat(170)+" final line";
  app.store.postMessage("notes",{from:"human",intent:"decision",body:long});
  const data=await (await fetch(url+"/api/rooms/notes")).json();
  const html=await (await fetch(url)).text();
  const script=html.split("<script>")[1].split("</script>")[0];
  const elements=new Map();
  const get=id=>{
    if(!elements.has(id))elements.set(id,{style:{},value:"",dataset:{},setAttribute(){},addEventListener(){},querySelectorAll:()=>[]});
    return elements.get(id);
  };
  const document={documentElement:{dataset:{}},getElementById:get,querySelectorAll:()=>[],addEventListener(){}};
  const render=new Function("document","fetch","EventSource","matchMedia",script+"\nreturn renderBanquet;")(
    document,async()=>({ok:true,json:async()=>({})}),class {addEventListener(){}},()=>({matches:false}));
  render(data);
  assert.equal((get("decisionList").innerHTML.match(/data-turn="0"/g)||[]).length,1);
  assert.ok(get("decisionList").innerHTML.includes(long));
  assert.match(get("marginaliaPins").innerHTML,/Shared &lt;context&gt;/);
  assert.equal(get("btnExportMd").href,"/api/rooms/notes/export");
  const markdown=await fetch(url+get("btnExportMd").href);
  assert.match(markdown.headers.get("content-disposition"),/notes-BANQUET.md/);
  assert.match(await markdown.text(),/final line/);
});
