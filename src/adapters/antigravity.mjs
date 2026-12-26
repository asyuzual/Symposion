import { spawn } from "node:child_process";
import { discoverAntigravity, PAID_API_KEY_VARS } from "../discovery.mjs";
import { scrubSecrets } from "../store.mjs";

import { detectQuotaError, QuotaExhaustedError } from "./quota.mjs";
export { detectQuotaError, QuotaExhaustedError };

export const AGY_PROMPT_BYTES = 100 * 1024;

function cleanAgyEnv(baseEnv = process.env, { pureSubscription = true } = {}) {
  const { SYMPOSION_AGENTS, ...env } = baseEnv;
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("CLAUDE") ||
      key.startsWith("CODEX_") ||
      key.startsWith("ANTHROPIC_") ||
      key.startsWith("OPENAI_")
    ) {
      delete env[key];
    }
    if (pureSubscription && PAID_API_KEY_VARS.includes(key)) {
      delete env[key];
    }
  }
  return env;
}

export function parseAgyStreamJson(stdout, { terminalOnly = false } = {}) {
  let conversationId = null;
  let model = null;
  let resultObj = null;
  let stepText = "";
  const errors = [];

  function setResult(result) {
    resultObj = result;
    if (result?.conversation_id) conversationId = result.conversation_id;
    if (!terminalOnly) return;
    // A later result replaces the payload and counters, never earlier failures.
    if (result?.error) {
      errors.push(typeof result.error === "string" ? result.error : JSON.stringify(result.error));
    } else if (result?.status !== "SUCCESS") {
      errors.push(result?.status ? `status=${result.status}` : "missing result status");
    }
  }

  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }

    // Untagged CLI results can lack a response, especially on failure.
    // Status on a step, init or other progress event belongs to that event.
    const hasPayload = evt.response !== undefined || evt.structured_output !== undefined;
    const flatResult = evt.status && (terminalOnly
      ? (evt.event === "result" && !evt.result) ||
        (!evt.event && !evt.type && (hasPayload || evt.error ||
          /^(SUCCESS|FAILED|FAILURE|ERROR|CANCELLED|CANCELED|TIMEOUT|TIMED_OUT|ABORTED)$/.test(evt.status)))
      : evt.conversation_id || hasPayload);
    if (flatResult) {
      setResult(evt);
      continue;
    }

    if (evt.conversation_id) conversationId = evt.conversation_id;
    if (evt.event === "init" && evt.init) {
      if (evt.init.model) model = evt.init.model;
    }
    if (evt.event === "step_update" && evt.step_update) {
      const su = evt.step_update;
      if (su.conversation_id) conversationId = su.conversation_id;
      if (!terminalOnly && su.step_type === "agent_response" && typeof su.text_delta === "string") {
        stepText += su.text_delta;
      }
    }
    if (evt.event === "result" && (terminalOnly || evt.result)) {
      setResult(evt.result);
    }
    if (evt.event === "error" || evt.error) {
      errors.push(typeof evt.error === "string" ? evt.error : JSON.stringify(evt.error || evt));
    }
  }

  const status = resultObj?.status || null;
  if (!terminalOnly && resultObj?.error) errors.push(String(resultObj.error));
  const success = status === "SUCCESS" && !(terminalOnly && errors.length);

  // A step is not a turn. Do not pass off a partial step or missing counters as zero-cost.
  const rawUsage = resultObj?.usage ?? null;
  const usage = rawUsage && Number.isFinite(rawUsage.input_tokens) && Number.isFinite(rawUsage.output_tokens)
    ? {
        // Real `agy 1.5.32` reports `input_tokens` as uncached input and `cache_read_tokens` separately.
        // Normalize `inputTokens` to total (uncached + cached) so downstream delta accounting is uniform.
        inputTokens: (rawUsage.input_tokens ?? 0) + (rawUsage.cache_read_tokens ?? 0),
        cachedInputTokens: rawUsage.cache_read_tokens ?? 0,
        outputTokens: rawUsage.output_tokens ?? 0,
        reasoningOutputTokens: rawUsage.thinking_tokens ?? 0,
      }
    : null;

  let text = "";
  if (success) {
    if (resultObj.structured_output && typeof resultObj.structured_output === "object") {
      text = JSON.stringify(resultObj.structured_output);
    } else if (typeof resultObj.response === "string" && resultObj.response.trim()) {
      text = resultObj.response;
    } else if (stepText.trim()) {
      text = stepText;
    }
    if (terminalOnly && !text) errors.push("empty terminal response");
  }

  return {
    conversationId,
    model,
    status,
    ok: success && (!terminalOnly || !!text),
    text,
    usage,
    errors,
  };
}

