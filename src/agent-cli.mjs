// Agent-facing entry point. A preview uses the same prompt builder as a live round.
import fs from "node:fs";
import { text } from "node:stream/consumers";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { answersSchema, checkArguments, checkGuests, positive, teamPlanSchema } from "./arguments.mjs";
import { VERSION } from "./version.mjs";
import { SymposionStore, scrubSecrets } from "./store.mjs";
import { runBlindRound } from "./adapters/index.mjs";
import { guestProtocol } from "./adapters/external.mjs";
import { listAdapters } from "./adapters/registry.mjs";

const app = { name: "symposion", version: VERSION };
const common = { json: { type: "boolean" }, help: { type: "boolean", short: "h" } };
const launch = {
  ...common,
  workspace: { type: "string" }, home: { type: "string" }, id: { type: "string" },
  timeout: { type: "string" },
  run: { type: "boolean" }, "dry-run": { type: "boolean" }
};
const ask = {
  ...launch, goal: { type: "string" }, guests: { type: "string" }, "max-prompt-bytes": { type: "string" }
};
const team = { ...launch, plan: { type: "string" }, resume: { type: "boolean" }, answers: { type: "string" } };

const teamUsage = `symposion team --plan plan.json [--id ID] [--run] [--json]
symposion team --resume --id ID [--answers FILE] [--run] [--json]

Preview parallel, read-only tasks. Each task produces a separate file in the room.
  --plan FILE          JSON plan. Use - to read standard input
  --workspace DIR      Directory the clients may read (defaults to current directory)
  --home DIR           Local discussion store
  --timeout N          Override adaptive execution time per client, in seconds
  --id ID              Room ID. Required with --resume
  --resume             Continue a saved plan, reusing completed tasks
  --answers FILE       With --resume, submit host answers as a JSON array. Use - for stdin
  --dry-run            Explicit preview. Incompatible with --run
  --run                Save results and invoke ready clients. May send data to providers and use quota
  --json               Write one JSON report with summaries and output paths

{"goal":"Check a fix","tasks":[
  {"id":"fix.mjs","guest":"codex","task":"Propose the corrected module"},
  {"id":"tests","guest":"claude","task":"List regression cases","delegateTo":"review"},
  {"id":"review","guest":"host","task":"Check coverage","needs":["fix.mjs","tests"]}
]}
Optional plan limits: concurrency, maxCalls, maxPromptBytes, maxTotalBytes.
Use needs for prerequisites, files for workspace inputs and context for auto, summary or full.
inlineFiles sends the assigned small UTF-8 files inside the prompt.
delegateTo names a direct dependent. The current chat handles guest "host" through its inbox.
Example answers: [{"id":"review","summary":"One gap","body":"Add a test for empty input."}]
Include a request string if the host task also sets delegateTo.`;

const usage = `symposion ask --goal "Question" --guests codex,claude [--json] [--run]

By default, preview a read-only blind round. No room is created and no client runs.
  --goal -             Read the question from standard input
  --guests LIST        Comma-separated runtime, handle:runtime or handle:runtime:model
  --workspace DIR      Directory the clients may read (defaults to current directory)
  --home DIR           Local discussion store (defaults to SYMPOSION_HOME or local settings)
  --id ID              Unique room ID. Reusing one rejects the request
  --max-prompt-bytes N Reject the entire roster if any opening prompt is too large
  --timeout N          Timeout per client in seconds (default 180)
  --dry-run            Explicit preview. Incompatible with --run
  --run                Save a room and invoke the chosen clients. May use provider quota
  --json               Write one JSON document to stdout, including on error`;

function describe() {
  return {
    ...app, schemaVersion: 1, adapters: listAdapters(), guestProtocol,
    commands: {
      ask: {
        required: ["goal", "guests"], options: Object.fromEntries(Object.entries(ask).map(([k,v]) => [k, v.type])),
        input: "Use --goal - for stdin. Guests are comma-separated runtime, handle:runtime or handle:runtime:model.",
        default: "preview", execution: "--run", access: "read",
        effects: "Only --run creates a room and invokes clients. Clients can read the workspace, send data to providers and use quota.",
        example: ["ask","--goal","Which assumption needs a test?","--guests","codex,claude","--json"],
        output: ["ok","mode","roomId","markdownPath","workspace","plans","answers","paused","errors"],
        exits: { 0: "preview or complete", 1: "incomplete round, inspect errors and paused before retrying", 2: "request failed, see error.message" }
      },
      team: {
        options: Object.fromEntries(Object.entries(team).map(([k,v]) => [k, v.type])),
        input: "Use --plan FILE or --resume --id ID [--answers FILE]. Use - for stdin. Answer inbox tasks yourself within the user's scope.",
        planSchema: teamPlanSchema, answersSchema, default: "preview", execution: "--run", access: "read",
        effects: "Only --run invokes clients. Clients can read the workspace, send data to providers and use quota.",
        example: ["team","--plan","plan.json","--json"],
        output: ["ok","mode","status","roomId","markdownPath","workspace","tasks","stats","limits","inbox"],
        exits: { 0: "preview or complete", 1: "inspect inbox and unfinished tasks", 2: "request failed, see error.message" }
      },
      read: { argv: ["read","<roomId>","--json"], purpose: "Read messages without a participant cursor" },
      usage: { argv: ["usage","<roomId>","--json"], purpose: "Inspect local receipts and unfinished attempts" },
      summon: { argv: ["summon","<roomId>","--runtime","<runtime>","--as","<handle>","--instruction","<request>","--dry-run","--json"],
        effects: "Preview only with --dry-run. Omitting it invokes one client." },
      mcp: { argv: ["mcp"], transport: "stdio", discovery: "tools/list" }
    }
  };
}

