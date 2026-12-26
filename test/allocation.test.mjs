import test from "node:test";
import assert from "node:assert/strict";
import { allocationSchema, solveAllocation } from "../src/allocation.mjs";

const sample = {
  matrix: [[[10,5,3],[8,9]], [[7,2],[6,3]]], min: [1,1], max: [1,1],
  apart: [[0,1]], max_tokens: 20, max_ms: 10, objective: "tokens", verify: [0,1],
};
test("assignment checks are independent of the optimum and costs include cached input exactly once", () => {
  const before = structuredClone(sample);
  const result = solveAllocation({...sample,frontier:true});
  assert.deepEqual(result,{
    status:"optimal", objective:"tokens", feasible:2, optimalCount:1, frontierCount:2,
    best:{assignment:[1,0], tokens:15, uncached:15, ms:9, workerMs:[2,9], counts:[1,1]},
    verified:{valid:true,assignment:[0,1],tokens:16,uncached:13,ms:5,workerMs:[5,3],counts:[1,1]},
  });
  for (const objective of ["ms","uncached"]) {
    const r = solveAllocation({...sample,objective,max_uncached:13,worker_ms:[5,3],verify:[1,0]});
    assert.equal(r.feasible,1);
    assert.deepEqual(r.best.assignment,[0,1]);
    assert.deepEqual(r.verified,{valid:false});
  }
  assert.deepEqual(sample,before);
});

test("limits are inclusive, null is unavailable, and a zero-cost tie counts both assignments", () => {
  const matrix = [[[0,0],[0,0]],[[0,0],[0,0]],[[0,0],null]];
  const r = solveAllocation({matrix,apart:[[1,0],[0,1]],max_tokens:0,max_ms:0,frontier:true,verify:[0,1,1]});
  assert.deepEqual(r.best.assignment,[0,1,0]);
  assert.deepEqual([r.feasible,r.optimalCount,r.frontierCount],[2,2,2]);
  assert.equal(r.verified.valid,false);
  for (const args of [{max_tokens:14},{max_ms:4},{max_uncached:12},{worker_ms:[1,10]},
    {min:[2,1],max:[2,1]}, {max:[0,1],min:[0,0]}, {matrix:[[null,null],sample.matrix[1]]}]) {
    assert.deepEqual(solveAllocation({...sample,...args,frontier:true}),{
      status:"infeasible", objective:"tokens", feasible:0, optimalCount:0, frontierCount:0,
      best:null, verified:{valid:false},
    });
  }
});

test("malformed or unsafe inputs fail without invoking supplied properties", () => {
  const args = {matrix:[[[1,1]]]};
  const cellLimit = Math.floor(Number.MAX_SAFE_INTEGER/24);
  const getter = () => assert.fail("read accessor");
  const badCell = Object.defineProperty([1,1],"0",{get:getter});
  for (const invalid of [null,[],{}, {unknown:true}, {matrix:[]},{matrix:Array(2)},
    {matrix:[[[0,0]],[]]}, {matrix:[Array(9).fill(null)]}, {matrix:Array(25).fill([null])},
    ...[[0],[1,2,3,4],[-1,0],[0,1,1],[0,1,null],[cellLimit+1,0],[1,Infinity],[1,.5],["4",0],badCell]
      .map(cell=>({matrix:[[cell]]})),
    {max_ms:Number.MAX_SAFE_INTEGER+1},{max_tokens:-1},{max_uncached:null},{frontier:0},
    {min:[2],max:[1]},{min:[]},{worker_ms:[-1]},{apart:[[0,0]]},{apart:[[0,1]]},
    {verify:[1]},{verify:[]},{verify:[null]},{objective:"min"},{objective:undefined}]) {
    const input = invalid && Object.keys(invalid).length ? {...args,...invalid} : invalid;
    assert.throws(()=>solveAllocation(input),/Invalid allocation/);
  }
  assert.throws(()=>solveAllocation(Object.defineProperty({},"matrix",{get:getter})),/Invalid allocation/);
  assert.equal(allocationSchema.additionalProperties,false);
  const matrix=Array.from({length:24},()=>[[cellLimit,cellLimit,cellLimit]]);
  const {best}=solveAllocation({matrix});
  assert.deepEqual([best.tokens,best.ms,best.uncached],[24*cellLimit,24*cellLimit,0]);
});

