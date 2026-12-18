import { runCodexTurn } from "./codex.mjs";
import { runClaudeTurn } from "./claude.mjs";
import { runAntigravityTurn } from "./antigravity.mjs";
import { defineAdapter } from "./contract.mjs";
import { communityCli } from "./community-cli.mjs";
import { community } from "./community.mjs";

const native = [
  defineAdapter({ id: "codex", provider: "OpenAI", vendor: "openai", resume: true, edit: true, runTurn: runCodexTurn }),
  defineAdapter({ id: "claude", provider: "Anthropic", vendor: "anthropic", resume: true, edit: true, runTurn: runClaudeTurn }),
  defineAdapter({ id: "antigravity", provider: "Google", vendor: "google", resume: true, edit: true, runTurn: runAntigravityTurn }),
];

const catalog = new Map();
const optedIn = new Set((process.env.SYMPOSION_ADAPTERS || "").split(",").map(id => id.trim()));
function register(adapter, kind) {
  if (catalog.has(adapter.id)) throw new Error("Duplicate adapter: " + adapter.id);
  const enabled = kind === "native" || optedIn.has(adapter.id);
  catalog.set(adapter.id, Object.freeze({ ...adapter, kind, enabled }));
}
for (const adapter of native) register(adapter, "native");
for (const spec of community) register(communityCli(spec), "community");

export function listAdapters() {
  return [...catalog.values()].map(({ runTurn, ...fields }) => fields);
}

export function activeIds() {
  return listAdapters().filter(a => a.enabled).map(a => a.id);
}

export function getAdapter(name) {
  const id = String(name || "").trim().toLowerCase();
  const adapter = catalog.get(id === "agy" ? "antigravity" : id);
  if (!adapter) throw new Error("Unknown runtime. Choose " + activeIds().join(", "));
  if (!adapter.enabled) throw new Error(adapter.id + " disabled. Opt in with SYMPOSION_ADAPTERS=" + adapter.id);
  return adapter;
}