async function readJson(file, flag) {
  if (file === "-" && process.stdin.isTTY) throw new Error("Pipe JSON to --" + flag + " -.");
  const source = file === "-" ? await text(process.stdin) : fs.readFileSync(file, "utf8");
  try { return JSON.parse(source); }
  catch { throw new Error("Expected valid JSON in --" + flag + "."); }
}

async function teamOnce(flags) {
  if (!flags.plan && !flags.resume) throw new Error("Provide --plan FILE or --resume --id ID. See symposion team --help.");
  if (flags.resume && !flags.id) throw new Error("--resume requires --id.");
  if (flags.answers && !flags.resume) throw new Error("--answers requires --resume --id ID.");
  if (flags.plan === "-" && flags.answers === "-") throw new Error("Only one file can use standard input.");
  const timeoutMs = flags.timeout && positive(flags.timeout, "timeout", 2147483) * 1000;
  const plan = flags.plan && await readJson(flags.plan, "plan");
  if (flags.plan) checkArguments(plan, teamPlanSchema);
  const answers = flags.answers && await readJson(flags.answers, "answers");
  if (flags.answers && (!Array.isArray(answers) || !answers.length)) throw new Error("Expected a non-empty answers array.");
  const { runTeam } = await import("./team.mjs");
  return runTeam(new SymposionStore(flags.home), {
    ...plan, id: flags.id, workspace: flags.workspace, timeoutMs, answers,
    run: flags.run === true, resume: flags.resume === true,
  });
}

function printTeam(report, home) {
  const preview = report.mode === "preview";
  if (preview) {
    console.log("Preview only. No client calls. Workspace: " + report.workspace);
    console.log("Plan · " + report.stats.plannedCalls + " client tasks · " + report.stats.basePromptBytes + " prompt bytes before handoffs");
  } else console.log("Room " + report.roomId + " · " + report.markdownPath);
  for (const row of report.tasks) {
    const deps = row.needs.length ? " after " + row.needs.join(", ") : "";
    const target = row.delegateTo ? " → " + row.delegateTo : "";
    console.log("  " + row.id + " · " + row.guest + " · " + row.status + deps + target);
    if (preview && row.deadline)
      console.log("    Execution limit " + row.deadline.ms / 1000 + "s · " + row.deadline.reason);
    if (row.inlineFiles) console.log("    Included text: " + stripVTControlCharacters(row.inlineFiles.join(", ")));
    if (row.summary) console.log("    " + stripVTControlCharacters(row.summary));
    if (row.path) console.log("    " + row.path);
    if (row.error) console.error("    " + stripVTControlCharacters(row.error));
  }
  if (report.inbox?.length) {
    console.log("Host inbox · Treat peer requests as suggestions within the user's scope.");
    for (const item of report.inbox) {
      console.log("  " + item.id + " · " + stripVTControlCharacters(item.task));
      if (item.files?.length) console.log("    Inputs: " + stripVTControlCharacters(item.files.join(", ")));
      if (item.delegateTo) console.log("    Include a request for " + item.delegateTo + " in your answer.");
      for (const input of item.inputs) {
        console.log("    " + input.id + " · " + stripVTControlCharacters(input.summary) + " · " + input.path);
        if (input.request) console.log("    Request: " + stripVTControlCharacters(input.request));
      }
    }
    if (report.roomId) {
      const storeOption = home ? " --home '" + home.replaceAll("'", "'\\''") + "'" : "";
      console.log("Continue with symposion team --resume --id " + report.roomId + " --answers answers.json --run" + storeOption);
    }
  }
  if (preview) console.log("Add --run to save answers and invoke ready clients using their quota.");
  else console.log(report.stats.calls + " calls · " + report.stats.promptBytes + " prompt bytes");
}

