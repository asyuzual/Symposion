// A worker runs its jobs serially. Different workers start together.
// All per-cell sums fit in a safe integer even on a one-worker assignment.
const JOBS = 24, WORKERS = 8, NODES = 250_000, POINTS = 2048;
const CELL = Math.floor(Number.MAX_SAFE_INTEGER / JOBS);
const integer = { type: "integer", minimum: 0 };
const vector = (maxItems, items = integer, minItems = 1) => ({ type: "array", minItems, maxItems, items });
const objectives = ["tokens", "uncached", "ms"];
export const allocationSchema = {
  type: "object", required: ["matrix"], additionalProperties: false,
  description: "Local exact assignment. Zero-based jobs × workers. Costs [total tokens, ms, cached tokens?] or null.",
  properties: {
    matrix: vector(JOBS, vector(WORKERS, { ...vector(3, { ...integer, maximum: CELL }, 2), type: ["array","null"] })),
    min: vector(WORKERS), max: vector(WORKERS), worker_ms: vector(WORKERS),
    apart: { ...vector(JOBS*(JOBS-1)/2, vector(2, integer, 2), 0), description: "Job pairs requiring different workers." },
    max_tokens: integer, max_uncached: integer, max_ms: integer,
    objective: { type: "string", enum: objectives }, verify: vector(JOBS), frontier: { type: "boolean" },
  },
};

// Batch counterfactuals share one immutable matrix. Each row replaces
// complete constraint fields and can pin individual jobs to one worker.
const {matrix:matrixField,...scenarioFields}=allocationSchema.properties;
allocationSchema.properties.scenarios=vector(16,{
  type:"object",additionalProperties:false,properties:{
    ...scenarioFields, fixed:vector(JOBS,vector(2,integer,2),0),
  },
});

