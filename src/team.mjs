// A bounded graph, driven by the current conversation. No separate planner,
// polling loop, or implicit calls for review and synthesis.
import { checkItemSources } from "./adaptive.mjs";
import { itemReport } from "./items.mjs";
import { recommendation, votesOf } from "./decision.mjs";
import { checksFor } from "./spec.mjs";
import { revision, requireRevision, assess, verdict, recordReview, observations, confirmMatches } from "./team-review.mjs";
import { prepareTeamTurn } from "./adapters/team-turn.mjs";
import { getAdapter } from "./adapters/registry.mjs";
import { answersSchema, checkArguments } from "./arguments.mjs";
import { artifact, checkSources, claimTeam, fileInputs, planTeam } from "./team-plan.mjs";
import { scrubSecrets } from "./store.mjs";
import { roomUsage, turnBusy, withTurnLease } from "./usage.mjs";

function validateAnswers(answers, tasks, completed) {
  if (answers === undefined) return [];
  if (!Array.isArray(answers) || !answers.length) throw new Error("Expected a non-empty answers array.");
  const seen = new Set();
  return answers.map(answer => {
    checkArguments(answer, answersSchema.items);
    const { id, summary, body, request } = answer;
    const task = tasks.get(id);
    if (task?.guest !== "host" || completed.has(id) || seen.has(id) ||
        !task.needs.every(key => completed.has(key)))
      throw new Error("No pending host task ready for answer: " + id);
    seen.add(id);
    const clean = scrubSecrets(summary.trim()).text;
    const ask = request && scrubSecrets(request.trim()).text;
    if (Array.from(clean).length > 240 || Buffer.byteLength(body) > 1048576)
      throw new Error("Host summary must fit 240 characters and body must fit 1 MiB.");
    if (!!task.delegateTo !== !!ask || (ask && Array.from(ask).length >= 400))
      throw new Error("Supply a 1–399 character request only when the host task has delegateTo.");
    const gap = answer.gap && scrubSecrets(answer.gap.trim()).text;
    if (gap && Array.from(gap).length > 1024) throw new Error("Gap exceeds 1024 characters.");
    return { id, body, summary: clean, ...(gap && { gap }), ...(ask && { request: ask }) };
  });
}

