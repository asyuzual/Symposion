import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runDoctor } from "./discovery.mjs";

export const CODEX_AUTO_APPROVE_TOOLS = [
  "symposion_doctor",
  "symposion_list_rooms",
  "symposion_status",
  "symposion_read",
  "symposion_read_pin",
  "symposion_create_room",
  "symposion_join",
  "symposion_post",
  "symposion_pin",
  "symposion_claim",
  "symposion_conclude",
  "symposion_resume",
];

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = `${filePath}.symposion-bak-${stamp}`;
  fs.copyFileSync(filePath, bak);
  return bak;
}

function mergeJsonMcpServer(filePath, entry, { apply, removeLegacyAgora = false }) {
  let exists = false;
  let current = {};
  try {
    exists = fs.existsSync(filePath);
    if (exists) {
      const raw = fs.readFileSync(filePath, "utf8").trim();
      if (raw) current = JSON.parse(raw);
    }
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES") {
      return { path: filePath, exists: "unknown", action: "permission_blocked", applied: false, error: err.message };
    }
    throw err;
  }

  const alreadyConfigured = Boolean(current.mcpServers?.symposion);
  const nextServers = { ...(current.mcpServers || {}), symposion: entry };
  if (removeLegacyAgora && nextServers.agora) {
    delete nextServers.agora;
  }
  const next = { ...current, mcpServers: nextServers };

  if (!apply) {
    return {
      path: filePath,
      exists,
      action: alreadyConfigured ? "would_update" : "would_add",
      applied: false,
    };
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const backup = backupFile(filePath);
  const tmp = `${filePath}.symposion.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return {
    path: filePath,
    exists,
    action: alreadyConfigured ? "updated" : "added",
    backup,
    applied: true,
  };
}

function removeJsonMcpServer(filePath, { apply, serverNames = ["symposion"] }) {
  let exists = false;
  let current = {};
  try {
    exists = fs.existsSync(filePath);
    if (!exists) return { path: filePath, exists: false, action: "not_present", applied: false };
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw) current = JSON.parse(raw);
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES") {
      return { path: filePath, exists: "unknown", action: "permission_blocked", applied: false, error: err.message };
    }
    throw err;
  }

  const servers = { ...(current.mcpServers || {}) };
  const removed = [];
  for (const name of serverNames) {
    if (servers[name]) {
      delete servers[name];
      removed.push(name);
    }
  }
  if (removed.length === 0) {
    return { path: filePath, exists: true, action: "not_present", applied: false };
  }
  if (!apply) {
    return { path: filePath, exists: true, action: `would_remove(${removed.join(",")})`, applied: false };
  }

  const backup = backupFile(filePath);
  const next = { ...current, mcpServers: servers };
  const tmp = `${filePath}.symposion.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return { path: filePath, exists: true, action: `removed(${removed.join(",")})`, backup, applied: true };
}

