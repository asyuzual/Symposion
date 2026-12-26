// Agent-facing entry point. A preview uses the same prompt builder as a live round.
import fs from "node:fs";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { checkGuests, positive } from "./arguments.mjs";
import { VERSION } from "./hybrid.mjs";
import { SymposionStore, scrubSecrets } from "./store.mjs";
import { runBlindRound } from "./adapters/index.mjs";
import { guestProtocol } from "./adapters/external.mjs";
import { listAdapters } from "./adapters/registry.mjs";

const app = { name: "symposion", version: VERSION };
const common = { json: { type: "boolean" }, help: { type: "boolean", short: "h" } };
const ask = {
  ...common, goal: { type: "string" }, guests: { type: "string" },
  workspace: { type: "string" }, home: { type: "string" }, id: { type: "string" },
  "max-prompt-bytes": { type: "string" }, timeout: { type: "string" },
  run: { type: "boolean" }, "dry-run": { type: "boolean" }
};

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
      read: { argv: ["read","<roomId>","--json"], purpose: "Read messages without a participant cursor" },
      usage: { argv: ["usage","<roomId>","--json"], purpose: "Inspect local receipts and unfinished attempts" },
      summon: { argv: ["summon","<roomId>","--runtime","<runtime>","--as","<handle>","--instruction","<request>","--dry-run","--json"],
        effects: "Preview only with --dry-run. Omitting it invokes one client." },
      mcp: { argv: ["mcp"], transport: "stdio", discovery: "tools/list" }
    }
  };
}

async function askOnce(flags) {
  if (flags.run && flags["dry-run"]) throw new Error("Choose --run or --dry-run, not both.");
  if (!flags.goal || !flags.guests) throw new Error("Provide --goal and --guests. See symposion ask --help.");
  for (const [key, value] of Object.entries(flags))
    if (typeof value === "string" && !value.trim()) throw new Error("Empty --" + key);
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
    const { values, tokens } = parseArgs({ args, options: command === "ask" ? ask : common, tokens: true });
    const seen = new Set();
    for (const {name, kind} of tokens) {
      if (kind !== "option") continue;
      if (seen.has(name)) throw new Error("Duplicate flag --" + name);
      seen.add(name);
    }
    if (values.help) {
      const help = command === "ask" ? usage : "symposion describe --json     Inspect commands and adapters offline";
      console.log(json ? JSON.stringify({ ...app, usage: help }) : help);
      return 0;
    }
    if (command === "describe") {
      console.log(JSON.stringify(describe(), null, 2));
      return 0;
    }
    if (command !== "ask") {
      console.log(json ? JSON.stringify(app) : app.version);
      return 0;
    }
    const report = await askOnce(values);
    if (json) console.log(JSON.stringify(report));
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