export async function runTeam(store, options, onActive, onPreview) {
  const { room, plan, planHash } = planTeam(store, options);
  const { run = false, resume = false, rev, proof } = options;
  const reviewing = proof !== undefined || options.confirmMatches;
  if (options.confirmMatches && proof !== undefined) throw new Error("Choose proof or confirm_matches.");
  const v1 = Boolean(plan.spec);
  const planRev = v1 ? revision(room.id, planHash) : undefined;
  if (!v1 && (rev !== undefined || reviewing || options.answers?.some(a => a?.gap)))
    throw new Error("rev, proof and gap require v1 spec.");
  if (reviewing && (!resume || options.answers)) throw new Error("Review saved results separately from answers.");
  if (v1 && !resume && run) requireRevision(planRev, rev);
  let review, reviewSeq;
  const { tasks, concurrency, maxCalls, maxPromptBytes, maxTotalBytes, timeoutMs } = plan;
  const byId = new Map(tasks.map(t => [t.id, t]));
  const rows = new Map();
  const handles = new Map();
  const stats = { calls: 0, promptBytes: 0, plannedCalls: 0, basePromptBytes: 0, reused: 0,
    totalCalls: 0, totalPromptBytes: 0, meteredCalls: 0, fresh: 0, cached: 0, output: 0 };
  const completed = new Map();
  const delivered = () => tasks.every(t => completed.has(t.id) || rows.get(t.id).status === "skipped");
  const currentRev = () => delivered() ? revision(room.id, planHash, tasks.map(t => completed.get(t.id)).filter(Boolean)) : planRev;
  const priorFailures = new Map();
  const paused = new Set();

  const deadline = id => plan.deadlines?.[id] ?? { ms: timeoutMs, reason: "fixed", samples: 0 };

  function prepare(task, inputs = [], limit = maxPromptBytes) {
    const delegateGuest = byId.get(task.delegateTo)?.guest;
    const sources = task.inlineFiles ? fileInputs(plan, task.files) : undefined;
    return prepareTeamTurn(store, room, { ...task, sliced:!!plan.adaptive?.slices, lean: plan.lean || plan.adaptive?.lean, delegateGuest, sources, checks: checksFor(plan.spec, task.id) },
      { inputs, maxPromptBytes: limit, timeoutMs: deadline(task.id).ms, planHash });
  }

  // Include at least the framing and one byte for each unknown output or request.
  // The actual handoff is checked again before its client's call.
  let minimumBytes = 0;
  // Validate every route and all known costs before creating any state.
  for (const task of tasks) {
    const { id, guest, needs, delegateTo } = task;
    const row = { id, guest, needs, ...(task.when && { when: task.when }), ...(delegateTo && { delegateTo }), status: "pending" };
    if (guest !== "host") {
      const { handle, runtime, provider, model, promptBytes } = prepare(task).plan;
      const minimum = needs.map(source => ({
        id: source, seq: 1, body: "x", request: byId.get(source).delegateTo === id ? "x" : undefined,
      }));
      minimumBytes += needs.length ? prepare(task, minimum).plan.promptBytes : promptBytes;
      if (handles.has(handle) && handles.get(handle) !== runtime)
        throw new Error("Use a separate handle for each client: @" + handle);
      handles.set(handle, runtime);
      Object.assign(row, { handle, provider, model, promptBytes, deadline: deadline(id) });
      if (task.inlineFiles) row.inlineFiles = task.files;
      stats.plannedCalls++;
      stats.basePromptBytes += promptBytes;
    }
    rows.set(id, row);
  }
  stats.minimumPromptBytes = minimumBytes;
  if (minimumBytes > maxTotalBytes) throw new Error("Minimum prompts with handoffs exceed maxTotalBytes.");
  if (!resume && options.answers !== undefined) throw new Error("Answers require a saved team room.");

  function accept(message) {
    const { id } = message.provenance.team;
    const row = rows.get(id);
    if (!row || completed.has(id)) throw new Error("Unexpected team receipt for " + id);
    const path = artifact(store, room, message, run);
    const { summary, seq, usage, provenance } = message;
    Object.assign(row, { status: "done", seq, summary, path });
    if (provenance.team.gap) row.gap = provenance.team.gap;
    if (provenance.attemptId) {
      Object.assign(row, { model: provenance.model, promptBytes: provenance.promptBytes });
      if (usage) {
        stats.meteredCalls++;
        stats.fresh += usage.uncachedInputTokens;
        stats.cached += usage.cachedInputTokens;
        stats.output += usage.outputTokens;
      }
    }
    completed.set(id, message);
    // A skipped review never creates a synthetic vote, attempt or receipt.
    for (const t of tasks) {
      if (!t.when || !t.needs.includes(id) || !ready(t)) continue;
      if (!needsReviewer(t)) rows.get(t.id).status = "skipped";
    }
  }

  function needsReviewer(task) {
    const inputs = task.needs.map(id => completed.get(id));
    // A third blind vote cannot resolve a caveat on two matching ballots.
    // Keep the gap and require a host resolution. Freeze legacy semantics.
    const adjudicate = plan.adaptive?.policy === 2 && plan.adaptive.votes && task.when === "dispute";
    if (!adjudicate && inputs.some(m => m.provenance.team.gap)) return true;
    if (observations(plan, completed).some(o =>
      !o.matched && task.needs.includes(plan.spec[o.n - 1].expect.id))) return true;
    if (plan.adaptive?.votes && inputs.some(m=>!votesOf(m.body,plan.adaptive.votes))) return true;
    if (task.when === "gap") return false;
    // Only equal, well-formed votes allow an adjudication to be skipped.
    let first;
    for (const { body } of inputs) {
      let vote;
      try { vote = JSON.parse(body); } catch { return true; }
      const list = typeof vote === "boolean" ? [vote] : vote?.verdicts;
      if (!Array.isArray(list) || !list.length || list.some(v => typeof v !== "boolean")) return true;
      const value = JSON.stringify(list);
      if (first && first !== value) return true;
      first = value;
    }
    return false;
  }

  function restore() {
    const messages = store.readMessages(room.id, { limit: 0 });
    const usage = roomUsage(store, room.id, messages);
    if (usage.unreadableRows) throw new Error("Unreadable attempts. Inspect room usage before continuing.");
    for (const m of messages) {
      if (m.provenance?.team?.planHash !== planHash) continue;
      accept(m);
      if (m.provenance.attemptId) {
        stats.totalCalls++;
        stats.totalPromptBytes += m.provenance.promptBytes;
      }
    }
    const saved = messages.findLast(m => m.from === "host" && m.provenance?.review?.planHash === planHash);
    if (saved && v1) {
      if (!delivered()) throw new Error("Missing reviewed results.");
      requireRevision(currentRev(), saved.provenance.review.rev);
      review = assess(plan, completed, saved.provenance.review.proof);
      reviewSeq = saved.seq;
    }
    stats.reused = completed.size;
    // An interrupted dispatch may have consumed quota. Count it conservatively.
    for (const a of usage.unpublished) {
      if (a.team?.planHash !== planHash) continue;
      stats.totalCalls++;
      stats.totalPromptBytes += a.promptBytes;
      priorFailures.set(a.team.id, a.state);
    }
    const current = store.loadRoom(room.id);
    for (const p of Object.values(current.participants))
      if (p.quotaState?.status === "paused_quota") paused.add(p.handle);
  }

  function verify(task) {
    checkSources(plan, task.files);
    for (const id of task.needs) artifact(store, room, completed.get(id), true);
  }

  // Requests travel over a single predeclared edge, even on a fan-out.
  function inputsFor(task, mode = task.context) {
    // A deciding vote is independent. Do not repeat or anchor it to the
    // previous ballots. The host still receives all original gaps.
    if (plan.adaptive?.votes && task.when) return [];
    return task.needs.map(id => {
      const { seq, body, summary, provenance } = completed.get(id);
      const input = { id, seq, summary, path: rows.get(id).path };
      const { request, delegateTo } = provenance.team;
      if (provenance.team.gap) input.gap = provenance.team.gap;
      if (delegateTo === task.id && request) input.request = request;
      if (mode === "full" || (mode === "auto" && Buffer.byteLength(body) <= 1024)) input.body = body;
      return input;
    });
  }

  function hostInputs(task) {
    const inputs = inputsFor(task);
    const size = () => Buffer.byteLength(JSON.stringify(inputs));
    if (task.context === "auto" && size() > maxPromptBytes) {
      for (const input of inputs) delete input.body;
    }
    if (inputs.length && size() > maxPromptBytes) throw new Error("Host inputs exceed maxPromptBytes.");
    return inputs;
  }

  function dispatchPlan(task) {
    const target=plan.adaptive?.tokenTarget;
    if (target && stats.fresh+stats.cached+stats.output >= target)
      throw new Error("Token target reached. Review existing results here.");
    const remaining = maxTotalBytes - stats.totalPromptBytes;
    if (stats.totalCalls >= maxCalls || remaining <= 0) throw new Error("Team call or byte budget exhausted.");
    const cap = Math.min(maxPromptBytes, remaining);
    try { return prepare(task, inputsFor(task), cap); }
    catch (error) {
      if (error.code !== "PROMPT_LIMIT" || task.context !== "auto") throw error;
      return prepare(task, inputsFor(task, "summary"), cap);
    }
  }

  async function launch(task, row) {
    try {
      verify(task);
      const prepared = dispatchPlan(task);
      const { promptBytes } = prepared.plan;
      // Reserve before awaiting the client so simultaneous launches cannot overspend.
      row.promptBytes = promptBytes;
      stats.calls++;
      stats.promptBytes += promptBytes;
      stats.totalCalls++;
      stats.totalPromptBytes += promptBytes;
      const { message } = await prepared.run({ beforePublish: () => verify(task) });
      accept(message);
    } catch (error) {
      row.status = error.code === "EXECUTION_TIMEOUT" ? "timed_out" : "failed";
      row.error = scrubSecrets(String(error.message || error)).text.slice(0, 600);
      if (error.code === "QUOTA_EXHAUSTED") {
        row.status = "paused_quota";
        paused.add(row.handle);
        const adapter = getAdapter(error.runtime);
        store.pauseParticipantQuota(room.id, row.handle, {
          reason: row.error, runtime: adapter.id, vendor: adapter.vendor,
          community: adapter.kind === "community", resetAt: error.resetAt,
        });
      }
    }
  }

  const ready = task => task.needs.every(dep => completed.has(dep));
  // A live MCP host can answer its inbox while independent branches are running.
  // Only the process holding the turn lease accepts these answers.
  let wake;
  function submit(answers, commit, version) {
    if (v1 && answers && commit) requireRevision(planRev, version);
    if (!v1 && (version !== undefined || answers?.some(a => a?.gap))) throw new Error("Expected a v1 spec.");
    const checked = validateAnswers(answers, byId, completed);
    for (const { id } of checked) hostInputs(byId.get(id));
    if (!commit) return;
    for (const { id, summary, body, request, gap } of checked) {
      const task = byId.get(id);
      verify(task);
      const team = { id, planHash, ...(gap && { gap }),
        ...(v1 && { covers: checksFor(plan.spec, id).map(([n]) => n) }), ...(request && { delegateTo: task.delegateTo, request }) };
      accept(store.postMessage(room.id, {
        from: "host", intent: "answer", summary, body,
        provenance: { team, vendor: "peer", runtime: "host", surface: "current-chat" },
      }));
    }
    if (checked.length) wake?.();
  }

  async function schedule() {
    const active = new Map();
    try {
      for (;;) {
        for (const task of tasks) {
          if (active.size >= concurrency) break;
          const row = rows.get(task.id);
          if (row.status !== "pending" || task.guest === "host" || !ready(task) || active.has(row.handle)) continue;
          if (paused.has(row.handle)) {
            row.status = "paused_quota";
            row.error = "Clear the quota pause with resume before retrying @" + row.handle;
            continue;
          }
          if (priorFailures.get(task.id) === "timed_out") {
            row.status = "timed_out";
            row.error = "Execution limit reached. Start a new plan only if needed.";
            continue;
          }
          if ((plan.adaptive || options.answers) && priorFailures.has(task.id)) {
            row.status = "failed";
            row.error = plan.adaptive ? "Stopped after a failed attempt. Inspect usage before a fresh plan."
              : "Earlier attempt incomplete. Inspect usage and resume separately to retry.";
            continue;
          }
          row.status = "running";
          active.set(row.handle, launch(task, row).finally(() => active.delete(row.handle)));
        }
        if (!active.size) break;
        const submitted = new Promise(resolve => { wake = resolve; });
        await Promise.race([submitted, ...active.values()]);
      }
    } finally {
      // Do not release the cross-process lease while a sibling is still publishing.
      await Promise.allSettled(active.values());
    }
  }

  async function execute() {
    const observing = resume && !run && !reviewing && turnBusy(store, room.id);
    if (resume) {
      if (run) store.withRoomLock(room.id, () => {}); // replay interrupted publication first
      restore();
    }
    if (v1 && resume && (run || reviewing || rev !== undefined)) requireRevision(currentRev(), rev);
    if (reviewing) {
      if (!delivered()) throw new Error("Review requires all deliveries.");
      if (plan.adaptive?.votes && proof?.some(p=>p?.result==="pass" && !p.resolve)) {
        const advice=recommendation(plan,completed,[...rows.values()]);
        if (advice?.stop==="unresolved" || advice?.disputed?.length)
          throw new Error("Resolve the disputed or invalid answers before passing.");
      }
      const next = assess(plan, completed, options.confirmMatches ? confirmMatches(plan, completed) : proof);
      if (verdict(review) === "complete" && JSON.stringify(review) !== JSON.stringify(next))
        throw new Error("Review already complete. Start a new plan for changes.");
      if (!run) return { ...report(false), proposed: verdict(next) };
      if (JSON.stringify(review) !== JSON.stringify(next)) {
        review = next;
        reviewSeq = recordReview(store, room, planHash, rev, plan, completed, review).seq;
      }
      return report(false);
    }
    submit(options.answers, run, rev);
    if (run && !delivered()) {
      onActive?.({ id: room.id, report: () => report(true), submit });
      await schedule();
    }
    return report(observing && !delivered());
  }

  function report(running) {
    const results = [...rows.values()].map(row => ({ ...row }));
    const inbox = [];
    for (const row of results) {
      const task = byId.get(row.id);
      if (row.status !== "pending") continue;
      if (task.guest === "host" && ready(task)) {
        row.status = "waiting_host";
        try {
          const inputs = hostInputs(task);
          inbox.push({ id: task.id, task: task.task, files: task.files, delegateTo: task.delegateTo, inputs, checks: checksFor(plan.spec, task.id) });
        } catch (error) {
          row.status = "failed";
          row.error = error.message;
        }
      } else if (!run && resume && paused.has(row.handle)) {
        row.status = "paused_quota";
        row.error = "Clear the quota pause with resume before retrying @" + row.handle;
      } else if (!run && resume && priorFailures.has(row.id)) {
        const state = priorFailures.get(row.id);
        row.status = state === "started" ? (running ? "running" : "unpublished")
          : state === "timed_out" ? "timed_out" : "failed";
        if (row.status !== "running") row.error = "Inspect usage before any retry.";
      } else if (!ready(task) && (run || resume)) {
        row.status = "blocked";
        row.waitingFor = task.needs.filter(id => !completed.has(id));
      } else if (!run && resume && task.guest !== "host" &&
          (stats.totalCalls >= maxCalls || stats.totalPromptBytes + row.promptBytes > maxTotalBytes)) {
        row.status = "blocked";
        row.error = "Insufficient call or prompt budget.";
      } else row.status = ready(task) ? "ready" : "pending";
    }
    const status = running ? "running" : delivered() ? (v1 ? verdict(review) : "complete")
      : !run && !resume ? "preview" : inbox.length ? "waiting_host" : "incomplete";
    return {
      schemaVersion: 1, ok: (v1 ? status === "preview" : !run) || status === "complete", mode: run ? "run" : "preview", status,
      ...(plan.adaptive?.sliceReport && {slices:plan.adaptive.sliceReport}),
      ...(plan.adaptive?.review && {reviewPolicy:plan.adaptive.review}),
      ...(plan.adaptive?.items && {items:itemReport(plan.adaptive.items)}),
      ...(plan.adaptive?.mode && {
        decision: status==="preview" ? { mode:plan.adaptive.mode,reason:plan.adaptive.reason,policy:plan.adaptive.policy,
          kind:plan.adaptive.kind,estimatedTokens:plan.adaptive.estimate,ranked:plan.adaptive.ranked }
          : recommendation(plan,completed,results),
      }),
      ...(v1 && { v: 1, rev: currentRev(),
        ...((status === "preview" || delivered()) && { spec: plan.spec }),
        ...(delivered() && plan.spec.some(s => s.expect) && { observations: observations(plan, completed) }),
        ...(review && { review: { by: "host", seq: reviewSeq, proof: review } }) }),
      roomId: run || resume || v1 ? room.id : null, workspace: room.workspace,
      markdownPath: run || resume ? store.markdownFile(room.id) : null,
      tasks: results, inbox, stats: { ...stats }, limits: { concurrency, maxCalls, maxPromptBytes, maxTotalBytes },
    };
  }

  if (!run) {
    const preview = await execute();
    if (v1 && !resume) onPreview?.(preview, plan);
    return preview;
  }
  if (!resume) {
    checkItemSources(store,plan);
    const existing = claimTeam(store, room, plan, options.previewedAt);
    if (existing) return runTeam(store, { id: existing, resume: true });
  }
  return withTurnLease(store, room.id, null, execute);
}
