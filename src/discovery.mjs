import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const VENDOR_POLICIES = {
  codex: {
    vendor: "OpenAI",
    livePeerAllowed: true,
    headlessSummonAllowed: true,
    policySummary:
      "Invoking the unmodified `codex` CLI (`codex exec` / `codex exec resume`) under your own ChatGPT subscription aligns with OpenAI's official `codex-plugin-cc` precedent. Credentials stay inside Codex CLI; paid API keys are stripped in pure-subscription mode.",
    reference: "https://github.com/openai/codex-plugin-cc",
    verifiedAt: "2026-12-16",
  },
  claude: {
    vendor: "Anthropic",
    livePeerAllowed: true,
    headlessSummonAllowed: true,
    policySummary:
      "Running the unmodified official `claude` binary under your own Claude subscription (or connecting Claude Desktop via native MCP) is permitted for individual use. Extracting or proxying OAuth tokens outside official clients is prohibited and never performed.",
    reference: "https://code.claude.com/docs/en/legal-and-compliance",
    verifiedAt: "2026-12-16",
  },
  antigravity: {
    vendor: "Google",
    livePeerAllowed: true,
    headlessSummonAllowed: true,
    policySummary:
      "Google Antigravity FAQ & Terms of Service (Section 6, verified 2026-12-16) explicitly permit calling unmodified `agy -p` headless—including as a tool or subagent from another harness—plus MCP, ACP, hooks, and documented ConversationService. Extracting OAuth tokens, proxying raw inference, or pooling entitlements across users remains prohibited.",
    reference: "https://antigravity.google/docs/faq & https://antigravity.google/terms",
    verifiedAt: "2026-12-16",
  },
};

export const PAID_API_KEY_VARS = [
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "CODEX_API_KEY",
  "ANTHROPIC_API_KEY",
  "CLAUDE_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "VERTEX_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "OPENAI_BASE_URL",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "ANTIGRAVITY_API_KEY",
];