/**
 * Google Antigravity adapter (`agy -p` + `--conversation <id>` resume).
 *
 * Verified 2026-12-16 against https://antigravity.google/docs/faq.md and
 * https://antigravity.google/terms (Section 6):
 *   - Unmodified `agy -p` headless execution (including as a tool/subagent from
 *     another harness) and `--conversation <id>` resumption are explicitly permitted.
 *   - Pure-subscription safety: strips paid API key vars and requests
 *     `useG1Credits=false` unless explicitly opted in for this call (never written to disk).
 *   - Uses `--disable-slash-commands --sandbox` in read mode (avoids `--mode plan`
 *     which triggers an `implementation_plan.md` artifact instead of direct replies).
 */
export async function runAntigravityTurn({
  room,
  store,
  workspace,
  prompt,
  schemaFile = null,
  sessionId = null,
  model = null,
  effort = null,
  access = "read",
  timeoutMs = 180_000,
  pureSubscription = true,
  viaConversationService = false,
  allowG1Credits = false,
  handle = "antigravity",
  team = false,
}) {
  if (viaConversationService && (pureSubscription || allowG1Credits === true)) throw new Error("ConversationService lacks a CLI credit guard.");
  if (viaConversationService) {
    return await launchViaConversationService({ room, store, prompt, model, handle });
  }

  const agy = discoverAntigravity();
  if (!agy.cli) {
    if (agy.insideSession) {
      throw new Error(
        [
          "`agy` CLI is not installed on this machine (only Antigravity.app GUI was detected).",
          "Two options:",
          "  1. Install official Antigravity CLI (`curl -fsSL https://antigravity.google/cli/install.sh | bash && agy login`) to allow Codex/Claude to summon Antigravity directly via `agy -p --conversation <id>`.",
          "  2. Pass `--via-conversation-service` inside Antigravity.app to open a parallel native conversation via documented `product.v1.ConversationService`.",
        ].join("\n")
      );
    }
    throw new Error(
      "Antigravity CLI (`agy`) not found on PATH or ~/.local/bin/agy. Install it with: curl -fsSL https://antigravity.google/cli/install.sh | bash && agy login"
    );
  }

  if (Buffer.byteLength(prompt, "utf8") > AGY_PROMPT_BYTES) {
    throw new Error("Prompt exceeds 100 KiB CLI argument safety bound for `agy -p`. Pin large files instead of inlining them.");
  }

  const args = ["-p", prompt, "--output-format", "stream-json", "--disable-slash-commands", "--sandbox"];
  if (sessionId) {
    args.push("--conversation", sessionId);
  }
  if (access === "edit") {
    args.push("--mode", "accept-edits");
  }
  if (model) args.push("--model", model);
  // Real `agy` model IDs that end with -low/-medium/-high/-xhigh/-max conflict with an explicit `--effort` flag
  if (effort && !(model && /-(?:none|low|medium|high|xhigh|max)$/i.test(model))) {
    args.push("--effort", effort);
  }
  if (schemaFile) args.push("--json-schema", schemaFile);
  args.push("--settings", JSON.stringify({ useG1Credits: allowG1Credits === true }));
  // A team turn has one execution deadline. Neither a brief host wait nor
  // an independent agy print timer can turn a partial stream into a reply.
  const timeoutSec = team ? 0 : Math.max(10, Math.ceil(timeoutMs / 1000));
  args.push("--print-timeout", `${timeoutSec}s`);

  const res = await execNoStdin(agy.cli.path, args, {
    cwd: workspace || room.workspace,
    env: cleanAgyEnv(process.env, { pureSubscription }),
    timeoutMs: team ? timeoutMs : Math.min(timeoutMs + 5_000, 2_147_483_647),
  });

  const parsed = parseAgyStreamJson(res.stdout, { terminalOnly: team });
  const combinedErr = `${parsed.errors.join("; ")} ${res.stderr}`.trim();

  const quota = detectQuotaError(combinedErr);
  if (quota.isQuota && (!parsed.ok || res.code !== 0)) {
    throw new QuotaExhaustedError(
      "antigravity",
      `Antigravity subscription quota/rate limit reached: ${combinedErr.slice(0, 260)}`,
      { resetAt: quota.resetAt, rawDetail: combinedErr }
    );
  }

  if (res.code !== 0 || !parsed.ok) {
    const reasons = [];
    if (res.code !== 0) reasons.push(`exit code ${res.code}`);
    if (parsed.status) reasons.push(`status=${parsed.status}`);
    else reasons.push("missing terminal result event");
    if (combinedErr) reasons.push(combinedErr.slice(0, 300));
    if (/authentication required|not logged in|sign in/i.test(combinedErr)) {
      throw new Error(`Antigravity CLI is not signed in. Run \`agy login\` once in your terminal. (${reasons.join(" | ")})`);
    }
    throw new Error(`Antigravity summon failed (${reasons.join(" | ")})`);
  }

  if (!parsed.text) {
    throw new Error(`Antigravity completed with status=SUCCESS but empty response. stderr: ${res.stderr.slice(0, 300)}`);
  }

  return {
    vendor: "google",
    surface: `agy-cli (${agy.cli.source})`,
    subscriptionMode: allowG1Credits === true ? "antigravity-cli (G1 credits allowed)" : pureSubscription ? "antigravity-cli (no-overage requested)" : "official-antigravity-login",
    binarySource: agy.cli.source,
    sessionId: parsed.conversationId || sessionId,
    model: parsed.model || model || "antigravity-default",
    text: parsed.text,
    usage: parsed.usage,
    usageScope: "turn_delta",
  };
}