export function stripMcpTomlSections(raw, serverNames = ["symposion"]) {
  const out = [];
  let skipping = false;
  for (const line of raw.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      const name = header[1].trim();
      skipping = serverNames.some(
        (srv) => name === `mcp_servers.${srv}` || name.startsWith(`mcp_servers.${srv}.`)
      );
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n").trimEnd();
}

export function mergeCodexTomlMcpServer(filePath, entry, { apply, removeLegacyAgora = false }) {
  let exists = false;
  let raw = "";
  try {
    exists = fs.existsSync(filePath);
    raw = exists ? fs.readFileSync(filePath, "utf8") : "";
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES") {
      return { path: filePath, exists: "unknown", action: "permission_blocked", applied: false, error: err.message };
    }
    throw err;
  }

  const lines = [
    "[mcp_servers.symposion]",
    `command = ${JSON.stringify(entry.command)}`,
    `args = [${entry.args.map((a) => JSON.stringify(a)).join(", ")}]`,
    "",
  ];
  const grants = entry.args[2] === "--compact" ? [] : CODEX_AUTO_APPROVE_TOOLS;
  for (const toolName of grants) {
    lines.push(`[mcp_servers.symposion.tools.${toolName}]`, 'approval_mode = "approve"', "");
  }
  const tomlBlock = lines.join("\n");

  const alreadyConfigured = /^\s*\[mcp_servers\.symposion(?:\.[^\]]+)?\]\s*$/m.test(raw);
  if (!apply) {
    return {
      path: filePath,
      exists,
      action: alreadyConfigured ? "would_update" : "would_add",
      applied: false,
    };
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const backup = backupFile(filePath);
  const stripTargets = removeLegacyAgora ? ["symposion", "agora"] : ["symposion"];
  const stripped = stripMcpTomlSections(raw, stripTargets);
  const next = stripped ? `${stripped}\n\n${tomlBlock}` : tomlBlock;
  const tmp = `${filePath}.symposion.tmp.${process.pid}`;
  fs.writeFileSync(tmp, next, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return {
    path: filePath,
    exists,
    action: alreadyConfigured ? "updated" : "added",
    backup,
    applied: true,
  };
}

function removeCodexTomlMcpServer(filePath, { apply, serverNames = ["symposion"] }) {
  let exists = false;
  let raw = "";
  try {
    exists = fs.existsSync(filePath);
    if (!exists) return { path: filePath, exists: false, action: "not_present", applied: false };
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES") {
      return { path: filePath, exists: "unknown", action: "permission_blocked", applied: false, error: err.message };
    }
    throw err;
  }

  const stripped = stripMcpTomlSections(raw, serverNames);
  if (stripped === raw.trimEnd()) {
    return { path: filePath, exists: true, action: "not_present", applied: false };
  }
  if (!apply) {
    return { path: filePath, exists: true, action: `would_remove(${serverNames.join(",")})`, applied: false };
  }
  const backup = backupFile(filePath);
  const tmp = `${filePath}.symposion.tmp.${process.pid}`;
  fs.writeFileSync(tmp, stripped ? stripped + "\n" : "", { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return { path: filePath, exists: true, action: `removed(${serverNames.join(",")})`, backup, applied: true };
}

function clientConfigPaths(workspace) {
  return {
    antigravity: path.join(os.homedir(), ".gemini", "config", "mcp_config.json"),
    "claude-desktop": path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    ),
    "claude-code": path.join(path.resolve(workspace), ".mcp.json"),
    codex: path.join(os.homedir(), ".codex", "config.toml"),
  };
}

export function runSetup({
  binPath,
  baseDir,
  workspace = process.cwd(),
  client = "all",
  apply = false,
  removeLegacyAgora = false,
  checkAuth = true,
  compact = false,
}) {
  const doctor = runDoctor({ checkAuth });
  const entry = {
    command: process.execPath,
    args: [binPath, "mcp", ...(compact ? ["--compact"] : []), "--home", baseDir],
  };

  const selected = new Set(
    client === "all"
      ? ["antigravity", "claude-desktop", "codex"]
      : String(client)
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
  );

  const paths = clientConfigPaths(workspace);
  const actions = [];
  const nextSteps = [];

  if (selected.has("antigravity")) {
    actions.push({
      client: "antigravity",
      ...mergeJsonMcpServer(paths.antigravity, entry, { apply, removeLegacyAgora }),
    });
    if (!doctor.runtimes.antigravity.binary) {
      nextSteps.push(
        "Antigravity CLI (optional, enables Codex/Claude -> Antigravity `agy -p` summon): curl -fsSL https://antigravity.google/cli/install.sh | bash && agy login"
      );
    } else if (doctor.runtimes.antigravity.auth.status !== "logged_in") {
      nextSteps.push("Antigravity CLI: run `agy login` to enable automated `agy -p` summon.");
    }
  }

  if (selected.has("claude-desktop")) {
    actions.push({
      client: "claude-desktop",
      ...mergeJsonMcpServer(paths["claude-desktop"], entry, { apply, removeLegacyAgora }),
    });
    nextSteps.push(
      apply
        ? "Claude Desktop: quit and reopen Claude Desktop (Cmd+Q) so it loads the `symposion` MCP server."
        : "Claude Desktop: re-run with `--apply` and restart Claude Desktop to join banquets via native MCP."
    );
  }

  if (selected.has("claude-code")) {
    actions.push({
      client: "claude-code",
      ...mergeJsonMcpServer(paths["claude-code"], entry, { apply, removeLegacyAgora }),
    });
    if (doctor.runtimes.claude.auth.status !== "logged_in" && doctor.runtimes.claude.binary) {
      nextSteps.push(
        `Claude Code CLI (optional for automated summon): "${doctor.runtimes.claude.binary}" auth login`
      );
    }
  }

  if (selected.has("codex")) {
    actions.push({
      client: "codex",
      ...mergeCodexTomlMcpServer(paths.codex, entry, { apply, removeLegacyAgora }),
    });
    if (doctor.runtimes.codex.auth.status !== "logged_in") {
      nextSteps.push("Codex: sign in via ChatGPT Desktop or run `codex login`.");
    }
  }

  return {
    apply,
    baseDir,
    mcpEntry: entry,
    actions,
    nextSteps,
    doctor,
  };
}

export function runUninstall({
  workspace = process.cwd(),
  client = "all",
  apply = false,
  includeLegacyAgora = false,
} = {}) {
  const selected = new Set(
    client === "all"
      ? ["antigravity", "claude-desktop", "codex"]
      : String(client)
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
  );
  const paths = clientConfigPaths(workspace);
  const serverNames = includeLegacyAgora ? ["symposion", "agora"] : ["symposion"];
  const actions = [];

  for (const c of selected) {
    if (!paths[c]) continue;
    if (c === "codex") {
      actions.push({ client: c, ...removeCodexTomlMcpServer(paths[c], { apply, serverNames }) });
    } else {
      actions.push({ client: c, ...removeJsonMcpServer(paths[c], { apply, serverNames }) });
    }
  }

  return {
    apply,
    serverNames,
    actions,
    note: "Your local banquets and precedents in ~/.symposion are never deleted by uninstall. Remove that directory manually only if you wish to erase local history.",
  };
}
