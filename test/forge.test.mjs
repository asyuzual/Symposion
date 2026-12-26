import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {SymposionStore} from "../src/store.mjs";
import {forge,forgeReuse} from "../src/forge.mjs";
import {books,record} from "../src/books.mjs";

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"forge-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new SymposionStore(path.join(root,"home"));
  const call=q=>forge(new SymposionStore(store.baseDir),root,q);
  const common={name:"delays",goal:"Audit delay",check:"flag if total delay increase reaches the limit",
    contract:{rows:"/rows",group:"/line",value:"/arrival",other:"/departure",filter:"/day"}};
  const rows=i=>[
    {line:"B",day:"Mon",arrival:1,departure:5},
    {line:"A",day:"Mon",arrival:12+i,departure:3},
    {line:"A",day:"Mon",arrival:7,departure:2},
    {line:"C",day:"Mon",arrival:30,departure:3},
    {line:"D",day:"Tue",arrival:i,departure:4}
  ];
  function write(i,data=rows(i)) {
    const file=i+".json";
    fs.writeFileSync(path.join(root,file),JSON.stringify({rows:data}));
    return file;
  }
  const sample=i=>({action:"observe",...common,receipt:"sample-"+i,file:write(i),
    params:{threshold:14+i,equals:"Mon"},
    expect:{groups:[
      {key:"A",n:2,value:14+i,pass:true},
      {key:"B",n:1,value:-4,pass:false},
      {key:"C",n:1,value:27,pass:true}
    ]}});
  const train=()=>{
    const a=call(sample(0)),b=call(sample(1)),c=call(sample(2));
    assert.equal(a.status,"collecting");
    assert.deepEqual(b.needed,["distinct-datasets","fresh-validation"]);
    assert.equal(c.status,"ready");
    return c;
  };
  const run=rev=>({...common,action:"run",rev,file:write(8),params:{threshold:4,equals:"Tue"}});
  return {root,store,call,common,rows,write,sample,train,run};
}

test("learns subtraction, grouping, sum and inclusive comparison, validates fresh data and generalizes",t=>{
  const {call,train,run,write,root,store}=fixture(t);
  const {program,rev,holdout}=train();
  assert.equal(program.transform,"sub");
  assert.equal(program.aggregate,"sum");
  assert.equal(program.comparison,"gte");
  assert.match(holdout,/^[a-f\d]{64}$/);
  const live=run(rev);
  const expect={groups:[{key:"D",value:4,n:1,pass:true}]};
  const answer=call({...live,expect});
  assert.deepEqual(answer.outputs,expect);
  assert.equal(answer.status,"verified");
  assert.equal(answer.calls,0);
  write(8,[{line:"Z",day:"Tue",arrival:3,departure:1}]);
  const fresh=call(live);
  assert.equal(fresh.status,"computed");
  assert.deepEqual(fresh.outputs.groups,[{key:"Z",value:2,n:1,pass:false}]);
  assert.notEqual(fresh.evidence,answer.evidence);
  const directory=path.join(store.baseDir,"forge");
  const text=fs.readFileSync(path.join(directory,fs.readdirSync(directory)[0]),"utf8");
  assert.doesNotMatch(text,/Mon|Tue|\.json|sample-0|Audit delay/);
  const other=path.join(root,"other");
  fs.mkdirSync(other);
  assert.throws(()=>forge(store,other,live),/revision/);
});

test("does not qualify on aliases, duplicate receipts, reordered inputs or unverified answers",t=>{
  const {call,write,sample,rows}=fixture(t);
  const a=sample(0),b=sample(1);
  const usage={input:500,cached:15,output:8};
  assert.throws(()=>call({...a,usage}),/independent/);
  const failed=call({...a,receipt:"failed",usage,observed:b.expect});
  assert.equal(failed.status,"rejected");
  assert.equal(call(a).examples,1);
  assert.equal(call(a).examples,1);
  assert.throws(()=>call({...b,receipt:a.receipt}),/receipt/);
  call(b);
  const duplicate={...a,receipt:"alias",file:write("dup",rows(0).reverse())};
  const result=call(duplicate);
  assert.equal(result.datasets,2);
  assert.equal(result.status,"collecting");
  assert.equal(call(sample(2)).status,"ready");
});

test("ambiguous observations request a boundary example and a separate validation case",t=>{
  const {call,sample}=fixture(t);
  const ambiguous=i=>{
    const q=sample(i);
    q.params.threshold--;
    return q;
  };
  for(const i of [0,1,2]){
    const result=call(ambiguous(i));
    assert.ok(result.candidates>=2);
    assert.ok(result.needed.includes("test-below-equal-above"));
  }
  const a=call(sample(3));
  assert.equal(a.candidates,1);
  assert.equal(a.status,"collecting");
  assert.ok(a.needed.includes("fresh-validation"));
  assert.equal(call(sample(4)).status,"ready");
});