async function launchViaConversationService({ room, store, prompt, model, handle }) {
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddress || !csrf) {
    throw new Error(
      "Antigravity ConversationService requires running inside an active Antigravity session (ANTIGRAVITY_LS_ADDRESS & ANTIGRAVITY_CSRF_TOKEN)."
    );
  }

  const baseUrl = lsAddress.startsWith("http") ? lsAddress : `http://${lsAddress}`;
  const body = {
    title: `Symposion Banquet: ${room.id} (@${handle})`,
    model: model || "flash",
    tags: ["symposion", `banquet:${room.id}`],
    prompt: [
      {
        text: [
          `You have been invited as @${handle} into Symposion banquet "${room.id}".`,
          `Read the living banquet folio at ${store.markdownFile(room.id)} and post your reply using:`,
          `  node "${process.argv[1]}" post ${room.id} --home "${store.baseDir}" --as ${handle} --intent <intent> --message "<your reply>"`,
          "",
          "Context summary:",
          prompt,
        ].join("\n"),
      },
    ],
  };
  if (process.env.ANTIGRAVITY_PROJECT_ID) {
    body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
  }

  const res = await fetch(`${baseUrl}/product.v1.ConversationService/CreateConversation`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": csrf,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`ConversationService/CreateConversation failed (HTTP ${res.status}): ${txt.slice(0, 240)}`);
  }
  const data = await res.json();
  const convId = data.conversation?.id || null;
  return {
    asyncConversation: true,
    vendor: "google",
    model: model || "flash",
    sessionId: convId,
    detail: `Created native Antigravity conversation ${convId} via documented product.v1.ConversationService.`,
  };
}

// Recover only the public identifier from complete event envelopes. Never
// put a buffered response, step text, CLI diagnostic or prompt in a timeout.
function timedOutConversation(stdout) {
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.includes('"conversation_id"')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const id = event?.conversation_id ?? event?.init?.conversation_id ??
      event?.step_update?.conversation_id ?? event?.result?.conversation_id;
    if (typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) &&
        !scrubSecrets(id).hits.length) return id;
  }
}

function execNoStdin(bin, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timeoutError, forceStop;

    const timer = setTimeout(() => {
      timeoutError = Object.assign(new Error(`Antigravity CLI (\`agy\`) timed out after ${timeoutMs}ms`),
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
      if (timeoutError) {
        const conversationId = timedOutConversation(stdout);
        if (conversationId) {
          timeoutError.conversationId = conversationId;
          timeoutError.message += " (conversation " + conversationId + ")";
        }
        return reject(timeoutError);
      }
      resolve({ code, stdout, stderr });
    });
  });
}
