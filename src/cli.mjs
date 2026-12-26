import { runAgentCommand } from "./agent-cli.mjs";
import { listAdapters, activeIds } from "./adapters/registry.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SymposionStore, defaultBaseDir } from "./store.mjs";
import { runDoctor } from "./discovery.mjs";
import { roomUsage } from "./usage.mjs";
import { summonIntoRoom, runBlindRound, runRelay } from "./adapters/index.mjs";
import { checkClients, checkGuests, efforts, positive } from "./arguments.mjs";
import { runSetup, runUninstall } from "./setup.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "..", "bin", "symposion.mjs");

function options(strings, switches = "") {
  const result = {};
  for (const name of strings.split(" ")) if (name) result[name] = { type: "string" };
  for (const name of switches.split(" ")) if (name) result[name] = { type: "boolean" };
  return result;
}

const common = { ...options("home", "json"), help: { type: "boolean", short: "h" } };
const guest = options("instruction effort access max-prompt-bytes",
  "dry-run allow-api-fallback allow-claude-via-google allow-g1-credits allow-claude-web");
const commands = {
  mcp: options("", "compact"),
  meter: options("session turn rooms peers budget"),
  replay: options("rev workspace dir","standalone"),
  lab: options(""),
  chat: options("workspace guest files dir"),
  wake: options("workspace"),
  doctor: options("", "no-auth quota"),
  setup: options("workspace client", "apply remove-legacy-agora no-auth compact"),
  "config-snippets": options("", "compact"),
  uninstall: options("workspace client", "apply include-legacy-agora"),
  migrate: options("from"),
  host: options("goal question mode workspace as handle"),
  join: options("as handle vendor runtime model surface role subscription-mode"),
  pin: options("note lines label as handle"),
  claim: options("path as handle note", "release"),
  post: options("as handle intent message summary to severity handoff resolves resolution-status resolution-note", "blind"),
  read: options("as handle since", "peek"),
  blind: { ...guest, ...options("guests between timeout") },
  summon: { ...guest, ...options("runtime as handle role model timeout", "no-resume no-precedents blind compact via-conversation-service") },
  relay: { ...guest, ...options("guests between turns", "no-precedents compact directed") },
  crux: options("kind title detail probe owner as handle"),
  conclude: options("summary message as handle precedent reopen reopening-condition"),
  precedents: options("decision reopen reopening-condition workspace room tags as handle status"),
  resume: options("as handle"),
};
commands.init = commands.host;

function parseCliArgs(args) {
  // Global flags can precede the command. Reject misplaced options after parsing.
  const { values: flags, positionals, tokens } = parseArgs({
    args, options: Object.assign({}, common, ...Object.values(commands)), allowPositionals: true, tokens: true,
  });
  const [cmd = "help", roomId, ...extra] = positionals;
  const seen = new Set();
  for (const { kind, name, value } of tokens) {
    if (kind !== "option") continue;
    if (!Object.hasOwn(common, name) && !Object.hasOwn(commands[cmd] ?? {}, name))
      throw new Error("Unknown option --" + name + " for " + cmd + ".");
    if (seen.has(name)) throw new Error("Duplicate flag --" + name);
    if (value !== undefined && !value.trim()) throw new Error("Empty --" + name);
    seen.add(name);
  }
  if (flags.help) return { positionals, flags };
  if (["summon", "blind", "relay"].includes(cmd)) {
    if (!roomId?.trim() || extra.length) throw new Error(cmd + " expects one room ID.");
    if (cmd === "summon" && !flags.runtime) throw new Error("Missing --runtime.");
    if (flags.guests && flags.between) throw new Error("Choose --guests or --between.");
    if (flags.as && flags.handle) throw new Error("Choose --as or --handle.");
    if (flags.effort && !efforts.includes(flags.effort)) throw new Error("Invalid --effort.");
    for (const key of ["timeout", "max-prompt-bytes", "turns"]) {
      if (flags[key] === undefined) continue;
      flags[key] = positive(flags[key], key, key === "timeout" ? 2147483 : undefined);
    }
  }
  if (["setup", "uninstall", "doctor", "mcp"].includes(cmd) && positionals.length > 1)
    throw new Error(cmd + " takes no positional arguments.");
  if (flags.client) checkClients(flags.client);
  return { positionals, flags };
}