test("node and frontier caps never publish a partial winner or partial counts", () => {
  const matrix=Array.from({length:20},()=>[[1,2],[1,2]]);
  for (const frontier of [false,true]) {
    const result=solveAllocation({matrix,frontier,verify:Array(20).fill(0)});
    assert.equal(result.status,"limit");
    assert.equal(result.reason,frontier?"frontier":"nodes");
    assert.deepEqual([result.feasible,result.optimalCount,result.best],[null,null,null]);
    assert.equal(result.verified.valid,true);
    assert.equal("frontierCount" in result,false);
  }
});

// Independent mixed-radix enumeration, with no prefix pruning or mutable totals.
function brute(a) {
  const {matrix,min,max,worker_ms,apart,max_ms,max_tokens,max_uncached}=a;
  const sum=xs=>xs.reduce((s,x)=>s+x,0);
  const rows=[];
  for(let i=0;i<3**matrix.length;i++) {
    const assignment=matrix.map((_,j)=>Math.floor(i/3**(matrix.length-1-j))%3);
    if(apart.some(([x,y])=>assignment[x]===assignment[y])) continue;
    const cells=assignment.map((w,j)=>matrix[j][w]);
    if(cells.includes(null)) continue;
    const group=min.map((_,j)=>cells.filter((_,k)=>assignment[k]===j));
    const workerMs=group.map(g=>sum(g.map(x=>x[1])));
    const counts=group.map(g=>g.length);
    if(counts.some((k,j)=>k<min[j] || k>max[j] || workerMs[j]>worker_ms[j])) continue;
    const tokens=sum(cells.map(c=>c[0])), uncached=tokens-sum(cells.map(c=>c[2]??0));
    const ms=Math.max(...workerMs);
    if(tokens<=max_tokens && uncached<=max_uncached && ms<=max_ms)
      rows.push({assignment,tokens,uncached,ms,workerMs,counts});
  }
  return rows;
}

test("independent exhaustive search agrees on assignments, tied minima and Pareto counts", () => {
  const fields=["tokens","uncached","ms"];
  for(let seed=0;seed<36;seed++) {
    const matrix=Array.from({length:5},(_,i)=>fields.map((_,j)=>{
      const v=(seed*13+i*17+j*11+i*j*7)%31;
      return v%13 ? [v+1,(v*11)%17,v%7] : null;
    }));
    const opts={matrix,min:[seed%2,1,0],max:[2,3,3],apart:[[0,2],[3,1]],
      max_tokens:95,max_uncached:76,max_ms:29,worker_ms:[26,28,31],frontier:true,objective:fields[seed%3]};
    const feasible=brute(opts);
    const low=Math.min(...feasible.map(r=>r[opts.objective]));
    const winners=feasible.filter(r=>r[opts.objective]===low);
    const survivors=feasible.filter(r=>!feasible.some(q=>fields.every(k=>q[k]<=r[k]) && fields.some(k=>q[k]<r[k])));
    const actual=solveAllocation(opts);
    assert.equal(actual.feasible,feasible.length);
    assert.equal(actual.frontierCount,survivors.length);
    assert.equal(actual.optimalCount,winners.length);
    assert.deepEqual(actual.best,winners[0]??null);
  }
});

test("scenarios only share base fields and use an immutable cost matrix",()=>{
  const scenarios=[{}, {fixed:[[0,0]]}, {max_ms:4}, {objective:"uncached"}, {fixed:[[1,1],[0,1]]}];
  const input={...sample,scenarios};
  const frozen=structuredClone(input);
  const r=solveAllocation(input);
  assert.deepEqual(input,frozen);
  assert.equal(r.status,"complete");
  assert.deepEqual(r.results.map(x=>x.feasible),[2,1,0,2,0]);
  assert.deepEqual(r.results[0],solveAllocation(sample));
  assert.equal(r.results[1].best.tokens,16);
  assert.equal(r.results[3].best.uncached,13);
  assert.equal(r.results[4].verified.valid,false);
  for(const scenarios of [[{scenarios:[]}],[{matrix:sample.matrix}],[{unknown:1}],[],[null],null,0,Array(17).fill({}),
    ...[[[1,0],[1,1]],[[0,2]],[[2,0]],[[1.2,0]],["A"],null].map(fixed=>[{fixed}])])
    assert.throws(()=>solveAllocation({...sample,scenarios}),/Invalid allocation/);
  const matrix=Array(18).fill([[1,1],[1,1]]);
  const capped=solveAllocation({matrix,scenarios:[{max_ms:2},{}]});
  assert.equal(capped.status,"limit");
  assert.deepEqual(capped.results.map(x=>x.status),["infeasible","limit"]);
});
