import { VERSION } from "./hybrid.mjs";
// Metadata only. Never start a thread, send a prompt, or read provider credentials.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { discoverAntigravity, discoverClaudeBinary, discoverCodexBinary, PAID_API_KEY_VARS } from "./discovery.mjs";

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const timeout = 8000;
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9_.:/\[\]-]{0,159}$/;
function cleanEnv(runtime) {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => {
    if (k === "SYMPOSION_AGENTS" || PAID_API_KEY_VARS.includes(k)) return false;
    if (runtime === "codex" && k === "CODEX_HOME") return true;
    if (runtime === "claude" && k === "CLAUDE_CONFIG_DIR") return true;
    return !/^(?:CODEX|OPENAI|CLAUDE|ANTHROPIC|ANTIGRAVITY)_/.test(k);
  }));
}
function normalize(entries) {
  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    if (typeof entry.id !== "string" || !modelId.test(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    result.push({ id: entry.id, label: typeof entry.label === "string" ? entry.label.slice(0, 180) : entry.id });
    if (result.length >= 250) break;
  }
  return result;
}

export function parseAgyModels(stdout) {
  // Official agy models format: one slug + display label per line, separated by whitespace.
  const plain = String(stdout).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  return normalize(plain.split(/\r?\n/).flatMap(line => {
    const m = line.trim().match(/^([a-zA-Z0-9][a-zA-Z0-9_.:/\[\]-]+)\s{2,}(.+)$/);
    // Headers, notices and incidental status output aren't model identifiers.
    return m && /[-.]/.test(m[1]) ? [{ id: m[1], label: m[2].trim() }] : [];
  }));
}

export function listCodexModels(bin, { env = cleanEnv("codex"), timeoutMs = timeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["app-server", "--listen", "stdio://"], { env, stdio: ["pipe", "pipe", "ignore"] });
    let done = false, buffer = "", id = 1, pages = 0;
    const models = [], cursors = new Set();
    const timer = setTimeout(() => finish(new Error("Model listing timed out")), timeoutMs);
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill("SIGKILL");
      error ? reject(error) : resolve(normalize(models));
    }
    const send = msg => { if (!done) child.stdin.write(JSON.stringify(msg) + "\n"); };
    function page(cursor) {
      if (++pages > 12) return finish(new Error("Model catalog too large"));
      send({ id: ++id, method: "model/list", params: { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) } });
    }
    child.on("error", finish);
    child.stdin.on("error", finish);
    child.on("close", () => finish(new Error("Model listing ended early")));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (done) return;
      buffer += chunk;
      if (buffer.length > 1024 * 1024) return finish(new Error("Model catalog too large"));
      let end;
      while (!done && (end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg?.id !== id) continue;
        if (msg.error || !msg.result) return finish(new Error("Client rejected model listing"));
        if (id === 1) {
          send({ method: "initialized" });
          page(null);
        } else {
          if (!Array.isArray(msg.result.data)) return finish(new Error("Invalid model list"));
          for (const item of msg.result.data) if (item && !item.hidden) {
            models.push({ id: item.model || item.id, label: item.displayName });
          }
          const cursor = msg.result.nextCursor;
          if (!cursor) return finish();
          if (typeof cursor !== "string" || cursors.has(cursor)) return finish(new Error("Invalid model cursor"));
          cursors.add(cursor);
          page(cursor);
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "symposion", title: "Symposion", version: VERSION } } });
  });
}

const aliases = [{id:"sonnet",label:"Sonnet"},{id:"opus",label:"Opus"},{id:"haiku",label:"Haiku"}];
const result = (runtime, source, models, note) => ({ runtime, source, models, note });
async function fetchModels(runtime) {
  try {
    if (runtime === "antigravity") {
      const cli = discoverAntigravity().cli;
      if (!cli) throw new Error("Not installed");
      const { stdout } = await exec(cli.path, ["models"], { env: cleanEnv(runtime), timeout, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" });
      const models = parseAgyModels(stdout);
      if (!models.length) throw new Error("No catalog");
      return result(runtime, "client", models, "Listed by Antigravity. Quota is checked on use.");
    }
    if (runtime === "codex") {
      const cli = discoverCodexBinary();
      if (!cli) throw new Error("Not installed");
      const models = await listCodexModels(cli.path);
      if (!models.length) throw new Error("No catalog");
      return result(runtime, "client", models, "Codex catalog; account access and quota are checked on use.");
    }
    if (runtime === "claude") {
      const cli = discoverClaudeBinary();
      if (!cli) throw new Error("Not installed");
      // Optional official SDK: no install or API-key use by Symposion.
      require.resolve("@anthropic-ai/claude-agent-sdk");
      const helper = fileURLToPath(new URL("./models-claude.mjs", import.meta.url));
      const { stdout } = await exec(process.execPath, [helper, cli.path], { env: cleanEnv(runtime), timeout: timeout + 2000, maxBuffer: 1024 * 1024, killSignal:"SIGKILL" });
      const models = normalize(JSON.parse(stdout));
      if (!models.length) throw new Error("No catalog");
      return result(runtime, "client", models, "Listed by Claude Code through its official SDK. Quota is checked on use.");
    }
  } catch {
    if (runtime === "claude") return result(runtime, "aliases", aliases, "Common Claude aliases, not account-verified. Optional Agent SDK enables live listing.");
    return result(runtime, "unavailable", [], "Client catalog unavailable. Use default or enter a model ID.");
  }
  return result(runtime, "unavailable", [], "This adapter has no model-listing interface.");
}

export function createModelCatalog({ ttlMs = 30_000, load = fetchModels } = {}) {
  const cache = new Map(), pending = new Map();
  return async (runtime, refresh = false) => {
    if (!["codex","claude","antigravity"].includes(runtime)) return result(runtime, "unavailable", [], "This adapter has no model-listing interface.");
    const existing = cache.get(runtime);
    if (!refresh && existing && Date.now() - existing.at < ttlMs) return existing.value;
    if (pending.has(runtime)) return pending.get(runtime);
    const task = Promise.resolve().then(() => load(runtime)).then(value => {
      cache.set(runtime, { at: Date.now(), value });
      return value;
    }).finally(() => pending.delete(runtime));
    pending.set(runtime, task);
    return task;
  };
}
