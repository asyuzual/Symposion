import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createUiServer } from "../src/ui-server.mjs";
import { WEB_ORIGIN, HYBRID_PROTOCOL, createPairing } from "../src/hybrid.mjs";

test("Hybrid protocol: exact origin, private-network preflight, single-use pairing and revocation", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "symposion-hybrid-"));
  const ui = createUiServer({baseDir:home, port:0, hybrid:true});
  const {url} = await ui.listen();
  const remote = (route, options={}) => fetch(url+route, {...options, headers:{Origin:WEB_ORIGIN,...options.headers}});
  const post = (route, data, headers={}) => remote(route,{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(data)});
  try {
    const preflight = await remote("/api/rooms",{method:"OPTIONS",headers:{"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization, content-type","Access-Control-Request-Private-Network":"true"}});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get("access-control-allow-origin"),WEB_ORIGIN);
    assert.equal(preflight.headers.get("access-control-allow-private-network"),"true");
    assert.equal((await remote("/api/rooms",{headers:{Origin:"https://evil.example"}})).status,403);
    assert.equal((await remote("/api/rooms",{headers:{Origin:"null"}})).status,403);
    assert.equal((await remote("/api/rooms")).status,401);
    assert.equal((await remote("/pair")).status,403);
    assert.equal((await fetch(url+"/api/rooms",{headers:{"Sec-Fetch-Site":"cross-site"}})).status,403);
    assert.equal(await new Promise((resolve,reject)=>http.get(url+"/api/rooms",{headers:{Host:"evil.example"}},res=>{res.resume();resolve(res.statusCode);}).on("error",reject)),403);
    assert.equal((await remote("/api/hybrid/health")).status,200);
    const localPair=await fetch(url+"/pair");
    assert.equal(localPair.headers.get("access-control-allow-origin"),null);
    const code=(await localPair.text()).match(/<code>([a-f0-9]{24})<\/code>/)[1];
    assert.equal((await post("/api/hybrid/pair",{code,protocol:999})).status,409);
    assert.equal((await post("/api/hybrid/pair",{code:"0".repeat(24),protocol:HYBRID_PROTOCOL})).status,401);
    const pair=await post("/api/hybrid/pair",{code,protocol:HYBRID_PROTOCOL});
    assert.equal(pair.status,200);
    const {token}=await pair.json();
    const auth={Authorization:"Bearer "+token};
    assert.equal((await post("/api/hybrid/pair",{code,protocol:HYBRID_PROTOCOL})).status,401);
    assert.equal((await remote("/api/rooms",{headers:auth})).status,200);
    assert.equal((await remote("/api/rooms",{method:"OPTIONS",headers:{"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"x-unknown"}})).status,403);
    const created = await post("/api/rooms",{id:"hybrid-fixture",goal:"Offline test",workspace:home},auth);
    assert.equal(created.status,201);
    const {room}=await created.json();
    assert.equal((await remote("/api/rooms/"+room.id+"/export",{headers:auth})).status,200);
    assert.equal((await remote("/api/rooms/"+room.id+"/export")).status,401);
    assert.equal((await remote("/api/rooms",{headers:{...auth,Origin:"https://evil.example"}})).status,403);
    assert.equal((await post("/api/hybrid/disconnect",{},auth)).status,200);
    assert.equal((await remote("/api/rooms",{headers:auth})).status,401);
    assert.equal((await fetch(url+"/api/rooms")).status,200);
  } finally { await ui.close(); await rm(home,{recursive:true,force:true}); }
});

test("Pairing expires and a new pairing replaces the previous bearer", () => {
  let now=0;
  const pairing=createPairing(WEB_ORIGIN,{now:()=>now,codeTTL:10,tokenTTL:20});
  const old=pairing.code(); now=11;
  assert.equal(pairing.pair(old,HYBRID_PROTOCOL).status,401);
  const one=pairing.pair(pairing.code(),HYBRID_PROTOCOL);
  assert.equal(pairing.authorized("Bearer "+one.token),true);
  const two=pairing.pair(pairing.code(),HYBRID_PROTOCOL);
  assert.equal(pairing.authorized("Bearer "+one.token),false);
  now=32; assert.equal(pairing.authorized("Bearer "+two.token),false);
});

test("Static build has exact loopback CSP, no local directory, and matching script hash", async () => {
  const { renderSalonHtml } = await import("../src/ui-page.mjs");
  const { createHash } = await import("node:crypto");
  const html=renderSalonHtml({hybrid:true,baseDir:"/private/do-not-publish"});
  assert.match(html,/data-hybrid="1"/);
  assert.match(html,/connect-src 'self' http:\/\/127\.0\.0\.1:4321;/);
  assert.doesNotMatch(html,/\/private\/do-not-publish/);
  const script=html.split("<script>")[1].split("</script>")[0];
  assert.ok(html.includes("sha256-"+createHash("sha256").update(script).digest("base64")));
  assert.doesNotThrow(()=>new Function(script));
  assert.match(renderSalonHtml(),/connect-src 'self';/);
});

test("Hybrid disabled by default and preflight cannot authorize arbitrary headers", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"symposion-hybrid-default-"));
  const ui=createUiServer({baseDir:home,port:0});
  const {url}=await ui.listen();
  try {
    const res=await fetch(url+"/api/hybrid/health",{headers:{Origin:WEB_ORIGIN}});
    assert.equal(res.status,403);assert.equal(res.headers.get("access-control-allow-origin"),null);
    assert.equal((await fetch(url+"/pair")).status,404);
  } finally {await ui.close();await rm(home,{recursive:true,force:true});}
  assert.throws(()=>createPairing("https://example.com/path"));
  assert.throws(()=>createPairing("http://example.com"));
});
