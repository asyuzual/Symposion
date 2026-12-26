import { runCodexTurn } from "./codex.mjs";
import { runClaudeTurn } from "./claude.mjs";
import { runAntigravityTurn } from "./antigravity.mjs";
import { defineAdapter } from "./contract.mjs";
import { communityCli } from "./community-cli.mjs";
import { discoverDsh } from "./dsh.mjs";
import { externalAgent, installedGuests } from "./external.mjs";
import { community } from "./community.mjs";

const native = [
  defineAdapter({ id: "codex", provider: "OpenAI", vendor: "openai", resume: true, edit: true, runTurn: runCodexTurn }),
  defineAdapter({ id: "claude", provider: "Anthropic", vendor: "anthropic", resume: true, edit: true, runTurn: runClaudeTurn }),
  defineAdapter({ id: "antigravity", provider: "Google", vendor: "google", resume: true, edit: true, runTurn: runAntigravityTurn }),
];

const catalog = new Map();
const optedIn = new Set((process.env.SYMPOSION_ADAPTERS || "").split(",").map(id => id.trim()));
function register(adapter, kind, enabled = kind === "native" || optedIn.has(adapter.id)) {
  if (catalog.has(adapter.id)) throw new Error("Duplicate adapter: " + adapter.id);
  catalog.set(adapter.id, Object.freeze({ ...adapter, kind, enabled }));
}
for (const adapter of native) register(adapter, "native");
for (const spec of community) register(communityCli(spec), "community");

// Validate the whole host configuration before registering any of its guests.
// Keep read, usage and version available even when configuration is malformed.
let configError;
if (process.env.SYMPOSION_AGENTS) {
  let entries;
  try {
    entries = JSON.parse(process.env.SYMPOSION_AGENTS);
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new TypeError();
    const guests = Object.entries(entries).map(([id, argv]) => {
      if (catalog.has(id)) throw new Error("Duplicate adapter");
      return externalAgent(id, argv);
    });
    for (const adapter of guests) register(adapter, "community", true);
  } catch {
    // Refuse ambiguous names, but leave unrelated clients usable.
    for (const key of Object.keys(entries || {})) {
      const id = key.trim().toLowerCase();
      catalog.delete(id === "agy" ? "antigravity" : id);
    }
    configError = "Invalid SYMPOSION_AGENTS. Use a JSON object with unique lowercase guest IDs and absolute command paths.";
    console.error(configError);
  }
}

// Explicit host configuration wins. Never fall back to another command on a bad config.
if (!configError) {
  const dsh = !catalog.has("dsh") && discoverDsh();
  if (dsh) register({ ...dsh, auth: "unchecked" }, "community", true);
  for (const guest of installedGuests()) {
    if (guest.id !== "dsh" && !catalog.has(guest.id)) register(guest, "community", true);
  }
}

export function listAdapters() {
  return [...catalog.values()].map(({ runTurn, ...fields }) => fields);
}

export function activeIds() {
  return listAdapters().filter(a => a.enabled).map(a => a.id);
}

export function getAdapter(name) {
  const id = String(name || "").trim().toLowerCase();
  const adapter = catalog.get(id === "agy" ? "antigravity" : id);
  if (!adapter && id === "dsh" && !configError)
    throw new Error("DeepSeek Harness not found. Put the @deepseek-ai/dsh npm command on PATH and restart Symposion.");
  if (!adapter) throw new Error(configError || "Unknown runtime. Choose " + activeIds().join(", "));
  if (!adapter.enabled) throw new Error(adapter.id + " disabled. Opt in with SYMPOSION_ADAPTERS=" + adapter.id);
  return adapter;
}