function requireValue(ok, field) {
  if (!ok) throw new Error("Invalid allocation " + field + ".");
}
const uint = (n, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const data = (o,k) => Object.hasOwn(Object.getOwnPropertyDescriptor(o,k) ?? {}, "value");
function array(a, field, min, max = min) {
  requireValue(Array.isArray(a) && Object.getPrototypeOf(a) === Array.prototype && a.length >= min && a.length <= max &&
    Reflect.ownKeys(a).length === a.length + 1, field);
  for (let i=0; i<a.length; i++) requireValue(data(a,i),field);
}

function checkFields(args,fields) {
  requireValue(args && [Object.prototype,null].includes(Object.getPrototypeOf(args)) &&
    Reflect.ownKeys(args).every(k=>Object.hasOwn(fields,k) && data(args,k) && args[k]!==undefined),"fields");
}

function prepare(args) {
  checkFields(args,allocationSchema.properties);
  requireValue(Object.hasOwn(args,"matrix"),"fields");
  const a = Object.assign(Object.create(null),args);
  const { matrix, apart = [], objective = "tokens", frontier = false } = a;
  array(matrix,"matrix",1,JOBS);
  array(matrix[0],"row",1,WORKERS);
  const n = matrix.length, w = matrix[0].length;
  for (const row of matrix) {
    array(row,"row",w);
    for (const cell of row) {
      if (cell === null) continue;
      array(cell,"cell",2,3);
      requireValue(cell.every(v=>uint(v,CELL)) && (cell[2] ?? 0) <= cell[0],"cell");
    }
  }
  const blocked = Array(n).fill(0);
  array(apart,"apart",0,allocationSchema.properties.apart.maxItems);
  for (const pair of apart) {
    array(pair,"pair",2);
    const [i,j]=pair;
    requireValue(uint(i,n-1) && uint(j,n-1) && i!==j,"pair");
    blocked[Math.max(i,j)] |= 1 << Math.min(i,j);
  }
  for (const k of ["max_tokens","max_uncached","max_ms"]) {
    if (a[k] === undefined) a[k] = Infinity;
    else requireValue(uint(a[k]),k);
  }
  for (const k of ["min","max","worker_ms","verify"]) {
    if (a[k] === undefined) continue;
    array(a[k],k,k==="verify"?n:w);
    requireValue(a[k].every(v=>uint(v,k==="verify"?w-1:undefined)),k);
  }
  const min = a.min ?? Array(w).fill(0), max = a.max ?? Array(w).fill(Number.MAX_SAFE_INTEGER);
  requireValue(min.every((v,j)=>v<=max[j]),"min/max");
  requireValue(objectives.includes(objective) && typeof frontier==="boolean","options");
  return { ...a, n, w, min, max, blocked, objective, frontier };
}

export function solveAllocation(args) {
  const base=prepare(args);
  if (base.scenarios===undefined) return solve(base);
  array(base.scenarios,"scenarios",1,16);
  const {scenarios,...common}=args;
  const plans=scenarios.map(row=>{
    checkFields(row,allocationSchema.properties.scenarios.items.properties);
    const {fixed=[],...overrides}=row;
    array(fixed,"fixed",0,base.n);
    const locked=new Set(), matrix=base.matrix.slice();
    for (const pair of fixed) {
      array(pair,"fixed",2);
      const [i,j]=pair;
      requireValue(uint(i,base.n-1) && uint(j,base.w-1) && !locked.has(i),"fixed");
      locked.add(i);
      matrix[i]=matrix[i].map((cell,index)=>index===j ? cell : null);
    }
    return prepare({...common,...overrides,matrix});
  });
  const results=plans.map(solve);
  return {status:results.some(x=>x.status==="limit")?"limit":"complete",results};
}

function solve({matrix,n,w,min,max,blocked,objective,frontier,verify,max_tokens,max_uncached,max_ms,worker_ms}) {
  const deadline = min.map((_,j)=>Math.min(max_ms,worker_ms?.[j] ?? Infinity));
  const totals = { objective };
  let best=null, feasible=0, optimalCount=0, visited=0;
  const points = [];

  function enumerate(fixed) {
    const counts=Array(w).fill(0), workerMs=Array(w).fill(0), masks=Array(w).fill(0);
    const assignment=Array(n);
    function visit(i,tokens,uncached,ms,needed) {
      if (!fixed && ++visited>NODES) return "nodes";
      if (needed>n-i) return;
      if (i===n) {
        const snapshot = () => ({assignment:[...assignment], tokens, uncached, ms, workerMs:[...workerMs], counts:[...counts]});
        if (fixed) { totals.verified={valid:true,...snapshot()}; return; }
        feasible++;
        if (frontier) {
          if (feasible>POINTS) return "frontier";
          points.push([tokens,uncached,ms]);
        }
        const cost = objective==="tokens" ? tokens : objective==="uncached" ? uncached : ms;
        // Ascending columns give the lexicographically first minimum.
        if (!best || cost<best[objective]) { best=snapshot(); optimalCount=1; }
        else if (cost===best[objective]) optimalCount++;
        return;
      }
      for (let j=0; j<w; j++) {
        if (fixed && fixed[i]!==j) continue;
        const cell=matrix[i][j];
        if (!cell || counts[j]>=max[j] || (masks[j]&blocked[i])) continue;
        const t=tokens+cell[0], u=uncached+cell[0]-(cell[2]??0), time=workerMs[j]+cell[1];
        if (t>max_tokens || u>max_uncached || time>deadline[j]) continue;
        assignment[i]=j;
        masks[j]|=1<<i;
        counts[j]++;
        workerMs[j]=time;
        const stop=visit(i+1,t,u,Math.max(ms,time),needed-(counts[j]<=min[j]?1:0));
        if (stop) return stop;
        workerMs[j]-=cell[1];
        counts[j]--;
        masks[j]^=1<<i;
      }
    }
    if (min.some(v=>v>n)) return;
    return visit(0,0,0,0,min.reduce((s,v)=>s+v,0));
  }

  // Checking one assignment never consumes the exhaustive search budget.
  if (verify) {
    totals.verified={valid:false};
    enumerate(verify);
  }
  const reason=enumerate();
  if (reason) return {...totals,status:"limit",reason,feasible:null,optimalCount:null,best:null};
  if (frontier) {
    // Count assignments, retaining equal triples. Never retain full candidate plans.
    totals.frontierCount=points.filter(([t,u,m])=>!points.some(([x,y,z])=>
      x<=t && y<=u && z<=m && (x<t || y<u || z<m))).length;
  }
  return {...totals,status:best?"optimal":"infeasible",feasible,optimalCount,best};
}
