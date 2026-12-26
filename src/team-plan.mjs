// Plans describe work. Only the caller selects a workspace and starts clients.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { deadlinesFor } from "./deadline.mjs";
import { normalizeSpec } from "./spec.mjs";
import { checkArguments, teamPlanSchema } from "./arguments.mjs";
import { scrubSecrets } from "./store.mjs";
import { snapshot } from "./local-checks.mjs";
import { normalizeSlices, sliceContext } from "./slices.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const filename = id => id.includes(".") ? id : id + ".md";
const validId = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function list(values, key) {
  if (values.some(x => typeof x !== "string" || !x.trim() || /[\0\r\n]/.test(x)) ||
      new Set(values).size !== values.length) throw new Error("Invalid or duplicate " + key + " entry.");
  return values;
}

function normalize(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 32)
    throw new Error("Specify 1 to 32 tasks.");
  const names = new Set();
  const nodes = new Map();
  for (const raw of tasks) {
    checkArguments(raw, teamPlanSchema.properties.tasks.items);
    const { id, guest, task, needs = [], files = [], inlineFiles = false, context = "auto", delegateTo, when } = raw;
    const name = filename(id).toLowerCase();
    if (!validId.test(id) || id.endsWith(".") || /^(aux|nul|prn|con|com\d|lpt\d)\./i.test(name))
      throw new Error("Invalid task id or filename: " + id);
    if (names.has(name)) throw new Error("Duplicate task id or filename: " + id);
    names.add(name);
    if (guest !== guest.trim() || scrubSecrets(guest).hits.length || /[\0\r\n]/.test(guest))
      throw new Error("Invalid guest in " + id);
    if (inlineFiles && (!files.length || guest === "host"))
      throw new Error("inlineFiles requires file inputs on a client task.");
    nodes.set(id, {
      id, guest, task: scrubSecrets(task.trim()).text,
      needs: list(needs, "needs"), files: list(files, "files"), context, ...(inlineFiles && { inlineFiles }), ...(when && { when }),
      ...(delegateTo && { delegateTo }),
    });
  }
  const stack = new Set(), visited = new Set();
  function visit(id) {
    if (stack.has(id)) throw new Error("Task dependency cycle at " + id);
    if (visited.has(id)) return;
    const task = nodes.get(id);
    if (!task) throw new Error("Unknown dependency: " + id);
    if (task.delegateTo && !nodes.get(task.delegateTo)?.needs.includes(id))
      throw new Error(id + ": delegateTo must be a direct downstream task that needs this result.");
    stack.add(id);
    for (const dep of task.needs) visit(dep);
    stack.delete(id);
    visited.add(id);
  }
  for (const id of nodes.keys()) visit(id);
  return [...nodes.values()];
}

function sourceFile(workspace, file) {
  if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..") || scrubSecrets(file).hits.length)
    throw new Error("Use a relative workspace file path.");
  const source = fs.realpathSync(path.resolve(workspace, file));
  const rel = path.relative(fs.realpathSync(workspace), source);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel) || !fs.statSync(source).isFile())
    throw new Error("Expected a regular file inside the workspace: " + file);
  return source;
}

const fingerprint = (workspace, file) => hash(fs.readFileSync(sourceFile(workspace, file)));

// Use the local checker's bounded, stable read. Inspect only the declared
// files, including those for which the scan ultimately finds no references.
function sliceSnapshot({ workspace, sources }, files) {
  if (new Set(files).size !== files.length ||
      (sources && (files.length !== Object.keys(sources).length || files.some(f => !Object.hasOwn(sources, f)))))
    throw new Error("Slices require the same declared files.");
  let remaining = 1024 * 1024;
  const snapshots = new Map();
  const hashes = files.map(file => {
    const source = sourceFile(workspace, file);
    if (source !== path.resolve(fs.realpathSync(workspace), file))
      throw new Error("Slices require direct workspace paths without symlinks.");
    if (fs.statSync(source).size > remaining)
      throw new Error("Slice inputs must total at most 1 MiB.");
    const bytes = snapshot(workspace, file);
    if (bytes.length > remaining) throw new Error("Slice inputs must total at most 1 MiB.");
    remaining -= bytes.length;
    const digest = hash(bytes);
    if (sources && sources[file] !== digest) throw new Error("Source changed: " + file);
    snapshots.set(file, bytes);
    return [file, digest];
  });
  return { snapshots, sources: Object.fromEntries(hashes) };
}

