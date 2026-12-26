// Conservative lower bound on future use. Quantities are tokens, never prices.
import {usageRow} from "./meter.mjs";
const valid=(x,m=1e6)=>Number.isSafeInteger(x)&&x>=0&&x<=m;
const check=(ok)=>{if(!ok)throw new Error("Invalid investment model. Supply safe counts, quality evidence and conservative usage.");};
function exact(x,fields){
  check(x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).every(k=>fields.split(" ").includes(k)));
}
function amount(x){
  exact(x,"input cached output");
  return usageRow(x);
}
export function invest(q){
  exact(q,"baseline runs target_bp options sunk");
  const base=amount(q.baseline),runs=q.runs,limit=q.target_bp===undefined?1000:q.target_bp;
  check(base.total>0&&valid(runs)&&runs>0&&valid(limit,10000)&&limit>0);
  const sunk=q.sunk===undefined?{total:0,net:0}:amount(q.sunk);
  check(Array.isArray(q.options)&&q.options.length>0&&q.options.length<=8);
  const seen=new Set();
  const metric=(b,c,p,s,risk)=>{
    if([b,c,p,s].includes(null))return null;
    // Charge an entire direct rerun for each possible fallback, rounded up.
    const volume=BigInt(runs),direct=BigInt(b)*volume;
    const extra=(volume*BigInt(risk)+9999n)/10000n;
    const future=BigInt(c)+BigInt(p)*volume+BigInt(b)*extra,all=future+BigInt(s);
    const ceiling=direct*BigInt(limit)/10000n;
    check([all,direct,extra].every(x=>Number.isSafeInteger(Number(x))));
    return {direct:Number(direct),future:Number(future),all:Number(all),fallbacks:Number(extra),
      saved:Number(direct-future),ceiling:Number(ceiling),passes:all<=ceiling};
  };
  const choices=q.options.map(o=>{
    exact(o,"id kind setup per_run risk_bp passed tested");
    check(typeof o.id==="string"&&/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(o.id)&&!seen.has(o.id));
    seen.add(o.id);
    check(["reuse","adapt","build"].includes(o.kind)&&valid(o.risk_bp,10000)&&
      valid(o.passed)&&valid(o.tested)&&o.passed<=o.tested);
    const setup=amount(o.setup),per=amount(o.per_run);
    const all=metric(base.total,setup.total,per.total,sunk.total,o.risk_bp);
    const net=metric(base.net,setup.net,per.net,sunk.net,o.risk_bp);
    const reason=!o.tested||o.passed!==o.tested?"quality":!net?"unknown_cache":
      all.saved<=0||net.saved<=0?"no_savings":o.kind!=="reuse"&&(!all.passes||!net.passes)?"target":"eligible";
    return {id:o.id,kind:o.kind,all,net,reason};
  });
  const rank={reuse:0,adapt:1,build:2};
  const best=choices.filter(x=>x.reason==="eligible").sort((a,b)=>a.all.future-b.all.future||
    a.net.future-b.net.future||rank[a.kind]-rank[b.kind]||a.id.localeCompare(b.id))[0];
  return {decision:best?.kind??"direct",chosen:best?.id??null,runs,target_bp:limit,
    meetsTarget:!!(best?.all.passes&&best?.net.passes),choices};
}