function whichBinary(name) {
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function compareSemverDesc(a, b) {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

export function isExecutableFile(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function discoverCodexBinary(env = process.env) {
  const override = env.SYMPOSION_CODEX_BIN || env.AGORA_CODEX_BIN;
  if (override && fs.existsSync(override)) {
    const src = env.SYMPOSION_CODEX_BIN ? "env:SYMPOSION_CODEX_BIN" : "env:AGORA_CODEX_BIN";
    return { path: override, source: src };
  }
  const onPath = whichBinary("codex");
  if (onPath) return { path: onPath, source: "PATH" };

  const bundledCandidates = [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex",
    path.join(os.homedir(), "Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"),
  ];
  for (const c of bundledCandidates) {
    if (isExecutableFile(c)) {
      return { path: c, source: "desktop-app:ChatGPT.app" };
    }
  }
  return null;
}

export function discoverClaudeBinary(env = process.env) {
  const override = env.SYMPOSION_CLAUDE_BIN || env.AGORA_CLAUDE_BIN;
  if (override && fs.existsSync(override)) {
    const src = env.SYMPOSION_CLAUDE_BIN ? "env:SYMPOSION_CLAUDE_BIN" : "env:AGORA_CLAUDE_BIN";
    return { path: override, source: src };
  }
  const onPath = whichBinary("claude");
  if (onPath) return { path: onPath, source: "PATH" };

  const localCandidates = [
    path.join(os.homedir(), ".local", "bin", "claude"),
    path.join(os.homedir(), ".claude", "local", "claude"),
  ];
  for (const c of localCandidates) {
    if (isExecutableFile(c)) return { path: c, source: `user:${c}` };
  }

  const base = path.join(os.homedir(), "Library", "Application Support", "Claude", "claude-code");
  try {
    if (fs.existsSync(base)) {
      const versions = fs
        .readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort(compareSemverDesc);
      for (const ver of versions) {
        const verDir = path.join(base, ver);
        const direct = path.join(verDir, "claude");
        if (isExecutableFile(direct)) {
          return { path: direct, source: `desktop-app:Claude.app (${ver})` };
        }
        const subdirs = fs
          .readdirSync(verDir, { withFileTypes: true })
          .filter((d) => d.isDirectory());
        for (const sub of subdirs) {
          const macAppBin = path.join(verDir, sub.name, "claude.app", "Contents", "MacOS", "claude");
          if (isExecutableFile(macAppBin)) {
            return { path: macAppBin, source: `desktop-app:Claude.app (${ver})` };
          }
          const plainBin = path.join(verDir, sub.name, "claude");
          if (isExecutableFile(plainBin)) {
            return { path: plainBin, source: `desktop-app:Claude.app (${ver})` };
          }
        }
      }
    }
  } catch {
    // sandbox or permission denied
  }
  return null;
}

export function discoverAntigravity(env = process.env) {
  let cli = null;
  const override = env.SYMPOSION_AGY_BIN || env.AGORA_AGY_BIN;
  if (override && fs.existsSync(override)) {
    const src = env.SYMPOSION_AGY_BIN ? "env:SYMPOSION_AGY_BIN" : "env:AGORA_AGY_BIN";
    cli = { path: override, source: src };
  } else {
    const onPath = whichBinary("agy");
    if (onPath) {
      cli = { path: onPath, source: "PATH" };
    } else {
      const candidates = [
        path.join(os.homedir(), ".local", "bin", "agy"),
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
      ];
      for (const c of candidates) {
        if (isExecutableFile(c)) {
          cli = { path: c, source: `local:${c}` };
          break;
        }
      }
    }
  }

  const appInstalled = fs.existsSync("/Applications/Antigravity.app");
  const insideSession = Boolean(env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN);
  return {
    cli,
    appInstalled,
    insideSession,
    conversationId: env.ANTIGRAVITY_CONVERSATION_ID || null,
    projectId: env.ANTIGRAVITY_PROJECT_ID || null,
  };
}

function safeExec(bin, args, timeoutMs = 5000) {
  const { SYMPOSION_AGENTS, ...env } = process.env;
  const res = spawnSync(bin, args, {
    env, encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    error: res.error ? res.error.message : null,
  };
}

function inspectClaudeDesktopMcp() {
  const cfgPath = path.join(
    os.homedir(),
    "Library",
    "Application Support",
    "Claude",
    "claude_desktop_config.json"
  );
  try {
    if (!fs.existsSync(cfgPath)) {
      return {
        configExists: false,
        configured: false,
        legacyAgoraConfigured: false,
        path: cfgPath,
      };
    }
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const servers = Object.keys(parsed.mcpServers || {});
    return {
      configExists: true,
      configured: servers.includes("symposion"),
      legacyAgoraConfigured: servers.includes("agora"),
      serverCount: servers.length,
      path: cfgPath,
    };
  } catch (err) {
    return {
      configExists: "unknown",
      configured: false,
      legacyAgoraConfigured: false,
      path: cfgPath,
      error: err?.code === "EPERM" ? "sandbox_blocked" : err?.message,
    };
  }
}

function inspectAgySettings() {
  const settingsPath = path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
  try {
    if (!fs.existsSync(settingsPath)) return { exists: false, useG1Credits: null };
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    return { exists: true, useG1Credits: typeof parsed.useG1Credits === "boolean" ? parsed.useG1Credits : null };
  } catch {
    return { exists: false, useG1Credits: null };
  }
}

export function fetchAgyQuota(agyBinPath) {
  if (!agyBinPath) return null;
  const res = safeExec(agyBinPath, ["usage", "--json"], 6000);
  if (!res.ok || !res.stdout) return null;
  try {
    const parsed = JSON.parse(res.stdout);
    const groups = parsed?.command?.data?.groups;
    if (!Array.isArray(groups)) return null;
    return {
      observable: true,
      groups: groups.map((g) => ({
        name: g.name,
        buckets: (g.buckets || []).map((b) => ({
          id: b.id,
          window: b.window,
          remainingPct:
            typeof b.remaining_fraction === "number"
              ? Math.round(b.remaining_fraction * 1000) / 10
              : null,
          remainingFraction: b.remaining_fraction ?? null,
          resetTime: b.reset_time || null,
        })),
      })),
    };
  } catch {
    return null;
  }
}

export function runDoctor({ checkAuth = true, checkQuota = false, env = process.env } = {}) {
  const presentApiKeyVars = PAID_API_KEY_VARS.filter((k) => Boolean(env[k]));
  const agySettings = inspectAgySettings();
  const claudeDesktopMcp = inspectClaudeDesktopMcp();

  const report = {
    checkedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    desktopApps: {
      antigravity: fs.existsSync("/Applications/Antigravity.app"),
      claude: fs.existsSync("/Applications/Claude.app"),
      chatgpt: fs.existsSync("/Applications/ChatGPT.app"),
      cursor: fs.existsSync("/Applications/Cursor.app"),
    },
    subscriptionSafety: {
      pureSubscriptionDefault: true,
      shellApiKeyVarsDetected: presentApiKeyVars,
      apiKeyVarsStrippedOnSummon: true,
      agyGlobalUseG1Credits: agySettings.useG1Credits,
      agyPerCallOverrideEnforced: '{"useG1Credits":false}',
      agyCreditsOptInSupported: true,
      note:
        presentApiKeyVars.length > 0
          ? `Known credential or provider overrides removed by default: ${presentApiKeyVars.join(", ")}. Check each client login.`
          : "No known billing environment overrides detected. agy receives useG1Credits=false by default (explicit per-call opt-in available). Check each client login.",
    },
    runtimes: {},
  };

  // 1. OpenAI Codex
  const codexBin = discoverCodexBinary(env);
  if (codexBin) {
    const ver = safeExec(codexBin.path, ["--version"]);
    let auth = { status: "unchecked", detail: "" };
    if (checkAuth) {
      const login = safeExec(codexBin.path, ["login", "status"]);
      const combined = `${login.stdout} ${login.stderr}`.trim();
      if (login.ok && /api[ _-]?key/i.test(combined)) {
        auth = { status: "check_billing", detail: "API-key login detected. Check your Codex account before inviting." };
      } else if (login.ok && /logged in/i.test(combined)) {
        auth = { status: "logged_in", detail: login.stdout || combined };
      } else if (/operation not permitted/i.test(combined)) {
        auth = { status: "sandbox_blocked", detail: "Run outside sandbox to check ~/.codex login status." };
      } else {
        auth = { status: "logged_out", detail: combined || "Sign in via ChatGPT Desktop or run `codex login`." };
      }
    }
    report.runtimes.codex = {
      installed: true,
      binary: codexBin.path,
      source: codexBin.source,
      version: ver.stdout.split("\n").pop() || "unknown",
      auth,
      quota: {
        observable: false,
        note: "Codex CLI does not expose remaining ChatGPT subscription quota percentage.",
      },
      canSummon: auth.status === "logged_in",
      policy: VENDOR_POLICIES.codex,
    };
  } else {
    report.runtimes.codex = {
      installed: false,
      binary: null,
      source: null,
      version: null,
      auth: { status: "missing", detail: "Install ChatGPT Desktop app or Codex CLI." },
      quota: { observable: false, note: "Not installed." },
      canSummon: false,
      policy: VENDOR_POLICIES.codex,
    };
  }

  // 2. Anthropic Claude (Claude Desktop MCP + Claude Code CLI)
  const claudeBin = discoverClaudeBinary(env);
  if (claudeBin) {
    const ver = safeExec(claudeBin.path, ["--version"]);
    let auth = { status: "unchecked", detail: "" };
    if (checkAuth) {
      const statusRes = safeExec(claudeBin.path, ["auth", "status"]);
      try {
        const parsed = JSON.parse(statusRes.stdout);
        const paidLogin = /api[_ -]?key|bedrock|vertex|foundry/i.test([parsed.authMethod,parsed.apiProvider].join(" "));
        auth = paidLogin ? {status:"check_billing", detail:"Check your Claude login and billing provider."} : parsed.loggedIn
          ? {
              status: "logged_in",
              detail: `authMethod=${parsed.authMethod}, apiProvider=${parsed.apiProvider}`,
              authMethod: parsed.authMethod,
            }
          : {
              status: "logged_out",
              detail: claudeDesktopMcp.configured || claudeDesktopMcp.legacyAgoraConfigured
                ? "Claude Desktop MCP is configured (join live from Claude Desktop), or run `claude auth login` for automated CLI summon."
                : "CLI not signed in yet. Run `symposion setup --apply` to attach Claude Desktop via MCP, or run `claude auth login` for automated summon.",
            };
      } catch {
        const combined = `${statusRes.stdout} ${statusRes.stderr}`.trim();
        auth = /operation not permitted/i.test(combined)
          ? { status: "sandbox_blocked", detail: "Run outside sandbox to inspect Claude CLI auth." }
          : { status: "unknown", detail: combined };
      }
    }
    report.runtimes.claude = {
      installed: true,
      binary: claudeBin.path,
      source: claudeBin.source,
      version: ver.stdout.split("\n")[0] || "unknown",
      auth,
      desktopMcp: claudeDesktopMcp,
      quota: {
        observable: false,
        note: "Claude CLI does not expose remaining subscription quota percentage.",
      },
      canSummon: auth.status === "logged_in",
      policy: VENDOR_POLICIES.claude,
    };
  } else {
    report.runtimes.claude = {
      installed: false,
      binary: null,
      source: null,
      version: null,
      auth: {
        status: "missing",
        detail: report.desktopApps.claude
          ? "Claude.app installed. Run `symposion setup --apply --client claude-desktop` to attach via MCP."
          : "Install Claude Desktop or Claude Code CLI.",
      },
      desktopMcp: claudeDesktopMcp,
      quota: { observable: false, note: "Not installed." },
      canSummon: false,
      policy: VENDOR_POLICIES.claude,
    };
  }

  // 3. Google Antigravity (`agy` CLI + Antigravity.app)
  const agy = discoverAntigravity(env);
  let agyVersion = null;
  let agyAuth;
  let agyCanSummon = false;
  let agyQuota = {
    observable: false,
    note: "Run `symposion doctor --quota` (or `agy usage --json`) to inspect Antigravity quota windows.",
  };

  if (agy.cli) {
    const ver = safeExec(agy.cli.path, ["--version"]);
    agyVersion = ver.stdout.split("\n")[0] || "unknown";
    if (checkAuth) {
      const st = safeExec(agy.cli.path, ["login", "--status"]);
      if (st.ok) {
        agyAuth = { status: "logged_in", detail: st.stdout || "Authenticated via `agy login`" };
        agyCanSummon = true;
        if (checkQuota) {
          const q = fetchAgyQuota(agy.cli.path);
          if (q) agyQuota = q;
        }
      } else if (/operation not permitted/i.test(`${st.stdout} ${st.stderr}`)) {
        agyAuth = { status: "sandbox_blocked", detail: "Run outside sandbox to verify `agy login --status`." };
      } else {
        agyAuth = { status: "logged_out", detail: st.stderr || st.stdout || "Run `agy login` to enable `agy -p` summon." };
      }
    } else {
      agyAuth = { status: "unchecked", detail: "" };
    }
  } else if (agy.insideSession) {
    agyAuth = {
      status: "active_session",
      detail:
        "Running natively inside Antigravity.app (live Peer + ConversationService ready). Install `agy` CLI (`curl -fsSL https://antigravity.google/cli/install.sh | bash && agy login`) to allow external agents like Codex to summon Antigravity via `agy -p`.",
    };
  } else if (agy.appInstalled) {
    agyAuth = {
      status: "desktop_app",
      detail: "Antigravity.app installed (join via MCP/CLI). Install `agy` CLI for automated `agy -p` summon.",
    };
  } else {
    agyAuth = { status: "missing", detail: "Install Antigravity.app or `agy` CLI." };
  }

  report.runtimes.antigravity = {
    installed: Boolean(agy.cli || agy.appInstalled),
    binary: agy.cli?.path ?? null,
    source: agy.cli?.source ?? (agy.appInstalled ? "desktop-app:Antigravity.app" : null),
    version: agyVersion,
    insideSession: agy.insideSession,
    conversationId: agy.conversationId,
    auth: agyAuth,
    quota: agyQuota,
    canSummon: agyCanSummon,
    canUseConversationService: agy.insideSession,
    policy: VENDOR_POLICIES.antigravity,
  };

  return report;
}
