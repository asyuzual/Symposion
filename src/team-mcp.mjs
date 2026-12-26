import { setTimeout as delay } from "node:timers/promises";
import { startBackground } from "./team-background.mjs";
import { turnBusy } from "./usage.mjs";
import { routeAuto } from "./adaptive.mjs";
import { runTeam } from "./team.mjs";

// One live job per room and stdio connection. The SQLite lease still spans
// connections. Only the holder may accept work while client calls are in flight.
async function wait(job, ms = 10000) {
  if (ms === 0) return job.report();
  let timer;
  try {
    const limit = new Promise(resolve => { timer = setTimeout(resolve, ms, null); });
    return await Promise.race([job.done, limit]) ?? job.report();
  } finally { clearTimeout(timer); }
}

// A different stdio connection owns the worker. Read the bounded lease,
// not the transcript or a model, while waiting for new receipts.
async function observe(store, id, ms = 0) {
  const until = Date.now() + ms;
  while (Date.now() < until && turnBusy(store, id))
    await delay(Math.min(100, until - Date.now()));
  return runTeam(store, { id, resume: true });
}

function readTask(store, args) {
  if (args.run || args.answers || args.confirm_matches || args.proof || args.wait_ms !== undefined)
    throw new Error("A task read cannot submit answers, wait or launch clients.");
  const room = store.loadRoom(args.room_id);
  const result = room.teamHash && store.readMessages(room.id, { limit: 0 }).find(m =>
    m.provenance?.team?.planHash === room.teamHash && m.provenance.team.id === args.read_task);
  if (!result) throw new Error("No published team result for this task.");
  const offset = args.offset ?? 0;
  const chars = Array.from(result.body);
  if (offset >= chars.length) throw new Error("Offset outside this result.");
  const end = offset + 4096;
  return { id: args.read_task, seq: result.seq, body: chars.slice(offset, end).join(""),
    nextOffset: end < chars.length ? end : null };
}

// Connection-local drafts contain only normalized, scrubbed plans. Starting one
// revalidates the sources, budgets and routes before spending quota.
const previews = new WeakMap();
function drafts(jobs) {
  if (!previews.has(jobs)) previews.set(jobs, new Map());
  const cache = previews.get(jobs);
  for (const [id, draft] of cache) if (Date.now() >= draft.expires) cache.delete(id);
  return cache;
}

function voices(store, args) {
  if (args.run || args.answers || args.confirm_matches || args.proof || args.read_task || args.wait_ms != null || args.offset != null)
    throw new Error("Read voices separately.");
  const room = store.loadRoom(args.room_id);
  if (!room.teamHash) throw new Error("Expected a team room.");
  const voices = store.readMessages(room.id, { limit: 0 })
    .filter(m => m.seq > args.voices_after && m.provenance?.team?.planHash === room.teamHash)
    .map(({ seq, from, provenance: { model, team: { id, gap, request, delegateTo } }, summary }) =>
      ({ seq, from, id, model, summary, gap, request, delegateTo }));
  return { voices, next: voices.at(-1)?.seq ?? args.voices_after };
}

// The task list already carries the summaries and paths. Each host input
// references it by ID and carries only the new request and any inline body.
export async function dispatchTeam(store, jobs, name, args) {
  if(name==="symposion_auto" && args.relay!==undefined){
    const {relay}=await import("./relay.mjs");
    return relay(store,args);
  }
  if(name==="symposion_auto" && args.chat!==undefined){
    const {chat}=await import("./chat.mjs");
    return chat(store,jobs,args,dispatchTeam);
  }
  if(name==="symposion_auto" && args.wake!==undefined){
    const {wake}=await import("./wake.mjs");
    return wake(store,jobs,args,dispatchTeam);
  }
  const result = await dispatch(store, jobs, name, args);
  if (result.status === "running" && jobs.background) result.background = true;
  for (const item of result.inbox ?? []) {
    item.inputs = item.inputs.map(({ id, request, body }) => ({ id, request, body }));
  }
  if (result.v === 1) {
    // Normal writes need no copy of the already supplied plan and evidence.
    // A status read after reconnect includes the full saved review.
    if ((args.proof || args.confirm_matches) && args.run) {
      const { v, roomId, rev, status, ok, mode, review, stats: { calls } } = result;
      return { v, roomId, rev, status, ok, mode, review: { by: review.by, seq: review.seq }, stats: { calls } };
    }
    if (args.run) delete result.spec;
    // The sender already has the exact mapping. Omit its duplicate echo
    // after validation. A subsequent read can recover it from the plan.
    if (result.status === "preview" && (args.spec || name === "symposion_auto")) {
      result.checks = result.spec.length;
      delete result.spec;
    }
    result.tasks = result.tasks.map(({ id, guest, status, seq, summary, gap, error, waitingFor, inlineFiles, model, when, deadline }) =>
      ({ id, guest, status, seq, summary, gap, error, waitingFor, inlineFiles, model, when,
        deadline: result.status === "preview" ? deadline :
          deadline && ["running", "timed_out"].includes(status) ? { ms: deadline.ms } : undefined }));
    if (result.status === "preview") {
      const { plannedCalls, minimumPromptBytes } = result.stats;
      result.stats = { plannedCalls, minimumPromptBytes };
    } else {
      const { calls, reused, totalCalls, totalPromptBytes, meteredCalls, fresh, cached, output } = result.stats;
      result.stats = { calls, reused, totalCalls, totalPromptBytes, meteredCalls, ...(meteredCalls && { fresh, cached, output }) };
      delete result.workspace;
      delete result.limits;
    }
    delete result.markdownPath;
  }
  return result;
}

