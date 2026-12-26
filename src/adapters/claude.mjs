import { spawn } from "node:child_process";
import { discoverClaudeBinary, PAID_API_KEY_VARS } from "../discovery.mjs";
import { detectQuotaError, QuotaExhaustedError } from "./quota.mjs";

function cleanClaudeEnv(baseEnv = process.env, { pureSubscription = true } = {}) {
  const { SYMPOSION_AGENTS, ...env } = baseEnv;
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("ANTIGRAVITY_") ||
      key.startsWith("CODEX_") ||
      key.startsWith("OPENAI_") ||
      key === "CLAUDECODE" ||
      key === "CLAUDE_CODE_SSE_PORT" ||
      key === "CLAUDE_CODE_ENTRYPOINT" ||
      key === "CLAUDE_CODE_MESSAGING_SOCKET" ||
      key === "CLAUDE_CODE_MESSAGING_TOKEN"
    ) {
      delete env[key];
    }
    if (pureSubscription && PAID_API_KEY_VARS.includes(key)) {
      delete env[key];
    }
  }
  return env;
}

export function parseClaudeStreamJson(stdout, { terminalOnly = false } = {}) {
  let sessionId = null;
  let sessionChanged = false;
  let compacted = false;
  let model = null;
  let resultText = null;
  let structuredOutput = null;
  let usage = null;
  let rateLimit = null;
  let hasResult = false;
  let isError = false;
  const errors = [];

  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }
    if (evt.session_id) {
      if (sessionId && sessionId !== evt.session_id) sessionChanged = true;
      sessionId = evt.session_id;
    }
    if (evt.type === "system" && evt.subtype === "compact_boundary") compacted = true;
    if (evt.type === "system" && evt.subtype === "init" && evt.model) {
      model = evt.model;
    }
    if (evt.type === "rate_limit_event") {
      rateLimit = evt;
    }
    if (evt.type === "result") {
      // A team receipt must come from one result. Only failures and stream
      // metadata survive a replacement, even if the last result is partial.
      if (terminalOnly) {
        resultText = null;
        structuredOutput = null;
        usage = null;
      }
      hasResult = true;
      isError = Boolean(evt.is_error) || (terminalOnly && (isError || (evt.subtype != null && evt.subtype !== "success")));
      if (evt.structured_output) {
        structuredOutput = evt.structured_output;
      }
      if (typeof evt.result === "string") {
        resultText = evt.result;
      }
      if (Number.isFinite(evt.usage?.input_tokens) && Number.isFinite(evt.usage?.output_tokens)) {
        const cached = evt.usage.cache_read_input_tokens ?? 0;
        const fresh = (evt.usage.input_tokens ?? 0) + (evt.usage.cache_creation_input_tokens ?? 0);
        usage = {
          inputTokens: fresh + cached,
          cachedInputTokens: cached,
          cacheWriteTokens: evt.usage.cache_creation_input_tokens ?? null,
          outputTokens: evt.usage.output_tokens ?? 0,
        };
      }
      if (evt.is_error && evt.result) {
        errors.push(String(evt.result));
      }
    }
  }

  return {
    sessionId,
    sessionChanged,
    compacted,
    model,
    text: hasResult && !isError ? (structuredOutput ? JSON.stringify(structuredOutput) : (resultText ?? "")) : "",
    usage,
    rateLimit,
    hasResult,
    isError,
    errors,
  };
}

