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

export function parseCodexJsonl(stdout) {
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
        lastAgentMessage = item.text;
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
  pureSubscription = true,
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

  const parsed = parseCodexJsonl(res.stdout);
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
        const events = stdout
          .split(/\r?\n/)
          .filter((l) => l.trim().startsWith("{"))
          .map((l) => {
            try {
              const e = JSON.parse(l);
              return e.type === "item.completed" ? `${e.type}:${e.item?.type || "?"}` : e.type;
            } catch {
              return "json";
            }
          });
        reject(
          new Error(
            `Codex CLI timed out after ${timeoutMs}ms (events seen: ${events.length}, tail: ${events.slice(-5).join(",") || "none"})`
          )
        );
        return;
      }
      resolve({ code, stdout, stderr });
    });

    child.stdin.write(input, "utf8");
    child.stdin.end();
  });
}