async function dispatch(store, jobs, name, args) {
  const previewedAt = Date.now();
  const auto = name === "symposion_auto" ? routeAuto(store,args) : null;
  if (auto?.options && !args.fresh) {
    for (const [id,draft] of drafts(jobs))
      if (draft.plan.adaptive?.key===auto.options.adaptive.key) auto.options.id=id;
    for (const job of jobs.values())
      if (job.key===auto.options.adaptive.key) return job.report();
  }
  if (auto?.direct) return auto.direct;
  if (auto?.reusable) {
    const {roomId,rev,pending,active,stopped}=auto.reusable;
    if (active) return jobs.get(roomId)?.report() ?? observe(store,roomId);
    const saved = await runTeam(store,{id:roomId,resume:true,rev});
    if (stopped) return {...saved,mode:"stopped"};
    if (pending) return {...saved,mode:"pending_review"};
    if (saved.status !== "complete") throw new Error("Cannot reuse unverified work.");
    return {...saved,mode:"reuse"};
  }
  const continuing = name === "symposion_continue";
  if (args.voices_after !== undefined) return voices(store, args);
  if (args.read_task) return readTask(store, args);
  if (args.offset !== undefined) throw new Error("offset requires read_task.");
  const active = jobs.get(args.room_id);
  if (continuing && active) {
    if (args.proof || args.confirm_matches) throw new Error("Wait for the job to finish before review.");
    if (args.answers) await active.submit(args.answers, args.run === true, args.rev);
    return wait(active, args.wait_ms ?? 0);
  }
  if ((continuing || args.resume) && args.room_id && turnBusy(store, args.room_id)) {
    if (args.answers || args.proof || args.confirm_matches)
      throw new Error("Another connection is running this room. Wait for completion before submitting.");
    return observe(store, args.room_id, args.wait_ms);
  }
  const cache = drafts(jobs);
  const draft = continuing && cache.get(args.room_id);
  if (draft && (args.answers || args.proof || args.confirm_matches)) throw new Error("Start the plan before submitting answers or proof.");
  if (draft && args.run && args.rev !== draft.rev) throw new Error("Missing or stale rev for this draft.");
  const options = auto?.options ?? (draft ? { ...draft.plan, previewedAt: draft.previewedAt, id: args.room_id, rev: args.rev, run: args.run === true }
  : continuing ? {
    rev: args.rev, proof: args.proof, confirmMatches: args.confirm_matches,
    id: args.room_id, resume: true, answers: args.answers, run: args.run === true,
  } : {
    lean:args.lean, spec: args.spec, rev: args.rev, goal: args.goal, tasks: args.tasks, workspace: args.workspace, id: args.room_id,
    concurrency: args.concurrency, maxCalls: args.max_calls,
    maxPromptBytes: args.max_prompt_bytes, maxTotalBytes: args.max_total_bytes,
    timeoutMs: args.timeout_seconds && args.timeout_seconds * 1000,
    resume: args.resume === true, run: args.run === true,
  });
  // Registration happens inside the lease, after plan validation, before the
  // first asynchronous dispatch yields. A preview never registers a live job.
  let job;
  const detached = jobs.background && options.run && !options.proof && !options.confirmMatches &&
    (options.resume || options.tasks.some(t => t.guest !== "host"));
  if (detached) {
    job = await startBackground(store, options);
    if (!job.id) {
      const result = await job.done;
      if (draft) cache.delete(args.room_id);
      return result;
    }
    cache.delete(job.id);
  }
  const done = job?.done ?? runTeam(store, options, current => {
    job = current;
    job.key=options.adaptive?.key;
    cache.delete(current.id);
  }, ({ roomId, rev }, plan) => {
    cache.delete(roomId);
    if (cache.size >= 16) cache.delete(cache.keys().next().value);
    cache.set(roomId, { plan, rev, expires: Date.now() + 600000,
      previewedAt: draft ? draft.previewedAt : args.fresh ? undefined : previewedAt });
  });
  if (!job) return done;
  job.done = done;
  jobs.set(job.id, job);
  const remove = () => jobs.delete(job.id);
  done.then(remove, remove);
  return wait(job, args.wait_ms);
}