export async function runClaudeTurn({
  workspace,
  prompt,
  schema,
  sessionId = null,
  model = null,
  access = "read",
  timeoutMs = 180_000,
  pureSubscription = true,
  allowClaudeWeb = false, team = false, lean = false, frame, persistentBrief = false,
}) {
  const brief = persistentBrief === true;
  if (brief && (team !== true || lean !== true || access !== "read" || pureSubscription !== true ||
    allowClaudeWeb || frame)) throw new Error("A persistent brief requires a text-only read turn.");
  if (allowClaudeWeb === true && access !== "read") throw new Error("Claude web research requires read access.");
  const discovered = discoverClaudeBinary();
  if (!discovered) {
    throw new Error(
      "Claude Code CLI not found on PATH or inside ~/Library/Application Support/Claude/claude-code. Install Claude Code or attach Claude Desktop via MCP."
    );
  }

  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (sessionId) {
    args.push("--resume", sessionId);
  }
  if (model) {
    args.push("--model", model);
  }
  if (access === "edit") {
    args.push("--permission-mode", "auto", "--disallowedTools", "WebSearch,WebFetch");
  } else {
    // --bare disables subscription OAuth. Safe mode retains sign-in, managed
    // policy and normal permissions, without loading local customizations.
    const minimal = team === true && lean === true && (!sessionId || brief) && access === "read" &&
      pureSubscription === true && !allowClaudeWeb;
    if (minimal) {
      args.push("--safe-mode");
      if (!brief) args.push("--no-session-persistence");
      args.push("--permission-prompts", "none");
    }
    const textOnly = minimal && !frame?.files?.length && !frame?.inputs?.some(input => input.path);
    const allowed = textOnly ? [] : ["Read", "Glob", "Grep"];
    // A team worker has no use for the host MCP roster or more agents.
    if (team) args.push("--strict-mcp-config", "--disable-slash-commands", "--tools", allowed.join(","));
    if (allowClaudeWeb === true) allowed.push("WebSearch", "WebFetch");
    args.push("--permission-mode", "dontAsk");
    if (allowed.length) args.push("--allowedTools", allowed.join(","));
    // Bare web-tool grants do not extend the shell sandbox domain allowlist.
    // Do not grant Bash or editing permissions for a research invocation.
    if (allowClaudeWeb === true) args.push("--disallowedTools", "Bash,Edit,Write,NotebookEdit");
    else args.push("--disallowedTools", "WebSearch,WebFetch,Bash,Edit,Write,NotebookEdit"); // No carry-over of web consent on resume.
  }
  if (schema) {
    args.push("--json-schema", JSON.stringify(schema));
  }

  const res = await execWithStdin(discovered.path, args, prompt, {
    cwd: workspace,
    env: cleanClaudeEnv(process.env, { pureSubscription }),
    timeoutMs,
  });

  const parsed = parseClaudeStreamJson(res.stdout, { terminalOnly: team });
  const combinedErr = `${parsed.errors.join("; ")} ${res.stderr}`.trim();

  if (res.code !== 0 || !parsed.hasResult || parsed.isError) {
    const quota = detectQuotaError(combinedErr);
    if (quota.isQuota || parsed.rateLimit?.status === "rejected") {
      throw new QuotaExhaustedError(
        "claude",
        `Claude subscription quota/rate limit reached: ${combinedErr.slice(0, 260)}`,
        {
          resetAt: parsed.rateLimit?.resetsAt || quota.resetAt,
          rawDetail: combinedErr,
        }
      );
    }
    const detail =
      parsed.errors.join("; ") ||
      res.stderr.trim() ||
      (!parsed.hasResult ? "missing terminal result event" : `exit code ${res.code}`);
    if (/not logged in|login|authentication/i.test(detail)) {
      throw new Error(
        `Claude CLI is not signed in (${discovered.source}). Run \`"${discovered.path}" auth login\` for automated CLI summon, OR run \`symposion setup --apply --client claude-desktop\` to join live from Claude Desktop via MCP.`
      );
    }
    throw new Error(`Claude summon failed: ${detail}`);
  }
  if (!parsed.text) {
    throw new Error(`Claude completed without a result payload. stderr: ${res.stderr.slice(0, 400)}`);
  }

  return {
    vendor: "anthropic",
    surface: `claude-code (${discovered.source})`,
    subscriptionMode: pureSubscription ? "claude-cli (known API keys removed)" : "official-claude-login",
    binarySource: discovered.source,
    // A relay must verify the session reported by this turn. Never substitute
    // the requested ID when the client failed to confirm it.
    sessionId: brief ? (parsed.sessionChanged ? null : parsed.sessionId) : parsed.sessionId || sessionId,
    ...(brief && { compacted: parsed.compacted }),
    model: parsed.model || model || "claude-default",
    text: parsed.text,
    usage: parsed.usage,
    usageScope: "turn_delta",
  };
}

function execWithStdin(bin, args, input, { cwd, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timeoutError, forceStop;

    const timer = setTimeout(() => {
      timeoutError = Object.assign(new Error(`Claude CLI timed out after ${timeoutMs}ms`),
        { code: "EXECUTION_TIMEOUT", timeoutMs });
      child.kill("SIGTERM");
      forceStop = setTimeout(() => {
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
      }, 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(timeoutError ?? err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(forceStop);
      if (timeoutError) return reject(timeoutError);
      resolve({ code, stdout, stderr });
    });

    child.stdin.on("error", err => {
      if (!timeoutError && err.code !== "EPIPE") reject(err);
    });
    child.stdin.end(input, "utf8");
  });
}
