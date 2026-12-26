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

export function parseClaudeStreamJson(stdout) {
  let sessionId = null;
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
    if (evt.session_id) sessionId = evt.session_id;
    if (evt.type === "system" && evt.subtype === "init" && evt.model) {
      model = evt.model;
    }
    if (evt.type === "rate_limit_event") {
      rateLimit = evt;
    }
    if (evt.type === "result") {
      hasResult = true;
      isError = Boolean(evt.is_error);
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
  allowClaudeWeb = false,
}) {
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
    const allowed = ["Read", "Glob", "Grep"];
    if (allowClaudeWeb === true) allowed.push("WebSearch", "WebFetch");
    args.push("--permission-mode", "dontAsk", "--allowedTools", allowed.join(","));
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

  const parsed = parseClaudeStreamJson(res.stdout);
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
    sessionId: parsed.sessionId || sessionId,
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
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`Claude CLI timed out after ${timeoutMs}ms`));
        return;
      }
      resolve({ code, stdout, stderr });
    });

    child.stdin.write(input, "utf8");
    child.stdin.end();
  });
}