function slicedFiles(plan, files) {
  const slices = normalizeSlices(plan.adaptive.slices, files);
  const { snapshots, sources } = sliceSnapshot(plan, files);
  const { inputs, report } = sliceContext(slices, snapshots, Math.min(plan.maxPromptBytes, 16384));
  // Bind the exact reviewed excerpts as well as all untouched source bytes.
  const digest = hash(JSON.stringify([slices, sources, inputs]));
  if (plan.adaptive.sliceDigest && digest !== plan.adaptive.sliceDigest)
    throw new Error("Source changed or slice context changed. Preview again.");
  return { sources, inputs, adaptive: { ...plan.adaptive, slices, sliceReport: report, sliceDigest: digest } };
}

// Inlining is explicit. Never store the supplied file bodies in the plan or attempt log.
export function fileInputs(plan, files) {
  if (plan.adaptive?.slices) return slicedFiles(plan, files).inputs;
  let remaining = Math.min(plan.maxPromptBytes, 16384);
  return files.map(file => {
    const source = sourceFile(plan.workspace, file);
    if (fs.statSync(source).size > remaining)
      throw new Error("Inline files exceed the text budget. Send paths instead.");
    const bytes = fs.readFileSync(source);
    if (hash(bytes) !== plan.sources[file]) throw new Error("Source changed: " + file);
    if (bytes.includes(0)) throw new Error("Inline files must be UTF-8 text.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    remaining -= bytes.length;
    return { file, text: scrubSecrets(text).text };
  });
}

export function checkSources(plan, files) {
  if (plan.adaptive?.slices) {
    sliceSnapshot(plan, [...files]);
    return;
  }
  const { sources, workspace } = plan;
  for (const file of files) {
    if (fingerprint(workspace, file) !== sources[file])
      throw new Error("Source changed: " + file + ". Review the change and start a new plan.");
  }
}

function limit(options, saved, key, fallback, max = Number.MAX_SAFE_INTEGER) {
  const n = options[key] === undefined ? saved?.[key] ?? fallback : options[key];
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) throw new Error("Invalid " + key + ".");
  return n;
}

export function planTeam(store, options) {
  const { resume = false, run = false, id } = options;
  if (typeof resume !== "boolean" || typeof run !== "boolean") throw new Error("Expected boolean run and resume.");
  if (id !== undefined && (typeof id !== "string" || !id)) throw new Error("Invalid room id.");
  if (resume && !id) throw new Error("Resume requires a room id.");
  let room, saved;
  if (resume) {
    room = store.loadRoom(id);
    if (!room.teamHash) throw new Error("This is not a team room.");
    saved = JSON.parse(fs.readFileSync(path.join(store.roomDir(id), "team.json"), "utf8"));
    if (hash(JSON.stringify(saved)) !== room.teamHash) throw new Error("Saved team plan changed.");
    if (run && room.status === "concluded") throw new Error("Team room has been concluded.");
  }
  const goal = options.goal === undefined ? saved?.goal : options.goal;
  if (typeof goal !== "string" || !goal.trim()) throw new Error("A goal is required.");
  const workspace = options.workspace === undefined ? saved?.workspace ?? process.cwd() : options.workspace;
  if (typeof workspace !== "string" || !workspace.trim() || !fs.statSync(workspace).isDirectory())
    throw new Error("Expected a workspace directory.");
  const draft = store.draftRoom({ id, goal, workspace, createdBy: "host", mode: "handoff" });
  if (!resume && store.roomExists(draft.id)) throw new Error("Room already exists. Use --resume or a new id.");
  const tasks = normalize(options.tasks === undefined ? saved?.tasks : options.tasks);
  const spec = normalizeSpec(draft.goal, tasks, options.spec === undefined ? saved?.spec : options.spec);
  const conditional = new Set(tasks.filter(t => t.when).map(t => t.id));
  if (conditional.size) {
    if (!spec) throw new Error("Conditional reviewers require a v1 spec.");
    for (const t of tasks) {
      if (t.when && (t.guest === "host" || t.needs.length < (t.when === "dispute" ? 2 : 1)) ||
          t.needs.some(id => conditional.has(id)) || conditional.has(t.delegateTo))
        throw new Error("A conditional reviewer must be a final client with direct inputs. Disputes require at least two votes.");
    }
    for (const s of spec) {
      if (conditional.has(s.expect?.id) || s.by.every(id => conditional.has(id)))
        throw new Error("Bind checks and expectations to a required task.");
    }
  }
  const files = new Set(tasks.flatMap(t => t.files));
  const calls = tasks.filter(t => t.guest !== "host").length;
  let adaptive = saved?.adaptive ?? options.adaptive;
  let sources = saved?.sources;
  const maxPromptBytes = limit(options, saved, "maxPromptBytes", 16384);
  if (resume && options.adaptive?.slices !== undefined &&
      JSON.stringify(normalizeSlices(options.adaptive.slices, [...files])) !== JSON.stringify(saved.adaptive?.slices))
    throw new Error("Resume requires the same source slices.");
  if (adaptive?.slices !== undefined) {
    if (!spec || tasks.some(t => t.files.length !== files.size || (t.guest !== "host" && !t.inlineFiles)))
      throw new Error("All sliced client tasks need the same inline files and a v1 spec.");
    ({ sources, adaptive } = slicedFiles({ workspace: draft.workspace, sources, adaptive, maxPromptBytes }, [...files]));
  } else {
    sources ??= Object.fromEntries([...files].map(f => [f, fingerprint(draft.workspace, f)]));
  }
  const lean = options.lean ?? saved?.lean ?? false;
  if (typeof lean !== "boolean" || (lean && !spec)) throw new Error("lean requires a v1 spec.");
  // Execution limits are part of the reviewed plan. Never recalculate on
  // resume, even for legacy plans or when new timing observations arrive.
  const deadlines = saved ? saved.deadlines : options.deadlines ??
    (calls && options.timeoutMs === undefined ? deadlinesFor(store, {
      workspace: draft.workspace, goal: draft.goal, tasks, spec, sources, adaptive,
    }) : undefined);
  const fallback = deadlines ? Math.max(...Object.values(deadlines).map(d => d.ms)) : 180000;
  const plan = {
    ...(deadlines && { deadlines }),
    ...(adaptive && { adaptive }), ...(lean && { lean }),
    version: 1, goal: draft.goal, workspace: draft.workspace, tasks, sources, ...(spec && { spec }),
    concurrency: limit(options, saved, "concurrency", 3, 8),
    maxCalls: limit(options, saved, "maxCalls", Math.max(1, calls * 2)),
    maxPromptBytes,
    maxTotalBytes: limit(options, saved, "maxTotalBytes", 65536),
    timeoutMs: limit(options, saved, "timeoutMs", fallback, 2147483000),
  };
  if (calls > plan.maxCalls) throw new Error("Planned calls exceed maxCalls.");
  const planHash = hash(JSON.stringify(plan));
  if (resume && (room.teamHash !== planHash || room.workspace !== plan.workspace || room.goal !== plan.goal))
    throw new Error("Resume requires the same plan, limits, goal and workspace.");
  if (resume && !adaptive?.slices) checkSources(plan, files);
  return { room: room ?? draft, plan, planHash };
}

