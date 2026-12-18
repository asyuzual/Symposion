import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAgyModels, listCodexModels, createModelCatalog } from "../src/models.mjs";
import { createUiServer } from "../src/ui-server.mjs";

function fixture(t, source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "symposion-models-"));
  const bin = path.join(root, "fake.mjs");
  fs.writeFileSync(bin, "#!/usr/bin/env node\n" + source, { mode: 0o700 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, bin };
}
test("agy model listing preserves exact variants, order and labels", () => {
  assert.deepEqual(parseAgyModels("MODEL ID  DISPLAY NAME\n\x1b[32mgemini-4-neon-xhigh\x1b[0m  Gemini 4 Neon (XHigh)\nclaude-opus-5-5-medium  Claude Opus (Medium)\ngemini-4-neon-xhigh  Duplicate\n  Warning: no inference"), [
    {id:"gemini-4-neon-xhigh",label:"Gemini 4 Neon (XHigh)"},
    {id:"claude-opus-5-5-medium",label:"Claude Opus (Medium)"}
  ]);
});
test("Codex app-server only performs initialization and paginated model/list", async t => {
  const {bin}=fixture(t,`
import readline from "node:readline";
import assert from "node:assert/strict";
assert.deepEqual(process.argv.slice(2),["app-server","--listen","stdio://"]);
assert.equal(process.env.OPENAI_API_KEY,undefined);
let initialized=false;
for await(const line of readline.createInterface({input:process.stdin})){
  const m=JSON.parse(line);
  if(m.method==="initialize")console.log(JSON.stringify({id:m.id,result:{}}));
  else if(m.method==="initialized")initialized=true;
  else if(m.method==="model/list"){
    assert.ok(initialized);
    assert.equal(m.params.includeHidden,false);
    console.log(JSON.stringify({id:m.id,result:m.params.cursor?{data:[{id:"model-two",displayName:"Two"}],nextCursor:null}:{data:[{model:"model-one",displayName:"One"},{model:"hidden",hidden:true}],nextCursor:"next"}}));
  } else process.exit(3);
}`);
  const old=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY="test-sentinel";
  t.after(()=>{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old});
  assert.deepEqual(await listCodexModels(bin),[{id:"model-one",label:"One"},{id:"model-two",label:"Two"}]);
});
test("a hung client is bounded and does not trigger inference",async t=>{
  const {bin}=fixture(t,'setInterval(()=>{},1000)');
  await assert.rejects(listCodexModels(bin,{timeoutMs:100}),/timed out/);
});
test("catalog deduplicates in-flight requests, caches by runtime and refreshes explicitly",async()=>{
  let calls=0;
  const list=createModelCatalog({load:async runtime=>({runtime,models:[{id:"m"+(++calls)}]})});
  const [a,b]=await Promise.all([list("codex"),list("codex",true)]);
  assert.deepEqual(a,b);
  assert.equal((await list("codex")).models[0].id,"m1");
  assert.equal((await list("codex",true)).models[0].id,"m2");
  assert.equal((await list("claude")).models[0].id,"m3");
  assert.equal((await list("community")).source,"unavailable");
});
test("local model endpoint only invokes the official listing command and strips keys",async t=>{
  const {root,bin}=fixture(t,`
import assert from "node:assert/strict";
assert.deepEqual(process.argv.slice(2),["models"]);
assert.equal(process.env.GEMINI_API_KEY,undefined);
console.log("gemini-4-neon-high  Gemini 4 Neon (High)");
`);
  const env={SYMPOSION_AGY_BIN:bin,GEMINI_API_KEY:"sentinel"};
  for(const [k,v] of Object.entries(env)){const old=process.env[k];process.env[k]=v;t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});}
  const server=createUiServer({baseDir:root,port:0});
  const {url}=await server.listen();t.after(()=>server.close());
  const post=(runtime,origin=url)=>fetch(url+"/api/models",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({runtime})});
  assert.equal((await post("antigravity","https://evil.example")).status,403);
  const data=await (await post("antigravity")).json();
  assert.deepEqual(data.models,[{id:"gemini-4-neon-high",label:"Gemini 4 Neon (High)"}]);
  assert.equal(data.source,"client");
  assert.equal((await post("--fake")).status,200); // unknown adapter never launches a process
  assert.equal((await post("../fake")).status,400);
});