function guestSpecs(flags) {
  const guests = (flags.guests || flags.between || "").split(",").map(s => s.trim());
  checkGuests(guests);
  return guests;
}

function printOut(data, asJson, humanPrinter) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    humanPrinter(data);
  }
}

export async function runCli(argv) {
  const agentCommands = ["ask", "team", "describe", "--version", "-v"];
  if (argv[0] === "--json" && agentCommands.includes(argv[1]))
    return runAgentCommand([argv[1], "--json", ...argv.slice(2)]);
  if (agentCommands.includes(argv[0])) return runAgentCommand(argv);
  if (argv.length === 1 && argv[0] === "--json") return runAgentCommand(["describe", "--json"]);
  let positionals, flags;
  try {
    ({ positionals, flags } = parseCliArgs(argv));
  } catch (err) {
    console.error("Error: " + err.message);
    return 2;
  }
  if (!positionals.length && flags.json && !flags.help) {
    console.log(JSON.stringify({ ok: false, error: { message: "Specify the command first. Try describe --json." } }));
    return 2;
  }
  const cmd = positionals[0];
  if (flags.help || !cmd || cmd === "help") {
    printHelp();
    return 0;
  }
  const asJson = Boolean(flags.json);
  const baseDir = flags.home ? path.resolve(String(flags.home)) : defaultBaseDir();
  const store = new SymposionStore(baseDir);
  const limits = {
    instruction: flags.instruction || null,
    effort: flags.effort || null,
    access: flags.access || "read",
    timeoutMs: (flags.timeout ?? 180) * 1000,
    dryRun: flags["dry-run"] === true,
    pureSubscription: flags["allow-api-fallback"] !== true,
    allowClaudeViaGoogle: flags["allow-claude-via-google"] === true,
    allowG1Credits: flags["allow-g1-credits"] === true,
    allowClaudeWeb: flags["allow-claude-web"] === true,
    maxPromptBytes: flags["max-prompt-bytes"] ?? null,
  };

  try {
    switch (cmd) {
      case "replay": {
        if (positionals.length!==2 || !flags.rev) throw new Error("Use replay NAME --rev REV [--dir DATASET].");
        const {replay}=await import("./lab.mjs");
        const answer=replay(store,{workspace:flags.workspace??process.cwd(),method:positionals[1],
          rev:flags.rev,dir:flags.dir,standalone:flags.standalone});
        console.log(JSON.stringify(answer));
        return answer.status==="paused"?1:0;
      }
      case "meter": {
        if (positionals.length!==1 || !flags.session) throw new Error("Use meter --session FILE [--turn ID] [--budget TOKENS].");
        const {sessionMeter,meter}=await import("./meter.mjs");
        const current=await sessionMeter(flags.session,flags.turn,flags.budget===undefined?undefined:Number(flags.budget));
        if (flags.rooms || flags.peers) {
          const paths=[flags.session,...(flags.peers?.split(",")??[])];
          const ids=paths.map(f=>{const st=fs.statSync(f);return st.dev+":"+st.ino;});
          if(new Set(ids).size!==ids.length) throw new Error("Duplicate usage file.");
          const peers=[];
          for (const file of paths.slice(1)) peers.push((await sessionMeter(file)).host);
          const ledger=meter(store,{host:current.host,rooms:flags.rooms?.split(",")??[],peers});
          console.log(JSON.stringify({...current,peers,ledger}));
        } else console.log(JSON.stringify(current));
        return 0;
      }
      case "chat": {
        const {runChat}=await import("./chat-cli.mjs");
        return await runChat(store,flags,positionals.slice(1));
      }
      case "wake": {
        if(positionals.length>2)throw Error("Use wake [NAME] --workspace DIR");
        const {memoryCall}=await import("./lab.mjs");
        console.log(JSON.stringify(memoryCall(store,flags.workspace??process.cwd(),"resume",positionals[1],{action:"resume"})));
        return 0;
      }
      case "lab": {
        if (positionals.length!==2) throw new Error("Use lab REQUEST.json or lab - for stdin.");
        let args;
        try { args=JSON.parse(fs.readFileSync(positionals[1]==="-"?0:positionals[1],"utf8")); }
        catch { throw new Error("Provide a readable JSON lab request."); }
        const {routeAuto,autoTool}=await import("./adaptive.mjs");
        const {checkArguments}=await import("./arguments.mjs");
        checkArguments(args,autoTool.inputSchema);
        if (!args.lab) throw new Error("Expected lab request.");
        console.log(JSON.stringify(routeAuto(store,args).direct));
        return 0;
      }
      case "adapters": {
        printOut(listAdapters(), asJson, rows => console.table(rows));
        return 0;
      }

      case "doctor": {
        const report = runDoctor({
          checkAuth: !flags["no-auth"],
          checkQuota: Boolean(flags.quota),
        });
        printOut(report, asJson, (r) => {
          console.log(`Symposion Doctor (${r.platform}, Node ${r.nodeVersion})`);
          console.log(
            `Desktop Apps: Antigravity=${r.desktopApps.antigravity ? "yes" : "no"} | Claude=${r.desktopApps.claude ? "yes" : "no"} | ChatGPT=${r.desktopApps.chatgpt ? "yes" : "no"} | Cursor=${r.desktopApps.cursor ? "yes" : "no"}`
          );
          const globalCredits = r.subscriptionSafety.agyGlobalUseG1Credits;
          console.log(`Child CLI guard: ${r.subscriptionSafety.note}`);
          console.log("Antigravity CLI credit setting outside Symposion: " +
            (globalCredits == null ? "unknown" : globalCredits ? "enabled" : "disabled") +
            ". Host applications are separate.");
          console.log("");
          for (const [name, info] of Object.entries(r.runtimes)) {
            const summonLabel = info.canSummon
              ? "SUMMON:READY"
              : info.desktopMcp?.configured || info.desktopMcp?.legacyAgoraConfigured
                ? "PEER:DESKTOP-MCP-READY"
                : info.canUseConversationService
                  ? "PEER:NATIVE + CONVERSATION_SERVICE"
                  : "PEER:ONLY";
            console.log(`- ${name.toUpperCase()} [${summonLabel}]`);
            console.log(`    binary:  ${info.binary || "(none)"} ${info.source ? `(${info.source})` : ""}`);
            if (info.version) console.log(`    version: ${info.version}`);
            console.log(`    auth:    ${info.auth.status} — ${info.auth.detail}`);
            if (info.quota?.observable && info.quota.groups) {
              for (const g of info.quota.groups) {
                const summary = g.buckets.map((b) => `${b.window}=${b.remainingPct}%`).join(", ");
                console.log(`    quota:   ${g.name} (${summary})`);
              }
            }
            if (info.desktopMcp) {
              console.log(
                `    desktop: symposion MCP=${info.desktopMcp.configured ? "yes" : "no"} (legacy agora=${info.desktopMcp.legacyAgoraConfigured ? "yes" : "no"})`
              );
            }
            console.log(`    policy:  ${info.policy.policySummary}`);
          }
        });
        return 0;
      }

      case "setup": {
        const result = runSetup({
          binPath: BIN_PATH,
          compact: flags.compact === true,
          baseDir,
          workspace: flags.workspace || process.cwd(),
          client: flags.client || "all",
          apply: flags.apply === true,
          removeLegacyAgora: Boolean(flags["remove-legacy-agora"]),
          checkAuth: !flags["no-auth"],
        });
        printOut(result, asJson, (r) => {
          console.log(r.apply ? "Symposion Setup (APPLIED)" : "Symposion Setup (DRY RUN — pass --apply to write configs)");
          console.log(`  Shared Banquet Store: ${r.baseDir}`);
          console.log("");
          for (const a of r.actions) {
            console.log(`- ${a.client}: ${a.action} -> ${a.path}${a.backup ? ` (backup: ${a.backup})` : ""}`);
          }
          if (r.nextSteps.length) {
            console.log("\nNext steps:");
            for (const step of r.nextSteps) console.log(`  • ${step}`);
          }
        });
        return 0;
      }

      case "uninstall": {
        const result = runUninstall({
          workspace: flags.workspace || process.cwd(),
          client: flags.client || "all",
          apply: flags.apply === true,
          includeLegacyAgora: Boolean(flags["include-legacy-agora"]),
        });
        printOut(result, asJson, (r) => {
          console.log(r.apply ? "Symposion Uninstall (APPLIED)" : "Symposion Uninstall (DRY RUN — pass --apply to remove MCP entries)");
          for (const a of r.actions) {
            console.log(`- ${a.client}: ${a.action} -> ${a.path}${a.backup ? ` (backup: ${a.backup})` : ""}`);
          }
          console.log(`\n${r.note}`);
        });
        return 0;
      }

      case "migrate": {
        const candidates = flags.from
          ? [path.resolve(String(flags.from))]
          : [path.join(process.cwd(), ".agora"), path.join(os.homedir(), ".agora")];
        const source = candidates.find((c) => fs.existsSync(path.join(c, "rooms")));
        if (!source) {
          printOut({ migrated: [], skipped: [], note: "No legacy .agora/rooms directory found." }, asJson, (r) => {
            console.log(r.note);
          });
          return 0;
        }
        const res = store.migrateFromAgora(source);
        printOut(res, asJson, (r) => {
          console.log(`Migrated legacy Agora rooms from ${r.source} -> ${r.target} (non-destructive copy):`);
          console.log(`  Migrated (${r.migrated.length}): ${r.migrated.join(", ") || "(none)"}`);
          if (r.skipped.length) console.log(`  Skipped existing (${r.skipped.length}): ${r.skipped.join(", ")}`);
        });
        return 0;
      }

      case "host":
      case "init": {
        const roomId = positionals[1] || null;
        const room = store.createRoom({
          id: roomId,
          goal: flags.goal || flags.question,
          mode: flags.mode || "debate",
          workspace: flags.workspace || process.cwd(),
          createdBy: flags.as || flags.handle || "human",
        });
        printOut(
          { room, markdownPath: store.markdownFile(room.id) },
          asJson,
          ({ room: r, markdownPath }) => {
            console.log(`Hosted Symposion banquet "${r.id}" (${r.mode})`);
            console.log(`  Question:  ${r.goal}`);
            console.log(`  Workspace: ${r.workspace}`);
            console.log(`  Folio MD:  ${markdownPath}`);
          }
        );
        return 0;
      }

      case "rooms":
      case "banquets": {
        const rooms = store.listRooms();
        printOut({ rooms }, asJson, ({ rooms: list }) => {
          if (list.length === 0) {
            console.log(`No banquets in ${store.roomsDir}. Host one with: symposion host --goal "What shall we praise tonight?"`);
            return;
          }
          for (const r of list) {
            console.log(
              `- ${r.id} [${r.mode} · ${r.status}] seq=${r.seq} guests=${r.participants.length} openObj=${r.openObjections} cruxes=${r.openCruxes}`
            );
            console.log(`    ${r.goal}`);
          }
        });
        return 0;
      }

      case "join": {
        const roomId = positionals[1];
        const p = store.joinParticipant(roomId, {
          handle: flags.as || flags.handle,
          vendor: flags.vendor || "other",
          runtime: flags.runtime || "peer",
          model: flags.model || "unknown",
          surface: flags.surface || "cli",
          role: flags.role || "guest",
          subscriptionMode: flags["subscription-mode"] || "native-peer",
        });
        printOut(p, asJson, (x) => {
          console.log(`Seated @${x.handle} (${x.vendor}/${x.model}, ${x.surface}) in banquet "${roomId}".`);
        });
        return 0;
      }

      case "pin": {
        const roomId = positionals[1];
        const target = positionals[2] || flags.note;
        const kind = flags.note ? "note" : "file";
        const pin = store.pinContext(roomId, {
          kind,
          target,
          note: flags.note || null,
          lines: flags.lines || null,
          label: flags.label || null,
          pinnedBy: flags.as || flags.handle || "human",
        });
        printOut(pin, asJson, (p) => {
          console.log(`Pinned ${p.id} (${p.kind}: ${p.label}, sha256:${p.sha256}) into "${roomId}".`);
        });
        return 0;
      }

      case "claim": {
        const roomId = positionals[1];
        const pattern = flags.path || positionals[2];
        const handle = flags.as || flags.handle;
        const claims = store.claimPath(roomId, {
          handle,
          pattern,
          note: flags.note || "",
          release: Boolean(flags.release),
        });
        printOut({ claims }, asJson, () => {
          console.log(
            flags.release
              ? `Released claim "${pattern}" for @${handle}.`
              : `Claimed "${pattern}" for @${handle}.`
          );
        });
        return 0;
      }

      case "post": {
        const roomId = positionals[1];
        const resolutions = flags.resolves
          ? String(flags.resolves)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
              .map((id) => ({
                id,
                status: flags["resolution-status"] || "agreed",
                note: flags["resolution-note"] || "agreed in discourse",
              }))
          : [];
        const msg = store.postMessage(roomId, {
          from: flags.as || flags.handle || "human",
          intent: flags.intent || "fyi",
          body: flags.message,
          summary: flags.summary || null,
          to: flags.to || null,
          severity: flags.severity || null,
          handoffTo: flags.handoff || null,
          resolutions,
          blindRound: Boolean(flags.blind),
        });
        printOut(msg, asJson, (m) => {
          console.log(`Posted #${m.seq} by @${m.from} [${m.intent}]${m.handoffTo ? ` -> @${m.handoffTo}` : ""}`);
          if (m.ledgerIds.length) console.log(`  Ledger created: ${m.ledgerIds.join(", ")}`);
          if (m.secretRedactions.length) console.log(`  Redacted secrets: ${JSON.stringify(m.secretRedactions)}`);
        });
        return 0;
      }

      case "read": {
        const roomId = positionals[1];
        const reader = flags.as || flags.handle;
        const data = reader
          ? store.readDeltaForParticipant(roomId, reader, {
              advanceCursor: !flags.peek,
            })
          : {
              room: store.roomSummary(store.loadRoom(roomId)),
              messages: store.readMessages(roomId, {
                since: flags.since ? Number.parseInt(String(flags.since), 10) : 0,
              }),
            };
        printOut(data, asJson, (d) => {
          console.log(`Banquet "${d.room.id}" (seq=${d.room.seq}, status=${d.room.status}, floor=${d.room.floor || "open"})`);
          if (d.messages.length === 0) {
            console.log("  (no new messages)");
            return;
          }
          for (const m of d.messages) {
            console.log(`\n#${m.seq} @${m.from} [${m.intent}] (${m.provenance?.vendor}/${m.provenance?.model})`);
            console.log(m.body);
          }
        });
        return 0;
      }

      case "status": {
        const roomId = positionals[1];
        const summary = store.roomSummary(store.loadRoom(roomId));
        printOut(summary, asJson, (s) => {
          console.log(`Banquet "${s.id}" [${s.mode} · ${s.status}] — ${s.goal}`);
          console.log(`  Seq: ${s.seq} | Phase: ${s.phase} | Floor: ${s.floor ? `@${s.floor}` : "open"} | Folio: ${s.markdownPath}`);
          console.log(`  Guests:`);
          for (const p of Object.values(s.participants)) {
            console.log(
              `    - @${p.handle} (${p.vendor}/${p.model}, cursor=${p.delivery?.through ?? p.lastSeenSeq}, turns=${p.turns}${p.nativeSessionId ? `, thread=${p.nativeSessionId}` : ""})`
            );
          }
          const r = s.typedResidue;
          console.log(
            `  Typed Residue: ${r.valueForks.length} value fork(s), ${r.empiricalProbes.length} empirical probe(s), ${r.openObjections.length} open objection(s), ${r.unverifiedAgreements.length} agreed-unverified, ${r.verifiedObjections.length} probed/verified`
          );
          if (s.pins.length) console.log(`  Pins: ${s.pins.map((p) => `${p.id}:${p.label}`).join(", ")}`);
        });
        return 0;
      }

      case "usage": {
        const data = roomUsage(store, positionals[1]);
        printOut(data, asJson, r => {
          for (const x of r.routes) {
            console.log(`${x.provider} · ${x.model} · @${x.handle} | measured ${x.metered}/${x.turns} | ` +
              (x.metered ? `${x.fresh} fresh + ${x.cached} cached, ${x.output} out` : "tokens unknown"));
          }
          for (const a of r.unpublished) console.log(`${a.at} · ${a.provider} · @${a.handle} · ${a.state} (no published turn)`);
          console.log(`Unmetered peer posts: ${r.unmeteredPeerPosts}. Compact prompt bytes saved: ${r.savedBytes}.`);
          if (r.unreadableRows) console.log(`Unreadable attempt records: ${r.unreadableRows}`);
          console.log(r.note);
        });
        return 0;
      }

      case "blind": {
        const roomId = positionals[1];
        const specs = guestSpecs(flags);
        const res = await runBlindRound(store, roomId, specs, limits);
        printOut(res, asJson, (r) => {
          if (limits.dryRun) return console.log(JSON.stringify(r, null, 2));
          console.log(`Blind Round completed (snapshot seq=${r.snapshotSeq}, independent prompts, shared workspace):`);
          for (const item of r.results) {
            if (item.mode === "paused_quota") {
              console.log(`  - @${item.handle}: PAUSED ON QUOTA (${item.reason})`);
            } else {
              console.log(`  - #${item.message.seq} @${item.message.from} (${item.message.provenance?.model}): ${item.message.summary}`);
            }
          }
          for (const err of r.errors) {
            console.log(`  - ERROR (${JSON.stringify(err.guest)}): ${err.error}`);
          }
        });
        return res.errors.length ? 1 : 0;
      }

      case "summon": {
        const roomId = positionals[1];
        const res = await summonIntoRoom(store, roomId, {
          runtime: flags.runtime,
          handle: flags.as || flags.handle || null,
          role: flags.role || null,
          model: flags.model || null,
          noResume: Boolean(flags["no-resume"]),
          noPrecedents: Boolean(flags["no-precedents"]),
          blindRound: Boolean(flags.blind),
          ...limits,
          compact: flags.compact === true,
          viaConversationService: Boolean(flags["via-conversation-service"]),
        });
        printOut(res, asJson, (r) => {
          if (r.mode === "preview") return console.log(JSON.stringify(r, null, 2));
          if (r.mode === "async_conversation_created") {
            console.log(`Launched native Antigravity conversation: ${r.conversationId} (@${r.handle})`);
            console.log(`  ${r.detail}`);
            return;
          }
          if (r.mode === "paused_quota") {
            console.log(`Paused @${r.handle} on quota limit. No retry started.`);
            console.log(`  Preserved cursor: seq=${r.preservedCursor} | thread=${r.preservedSessionId || "none"}`);
            if (r.resetAt) console.log(`  Estimated reset:  ${r.resetAt}`);
            console.log(`  Reason:           ${r.reason}`);
            console.log(`  To resume later:  ${r.resumeHint}`);
            return;
          }
          const m = r.message;
          console.log(
            `Invited @${m.from} [${r.mode}, delta=${r.deltaCount}, prompt=${r.promptBytes}B, intent=${m.intent}] (thread=${r.sessionId || "none"})`
          );
          if (r.recalledPrecedentIds?.length) {
            console.log(`  Delayed precedent recall surfaced: ${r.recalledPrecedentIds.join(", ")}`);
          }
          if (m.usage) {
            const cumNote = m.usage.threadCumulative
              ? ` | thread-cum: in=${m.usage.threadCumulative.inputTokens} out=${m.usage.threadCumulative.outputTokens}`
              : "";
            console.log(
              `  Turn tokens: fresh-in=${m.usage.uncachedInputTokens} cached-in=${m.usage.cachedInputTokens} total-in=${m.usage.inputTokens} out=${m.usage.outputTokens}${cumNote} | ${(m.latencyMs / 1000).toFixed(1)}s`
            );
          }
          console.log(`  Summary: ${m.summary}`);
          if (m.ledgerIds.length) console.log(`  New ledger items: ${m.ledgerIds.join(", ")}`);
          if (m.handoffTo) console.log(`  Handoff -> @${m.handoffTo}`);
        });
        return 0;
      }

      case "relay": {
        const roomId = positionals[1];
        const specs = guestSpecs(flags);
        const result = await runRelay(store, roomId, specs, {
          maxTurns: flags.turns ?? 4,
          directed: flags.directed === true, compact: flags.compact === true,
          noPrecedents: Boolean(flags["no-precedents"]),
          ...limits,
        });
        printOut(result, asJson, (r) => {
          if (limits.dryRun) return console.log(JSON.stringify(r, null, 2));
          console.log(`Relay finished after ${r.turns.length} turn(s) (stopReason=${r.stopReason}).`);
          for (const t of r.turns) {
            if (t.mode === "paused_quota") {
              console.log(`  - @${t.handle}: PAUSED ON QUOTA`);
            } else {
              console.log(`  - #${t.message.seq} @${t.message.from} [${t.mode}]: ${t.message.summary}`);
            }
          }
        });
        return 0;
      }

      case "crux": {
        const roomId = positionals[1];
        const crux = store.recordCrux(roomId, {
          kind: flags.kind || "value_fork",
          title: flags.title || positionals[2],
          detail: flags.detail || "",
          probe: flags.probe || null,
          owner: flags.owner || "human",
          raisedBy: flags.as || flags.handle || "human",
        });
        printOut(crux, asJson, (c) => {
          console.log(`Recorded ${c.id} [${c.kind}]: ${c.title}${c.probe ? ` (probe: ${c.probe})` : ""}`);
        });
        return 0;
      }

      case "conclude": {
        const roomId = positionals[1];
        const result = store.concludeRoom(roomId, {
          summary: flags.summary || flags.message || "",
          decidedBy: flags.as || flags.handle || "human",
          precedent: flags.precedent
            ? {
                decision: flags.precedent,
                reopeningCondition: flags.reopen || flags["reopening-condition"] || null,
              }
            : null,
        });
        printOut(result, asJson, (r) => {
          console.log(`Concluded the evening for "${roomId}".`);
          console.log(
            `  Typed Residue: ${r.typedResidue.valueForks.length} value fork(s), ${r.typedResidue.empiricalProbes.length} empirical probe(s), ${r.typedResidue.openObjections.length} open objection(s)`
          );
          if (r.savedPrecedents.length) {
            for (const p of r.savedPrecedents) {
              console.log(`  Saved Precedent ${p.id}: ${p.decision} (Reopen if: ${p.reopeningCondition})`);
            }
          }
        });
        return 0;
      }

      case "precedents": {
        const sub = positionals[1];
        if (sub === "add") {
          const p = store.savePrecedent({
            decision: flags.decision || positionals[2],
            reopeningCondition: flags.reopen || flags["reopening-condition"] || null,
            workspace: flags.workspace || process.cwd(),
            sourceRoomId: flags.room || null,
            tags: flags.tags ? String(flags.tags).split(",") : [],
            decidedBy: flags.as || flags.handle || "human",
          });
          printOut(p, asJson, (x) => {
            console.log(`Saved Precedent ${x.id}: ${x.decision}\n  Reopen if: ${x.reopeningCondition}`);
          });
          return 0;
        }
        const items = store.listPrecedents({
          workspace: flags.workspace || null,
          status: flags.status || null,
        });
        printOut({ precedents: items }, asJson, ({ precedents }) => {
          if (precedents.length === 0) {
            console.log(`No precedents saved yet in ${store.precedentsFile()}.`);
            return;
          }
          for (const p of precedents) {
            console.log(`- ${p.id} [${p.status}] (${p.sourceRoomId || "manual"}): ${p.decision}`);
            console.log(`    Reopen if: ${p.reopeningCondition}`);
          }
        });
        return 0;
      }

      case "resume": {
        const roomId = positionals[1];
        const result = store.resumeParticipantQuota(roomId, flags.as || flags.handle || null);
        printOut(result, asJson, (r) => {
          console.log(`Banquet "${roomId}" status is now "${r.roomStatus}".`);
          if (r.resumed.length === 0) {
            console.log("  No guests were paused on quota.");
          } else {
            for (const item of r.resumed) {
              console.log(
                `  Resumed @${item.handle} (preserved cursor=${item.deliveryThrough ?? item.lastSeenSeq}, thread=${item.nativeSessionId || "none"})`
              );
            }
          }
        });
        return 0;
      }

      case "mcp": {
        const { startStdioMcpServer } = await import("./mcp-server.mjs");
        await startStdioMcpServer({ baseDir, compact:flags.compact });
        return 0;
      }

      case "config-snippets": {
        const mcpEntry = {
          command: process.execPath,
          args: [BIN_PATH, "mcp", ...(flags.compact ? ["--compact"] : []), "--home", baseDir],
        };
        const snippets = {
          antigravity: { path: "~/.gemini/config/mcp_config.json", config: { mcpServers: { symposion: mcpEntry } } },
          claudeDesktop: {
            path: "~/Library/Application Support/Claude/claude_desktop_config.json",
            config: { mcpServers: { symposion: mcpEntry } },
          },
          codexCli: {
            path: "~/.codex/config.toml",
            toml: `[mcp_servers.symposion]\ncommand = ${JSON.stringify(mcpEntry.command)}\nargs = ${JSON.stringify(mcpEntry.args)}`,
          },
        };
        printOut(snippets, asJson, (s) => {
          console.log("MCP Configuration Snippets (or run `symposion setup --apply` to configure automatically):\n");
          console.log("1) Antigravity / Claude Desktop JSON:");
          console.log(JSON.stringify(s.antigravity.config, null, 2));
          console.log("\n2) Codex CLI (~/.codex/config.toml):");
          console.log(s.codexCli.toml);
        });
        return 0;
      }

      default:
        console.error(`Unknown command "${cmd}". Run \`symposion --help\`.`);
        return 1;
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function printHelp() {
  console.log(`Symposion — Save a seat for Socrates.
Coordinate AI agents from the command line or through stdio MCP.

Usage: symposion [command] [options]

For agents:
  describe --json                          Inspect commands, outputs and available adapters offline
  ask --goal "..." --guests codex,claude   Preview independent reviews. Add --run to create a room and call clients
  ask --help                               Input, workspace, JSON and quota options
  team --plan plan.json                    Preview a parallel task plan. Add --run to execute
  team --help                              Dependencies, budgets, outputs and retries
  --version                                Show package version

Getting Started:
  --help, -h                               Show this help (default with no command)
  adapters [--json]                        List supported runtimes and capabilities without running clients
  doctor [--quota] [--json]                Inspect local Desktop Apps, CLIs, auth, pure-subscription safety & quota
  setup [--apply] [--compact] [--client ...]       Auto-configure MCP for Antigravity, Claude Desktop, and Codex (with backups)
  uninstall [--apply]                      Cleanly remove Symposion MCP entries (preserves local history)
  migrate [--from DIR]                     Non-destructively copy legacy .agora rooms into Symposion

Banquets & Deliberation:
  host [id] --goal "..." [--mode debate]   Host a new banquet (alias: init)
  banquets | rooms                         List local banquets
  pin <id> <file> [--lines 1-120]          Pin a workspace file zero-copy to the context shelf
  blind <id> --guests codex,antigravity    Run concurrent Blind Round 1 (independent prompts, shared workspace)
  summon <id> --runtime ${activeIds().join("|")} [--as HANDLE] [--model M] [--effort low|medium|high]
  relay <id> --between codex,antigravity --turns 4   Bounded relay with stagnation & quota guardrails
  post <id> --as human --intent proposal --message "..."
  read <id> [--as HANDLE]                  Incremental delta read
  usage <id> [--json]                      Local route totals and attempts without a published turn
  Guest options: --dry-run --max-prompt-bytes N --allow-claude-via-google
                 --allow-g1-credits (Antigravity only; may consume credits for this invocation)
                 --allow-claude-web (Claude Code read-only; allow WebSearch/WebFetch this invocation)
  summon / relay: --compact                Elide identical bodies and unchanged thread context
  relay: --directed                        Follow explicit handoffs within the roster, then stop
  status <id>                              Inspect guests, typed residue (value forks & probes), and ledger
  crux <id> --kind value_fork|empirical_probe --title "..." [--probe "..."]
  conclude <id> [--summary "..."] [--precedent "..." --reopen "..."]
  precedents [add --decision "..." --reopen "..."]
  resume <id> [--as HANDLE]                Resume after subscription quota resets

Integrations:
  replay NAME --rev REV [--standalone]     Reuse a pinned local method, --dir selects the dataset
  lab REQUEST.json                         Compute, qualify, inspect or run local methods, or read a cost ledger
  chat [TEXT] --workspace DIR              中文对话入口，先在本地处理。/帮助 查看命令
  wake [NAME] --workspace DIR              Recover local work without launching clients
  meter --session FILE [--turn ID] [--budget TOKENS]         Read only usage counters from an explicit host JSONL log
  mcp [--home DIR] [--compact]             Stdio MCP. Use --compact for on-demand tool schemas
  config-snippets [--compact]              Print manual MCP snippets for Antigravity, Claude Desktop & Codex
`);
}