// Two hosts may preview identical work before either starts. Serialize only
// the claim, never the client execution. A raced preview attaches read-only.
export function claimTeam(store, room, plan, previewedAt) {
  if (!plan.adaptive?.key || !previewedAt) {
    store.createRoom(room, { teamPlan: plan });
    return;
  }
  return store.withStoreLock(() => {
    for (const other of store.listRooms()) {
      if (other.mode !== "handoff" || other.workspace !== plan.workspace ||
          Date.parse(other.updatedAt) < previewedAt) continue;
      const saved = store.loadRoom(other.id);
      if (!saved.teamHash || Date.parse(saved.createdAt) < previewedAt) continue;
      const file = path.join(store.roomDir(other.id), "team.json");
      const competing = JSON.parse(fs.readFileSync(file, "utf8"));
      if (competing.adaptive?.key === plan.adaptive.key &&
          hash(JSON.stringify(competing)) === saved.teamHash) return other.id;
    }
    store.createRoom(room, { teamPlan: plan });
  });
}

// The journaled transcript is authoritative. Rebuild a missing file after a crash.
// Never substitute a locally changed file for a peer's published output.
export function artifact(store, room, message, write) {
  const dir = path.join(store.artifactsDir(room.id), "team");
  const file = path.join(dir, filename(message.provenance.team.id));
  if (!fs.lstatSync(store.artifactsDir(room.id)).isDirectory())
    throw new Error("Invalid artifact directory.");
  if (write && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw new Error("Invalid team directory.");
  if (write && !fs.existsSync(file)) {
    const temp = path.join(dir, "." + randomUUID() + ".tmp");
    try {
      fs.writeFileSync(temp, message.body, { flag: "wx", mode: 0o600, flush: true });
      fs.linkSync(temp, file); // Atomic publish without replacing an existing artifact.
    } finally { fs.rmSync(temp, { force: true }); }
  }
  if (write || fs.existsSync(file)) {
    if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(Buffer.from(message.body)))
      throw new Error("Team artifact changed: " + file);
  }
  return file;
}
