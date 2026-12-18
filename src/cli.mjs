import { listAdapters, activeIds } from "./adapters/registry.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SymposionStore, defaultBaseDir } from "./store.mjs";
import { runDoctor } from "./discovery.mjs";
import { roomUsage } from "./usage.mjs";
import { summonIntoRoom, runBlindRound, runRelay } from "./adapters/index.mjs";
import { startStdioMcpServer } from "./mcp-server.mjs";
import { createUiServer } from "./ui-server.mjs";
import { runSetup, runUninstall } from "./setup.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "..", "bin", "symposion.mjs");

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function printOut(data, asJson, humanPrinter) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    humanPrinter(data);
  }
}

export async function runCli(argv) {
  const { positionals, flags } = parseArgs(argv);
  // Zero-friction default: running `symposion` with no args opens the local Salon UI
  const cmd = flags.help ? "help" : positionals[0] || "open";
  const asJson = Boolean(flags.json);
  const baseDir = flags.home ? path.resolve(String(flags.home)) : defaultBaseDir();
  const store = new SymposionStore(baseDir);
  const limits = {
    dryRun: Boolean(flags["dry-run"]),
    pureSubscription: flags["allow-api-fallback"] !== true,
    allowClaudeViaGoogle: flags["allow-claude-via-google"] === true,
    allowG1Credits: flags["allow-g1-credits"] === true,
    allowClaudeWeb: flags["allow-claude-web"] === true,
    maxPromptBytes: flags["max-prompt-bytes"] === undefined ? null :
      /^\d+$/.test(String(flags["max-prompt-bytes"])) ? Number(flags["max-prompt-bytes"]) : NaN,
  };

  try {
    switch (cmd) {
      case "help":
      case "--help":
      case "-h":
        printHelp();
        return 0;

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
          baseDir,
          workspace: flags.workspace || process.cwd(),
          client: flags.client || "all",
          apply: Boolean(flags.apply),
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
          apply: Boolean(flags.apply),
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
              `    - @${p.handle} (${p.vendor}/${p.model}, cursor=${p.lastSeenSeq}, turns=${p.turns}${p.nativeSessionId ? `, thread=${p.nativeSessionId}` : ""})`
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
        const specs = String(flags.guests || flags.between || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const res = await runBlindRound(store, roomId, specs, {
          instruction: flags.instruction || null,
          effort: flags.effort || null,
          access: flags.access || "read",
          timeoutMs: flags.timeout ? Number.parseInt(String(flags.timeout), 10) * 1000 : 180_000,
          ...limits,
        });
        printOut(res, asJson, (r) => {
          if (limits.dryRun) return console.log(JSON.stringify(r, null, 2));
          console.log(`Blind Round completed (snapshot seq=${r.snapshotSeq}, zero cross-visibility, zero precedent anchoring):`);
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
          effort: flags.effort || null,
          access: flags.access || "read",
          instruction: flags.instruction || null,
          timeoutMs: flags.timeout ? Number.parseInt(String(flags.timeout), 10) * 1000 : 180_000,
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
        const specs = String(flags.between || flags.guests || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const maxTurns = flags.turns === undefined ? 4 : Number(String(flags.turns));
        const result = await runRelay(store, roomId, specs, {
          maxTurns,
          directed: flags.directed === true, compact: flags.compact === true,
          effort: flags.effort || null,
          access: flags.access || "read",
          instruction: flags.instruction || null,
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
                `  Resumed @${item.handle} (preserved cursor=${item.lastSeenSeq}, thread=${item.nativeSessionId || "none"})`
              );
            }
          }
        });
        return 0;
      }

      case "mcp": {
        await startStdioMcpServer({ baseDir });
        return 0;
      }

      case "open":
      case "ui": {
        const port = flags.port ? Number.parseInt(String(flags.port), 10) : 4321;
        if (flags["web-origin"] && flags.hybrid !== true) throw new Error("--web-origin requires --hybrid");
        if (flags.hybrid === true && port !== 4321) throw new Error("Hybrid requires port 4321");
        const ui = createUiServer({ baseDir, port, hybrid: flags.hybrid === true, webOrigin: flags["web-origin"] || undefined });
        const info = await ui.listen();
        console.log(`\n  Symposion — Save a seat for Socrates.`);
        console.log(`  Salon UI:      ${info.url} (loopback only)`);
        if (flags.hybrid === true) console.log(`  Pairing:       ${info.url}/pair`);
        console.log(`  Banquet Store: ${baseDir}\n`);
        console.log(`  Press Ctrl+C to close the salon.`);
        await new Promise((resolve) => {
          process.on("SIGINT", () => ui.close().finally(resolve));
          process.on("SIGTERM", () => ui.close().finally(resolve));
        });
        return 0;
      }

      case "config-snippets": {
        const mcpEntry = {
          command: process.execPath,
          args: [BIN_PATH, "mcp", "--home", baseDir],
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
An open-source collaboration space for the AI agents you already use.

Usage: symposion [command] [options]

Getting Started:
  open | ui [--port 4321] [--home DIR] [--hybrid] [--web-origin ORIGIN]     Open the local Editorial Web Salon (default when no command given)
  adapters [--json]                       List supported runtimes and capabilities without running clients
  doctor [--quota] [--json]                Inspect local Desktop Apps, CLIs, auth, pure-subscription safety & quota
  setup [--apply] [--client all|...]       Auto-configure MCP for Antigravity, Claude Desktop, and Codex (with backups)
  uninstall [--apply]                      Cleanly remove Symposion MCP entries (preserves local history)
  migrate [--from DIR]                     Non-destructively copy legacy .agora rooms into Symposion

Banquets & Deliberation:
  host [id] --goal "..." [--mode debate]   Host a new banquet (alias: init)
  banquets | rooms                         List local banquets
  pin <id> <file> [--lines 1-120]          Pin a workspace file zero-copy to the context shelf
  blind <id> --guests codex,antigravity    Run concurrent Blind Round 1 (zero cross-visibility, zero precedent anchoring)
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
  mcp [--home DIR]                         Run zero-dependency stdio MCP server
  config-snippets                          Print manual MCP snippets for Antigravity, Claude Desktop & Codex
`);
}