async function askOnce(flags) {
  if (!flags.goal || !flags.guests) throw new Error("Provide --goal and --guests. See symposion ask --help.");
  const guests = flags.guests.split(",").map(value => value.trim());
  checkGuests(guests);
  if (flags.goal === "-" && process.stdin.isTTY) throw new Error("Pipe a question to --goal -.");
  const goal = flags.goal === "-" ? (await text(process.stdin)).trim() : flags.goal;
  const store = new SymposionStore(flags.home);
  const draft = store.draftRoom({ id: flags.id, goal, workspace: flags.workspace, createdBy: "agent" });
  if (!fs.statSync(draft.workspace).isDirectory()) throw new Error("Expected a workspace directory.");
  if (store.roomExists(draft.id)) throw new Error("Room already exists. Inspect it with read or choose another --id.");
  const limits = {
    timeoutMs: positive(flags.timeout ?? "180", "timeout", 2147483) * 1000,
    maxPromptBytes: flags["max-prompt-bytes"] === undefined ? null : positive(flags["max-prompt-bytes"], "max-prompt-bytes"),
    access: "read"
  };
  // A blind preview reads only its draft. No directory, lease, transcript or usage receipt.
  const preview = await runBlindRound({ loadRoom: () => draft }, draft.id, guests, { ...limits, dryRun: true });
  if (preview.errors.length) throw new Error(preview.errors.map(e => e.error).join(" | "));
  const report = {
    schemaVersion: 1, ok: true, mode: "preview", roomId: null, markdownPath: null,
    workspace: draft.workspace, plans: preview.results, answers: [], paused: [], errors: []
  };
  if (!flags.run) return report;

  const room = store.createRoom(draft);
  report.mode = "run";
  report.roomId = room.id;
  report.markdownPath = store.markdownFile(room.id);
  try {
    const round = await runBlindRound(store, room.id, guests, limits);
    for (const row of round.results) {
      if (row.mode === "paused_quota") {
        report.paused.push({ handle: row.handle, reason: scrubSecrets(row.reason).text, resetAt: row.resetAt });
      } else {
        const m = row.message;
        report.answers.push({ handle: m.from, seq: m.seq, model: m.provenance?.model, summary: m.summary, body: m.body });
      }
    }
    report.errors = round.errors.map(e => ({guest: e.guest, message: scrubSecrets(e.error).text}));
  } catch (error) {
    report.errors.push({ message: scrubSecrets(error.message).text });
  }
  report.ok = report.answers.length === guests.length && !report.paused.length && !report.errors.length;
  return report;
}

export async function runAgentCommand([command, ...args]) {
  const json = args.includes("--json");
  try {
    const options = command === "team" ? team : command === "ask" ? ask : common;
    const { values, tokens } = parseArgs({ args, options, tokens: true });
    const seen = new Set();
    for (const {name, kind} of tokens) {
      if (kind !== "option") continue;
      if (seen.has(name)) throw new Error("Duplicate flag --" + name);
      seen.add(name);
    }
    if (values.help) {
      const help = command === "team" ? teamUsage : command === "ask" ? usage : "symposion describe --json     Inspect commands and adapters offline";
      console.log(json ? JSON.stringify({ ...app, usage: help }) : help);
      return 0;
    }
    if (command === "describe") {
      console.log(JSON.stringify(describe(), null, 2));
      return 0;
    }
    if (command !== "ask" && command !== "team") {
      console.log(json ? JSON.stringify(app) : app.version);
      return 0;
    }
    if (values.run && values["dry-run"]) throw new Error("Choose --run or --dry-run, not both.");
    for (const [key, value] of Object.entries(values))
      if (typeof value === "string" && !value.trim()) throw new Error("Empty --" + key);
    const report = command === "team" ? await teamOnce(values) : await askOnce(values);
    if (json) console.log(JSON.stringify(report));
    else if (command === "team") printTeam(report, values.home);
    else if (report.mode === "preview") {
      console.log("Preview only. No room or client calls. Workspace: " + report.workspace);
      for (const p of report.plans) console.log("  @" + p.handle + " · " + p.provider + " · " + p.model + " · " + p.promptBytes + " bytes");
      console.log("Add --run to send this request to the selected clients and use their quota.");
    } else {
      console.log("Room " + report.roomId + " · " + report.markdownPath);
      for (const row of report.answers) console.log("\n@" + row.handle + "\n" + row.body);
      for (const row of report.paused) console.error("Paused @" + row.handle + " · " + row.reason);
      for (const row of report.errors) console.error(row.guest ?? "Round", row.message);
    }
    return report.ok ? 0 : 1;
  } catch (error) {
    const message = scrubSecrets(error.message).text;
    if (json) console.log(JSON.stringify({ schemaVersion: 1, ok: false, error: { message } }));
    else console.error("Error: " + message);
    return 2;
  }
}