test("rejects semantic drift, a stale pin and unexpected schema, then freezes a failed method",t=>{
  const {call,train,run,sample}=fixture(t);
  const {rev}=train();
  const q=run(rev);
  assert.throws(()=>call({...q,rev:"old"}),/revision/);
  assert.throws(()=>call({...q,check:"strictly greater than"}),/contract changed/);
  assert.throws(()=>call({...q,goal:"other"}),/contract changed/);
  assert.throws(()=>call({...q,params:{threshold:2,equals:false}}),/contract changed/);
  assert.throws(()=>call({...q,contract:{...q.contract,value:"/arrival2"}}),/contract changed/);
  const fail=call({...q,expect:sample(0).expect});
  assert.equal(fail.status,"conflict");
  assert.ok(!fail.outputs);
  assert.throws(()=>call(q),/revision/);
  assert.equal(call({action:"inspect",name:q.name}).status,"conflict");
});

test("conflicting labels, unsafe data, unsupported operations and traversal fail closed",t=>{
  const {call,sample,write,rows,root}=fixture(t);
  const q=sample(0);
  assert.throws(()=>call({...q,file:"../outside.json"}),/workspace-relative/);
  assert.throws(()=>call({...q,exec:"echo"}));
  assert.throws(()=>call({...q,contract:{...q.contract,op:"eval"}}));
  assert.throws(()=>call({...q,file:write("bad",[{line:"x"}])}),/safe integer/);
  const file=write("sensitive",[{...rows(0)[0],line:"sk-"+"x".repeat(30)}]);
  assert.throws(()=>call({...q,file}),/nonsensitive/);
  fs.writeFileSync(path.join(root,file),'{"rows":[], "rows":[]}');
  assert.throws(()=>call({...q,file}),/unique/);
  call(q);
  const bad=sample(1);
  bad.expect.groups[0].pass=false;
  assert.equal(call(bad).status,"conflict");
});

test("links a witnessed model result to its original receipt without charging the model twice",t=>{
  const {call,sample,root,store}=fixture(t);
  const q=sample(0),usage={input:100,cached:12,output:5};
  record(store,root,{goal:q.goal,kind:"model",receipt:"direct",usage});
  const r=call({...q,observed:q.expect,ref:"direct"});
  assert.equal(r.status,"collecting");
  assert.throws(()=>call({...sample(1),observed:sample(1).expect,ref:"direct"}),/assessed/);
  assert.equal(books(store,root,{action:"report"}).operations.count,1);
});

test("observed direct work leads to build, validation, economic reuse and external pause",t=>{
  const {call,run,sample,store,root,common,write}=fixture(t);
  const observe=i=>{
    const q=sample(i);
    return call({...q,usage:{input:900,cached:100,output:100},observed:q.expect});
  };
  assert.equal(observe(0).decision,"watch");
  assert.equal(observe(1).decision,"build");
  const {rev,decision}=observe(2);
  assert.equal(decision,"watch");
  const inspect=()=>call({action:"inspect",name:common.name});
  const query={...run(rev),receipt:"live",usage:{input:1,cached:0,output:2},
    expect:{groups:[{key:"D",value:4,n:1,pass:true}]}};
  const a=call(query);
  assert.equal(a.replay,false);
  assert.equal(call(query).receipt,a.receipt);
  assert.throws(()=>call({...query,file:write(9)}),/receipt/);
  assert.equal(inspect().decision,"reuse");
  const replay=call({...query,receipt:"repeated"});
  assert.equal(replay.replay,true);
  const training=sample(0);
  assert.equal(call({...query,file:training.file,receipt:"training",params:training.params,
    expect:training.expect}).replay,true);
  const {opportunity}=inspect();
  assert.equal(opportunity.verified,1);
  assert.equal(opportunity.all.avoided,1000);
  assert.equal(opportunity.all.investment,6);
  const unchecked=call({...run(rev),file:write(9),receipt:"unchecked",usage:query.usage});
  assert.equal(unchecked.status,"computed");
  assert.equal(inspect().decision,"watch");
  record(store,root,{goal:common.goal,check:common.check,kind:"verify",ref:unchecked.receipt,
    quality:"fail",receipt:"new-verdict",rev});
  assert.equal(inspect().status,"conflict");
  assert.throws(()=>call(run(rev)),/paused/);
});

test("name-based chat execution reuses the selected schema and checks the optional revision",t=>{
  const {root,store,run,train}=fixture(t);
  const {rev}=train();
  const {file,params,name}=run(rev);
  const call=extra=>forgeReuse(store,root,{name,file,params,...extra});
  assert.equal(call({rev}).outputs.groups[0].value,4);
  assert.equal(call({}).rev,rev);
  assert.throws(()=>call({rev:"other"}),/revision/);
  assert.throws(()=>call({params:{...params,equals:1}}),/type/);
});
