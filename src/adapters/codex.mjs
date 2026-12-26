import { spawn } from "node:child_process";
import { discoverCodexBinary, PAID_API_KEY_VARS } from "../discovery.mjs";
import { detectQuotaError, QuotaExhaustedError } from "./quota.mjs";

function cleanCodexEnv(baseEnv = process.env, { pureSubscription = true } = {}) {
  const { SYMPOSION_AGENTS, ...env } = baseEnv;
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("CLAUDE") ||
      key.startsWith("ANTHROPIC_") ||
      key.startsWith("ANTIGRAVITY_")
    ) {
      delete env[key];
    }
    if (pureSubscription && PAID_API_KEY_VARS.includes(key)) {
      delete env[key];
    }
  }
  return env;
}

export function parseCodexJsonl(stdout, { terminalOnly = false } = {}) {
  let threadId = null;
  let finalAnswer = null;
  let lastAgentMessage = null;
  let usage = null;
  let model = null;
  let turnCompleted = false;
  let turnFailed = false;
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
    if (evt.type === "thread.started" && evt.thread_id) {
      threadId = evt.thread_id;
    }
    if (evt.model) {
      model = evt.model;
    }
    if (evt.type === "item.completed" && evt.item) {
      const item = evt.item;
      if (item.type === "agent_message" && typeof item.text === "string") {
        // Some versions omit phase. Explicit commentary is never a team result.
        if (!terminalOnly || item.phase == null) lastAgentMessage = item.text;
        if (item.phase === "final_answer") {
          finalAnswer = item.text;
        }
      }
    }
    if (evt.type === "turn.completed") {
      turnCompleted = true;
      if (Number.isFinite(evt.usage?.input_tokens) && Number.isFinite(evt.usage?.output_tokens)) {
        usage = {
          inputTokens: evt.usage.input_tokens ?? 0,
          cachedInputTokens: evt.usage.cached_input_tokens ?? 0,
          outputTokens: evt.usage.output_tokens ?? 0,
          reasoningOutputTokens: evt.usage.reasoning_output_tokens ?? 0,
        };
      }
    }
    if (evt.type === "error" || evt.type === "turn.failed") {
      if (evt.type === "turn.failed") turnFailed = true;
      errors.push(evt.message || evt.error?.message || JSON.stringify(evt));
    }
  }

  return {
    threadId,
    text: turnCompleted && !turnFailed ? (finalAnswer ?? lastAgentMessage ?? "") : "",
    usage,
    model,
    turnCompleted,
    turnFailed,
    errors,
  };
}

export async function runCodexTurn({
  workspace,
  prompt,
  schemaFile,
  sessionId = null,
  model = null,
  effort = null,
  access = "read",
  timeoutMs = 180_000,
  pureSubscription = true, team = false, lean = false, frame,
}) {
  const discovered = discoverCodexBinary();
  if (!discovered) {
    throw new Error(
      "Codex CLI not found on PATH or inside /Applications/ChatGPT.app. Install ChatGPT Desktop or Codex CLI."
    );
  }

  const args = [];
  if (sessionId) {
    args.push("exec", "resume", "--json", "--skip-git-repo-check");
    if (access === "edit") {
      args.push("-c", 'approvals_reviewer="auto_review"');
    } else {
      args.push("-c", 'approval_policy="never"');
    }
    if (effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(effort)}`);
    if (model) args.push("-m", model);
    if (schemaFile) args.push("--output-schema", schemaFile);
    args.push(sessionId, "-");
  } else {
    args.push("exec", "--json", "--skip-git-repo-check", "-C", workspace);
    if (team) args.push("--ephemeral", "--no-subagents", "--web-search", "disabled");
    if (team === true && lean === true && access === "read" && pureSubscription === true) {
      // Scope changes to this fresh turn. Keep user login/provider selection,
      // policy rules and project instructions intact.
      args.push("--no-read-memories");
      const disabled = ["apps", "plugins", "browser_use", "in_app_browser", "computer_use",
        "image_generation", "multi_agent_v2"];
      if (!frame?.files?.length && !frame?.inputs?.some(input => input.path))
        disabled.push("shell_tool", "unified_exec", "view_image");
      for (const feature of disabled) args.push("--disable", feature);
    }
    if (access === "edit") {
      args.push("--approve-for-me");
    } else {
      args.push("-s", "read-only", "-c", 'approval_policy="never"');
    }
    if (effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(effort)}`);
    if (model) args.push("-m", model);
    if (schemaFile) args.push("--output-schema", schemaFile);
    args.push("-");
  }

  const res = await execWithStdin(discovered.path, args, prompt, {
    cwd: workspace,
    env: cleanCodexEnv(process.env, { pureSubscription }),
    timeoutMs,
  });

  const parsed = parseCodexJsonl(res.stdout, { terminalOnly: team });
  const combinedErr = `${parsed.errors.join("; ")} ${res.stderr}`.trim();

  if (res.code !== 0 || parsed.turnFailed || !parsed.turnCompleted) {
    const quota = detectQuotaError(combinedErr);
    if (quota.isQuota) {
      throw new QuotaExhaustedError(
        "codex",
        `Codex subscription quota/rate limit reached: ${combinedErr.slice(0, 260)}`,
        { resetAt: quota.resetAt, rawDetail: combinedErr }
      );
    }
    const reasons = [];
    if (res.code !== 0) reasons.push(`exit code ${res.code}`);
    if (parsed.turnFailed) reasons.push("turn.failed event received");
    if (!parsed.turnCompleted) reasons.push("missing terminal turn.completed event");
    if (parsed.errors.length) reasons.push(parsed.errors.join("; "));
    else if (res.stderr.trim()) reasons.push(res.stderr.trim().slice(0, 300));
    throw new Error(`Codex summon failed (${reasons.join(" | ")})`);
  }
  if (!parsed.text) {
    throw new Error(`Codex completed without a final agent_message. stderr: ${res.stderr.slice(0, 400)}`);
  }

  return {
    vendor: "openai",
    surface: `codex-cli (${discovered.source})`,
    subscriptionMode: pureSubscription ? "codex-cli (known API keys removed)" : "official-codex-login",
    binarySource: discovered.source,
    sessionId: parsed.threadId || sessionId,
    model: parsed.model || model || "codex-default",
    text: parsed.text,
    usage: parsed.usage,
    // Empirically verified on codex-cli 0.178: turn.completed.usage is thread-cumulative!
    usageScope: "thread_cumulative",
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
      timeoutError = Object.assign(new Error(`Codex CLI timed out after ${timeoutMs}ms`),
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
