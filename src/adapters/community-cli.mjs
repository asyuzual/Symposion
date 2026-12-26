import { execFile } from "node:child_process";
import { defineAdapter } from "./contract.mjs";
import { detectQuotaError, QuotaExhaustedError } from "./quota.mjs";

function launch({ command, args, cwd, env, timeoutMs, input }) {
  return new Promise((resolve, reject) => {
    const sub = execFile(command, args, {
      cwd, env, encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell: false,
    }, (err, stdout, stderr) => {
      // execFile also kills clients for oversized output. Only a clock
      // expiry is a timeout sample for future scheduling.
      if (err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
        return reject(new Error("Adapter exceeded the output limit"));
      if (err?.killed && err.signal === "SIGKILL")
        return reject(Object.assign(new Error(`Adapter timed out after ${timeoutMs}ms`),
          { code: "EXECUTION_TIMEOUT", timeoutMs }));
      if (err && typeof err.code !== "number") return reject(new Error("Cannot execute adapter: " + (err.code || "unknown")));
      resolve({ code: err?.code ?? 0, stdout, stderr });
    });
    // A missing binary or early exit may close stdin before the write completes.
    sub.stdin?.on("error", err => { if (err.code !== "EPIPE") reject(err); });
    sub.stdin?.end(input, "utf8");
  });
}

// Narrow the inherited environment. A CLI's own saved login can still incur charges.
function childEnvironment(vendor) {
  const env = {};
  for (const key of ["HOME", "PATH", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA",
    "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (vendor === "deepseek" && process.env.DSH_HOME) env.DSH_HOME = process.env.DSH_HOME;
  return env;
}

// Supply a fake transport in conformance tests. The command is a trusted constant,
// never a filename from a room, request, tool argument or working directory.
export function communityCli(spec, execute = launch) {
  const { id, provider, vendor, resume, command, args, parse } = spec;
  if (typeof command !== "string" || !command.trim() || typeof args !== "function" ||
      typeof parse !== "function") throw new TypeError("Expected command, args and parse");
  return defineAdapter({ id, provider, vendor, resume, edit: false, async runTurn(req) {
    const { prompt, sessionId, workspace, model, timeoutMs, effort, schemaFile } = req;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
      throw new Error("Invalid timeout");
    const argv = args({ sessionId, model, effort, schemaFile });
    if (!Array.isArray(argv) || argv.some(x => typeof x !== "string" || x.includes("\0")))
      throw new TypeError(id + ": expected an argv array of strings");
    const { code, stdout, stderr } = await execute({
      command, args: argv, input: spec.encode ? spec.encode(req) : prompt, env: childEnvironment(vendor), cwd: workspace, timeoutMs,
    });
    function quota(resetAt) {
      throw new QuotaExhaustedError(id, id + ": quota exhausted", {
        resetAt: typeof resetAt === "string" ? resetAt.slice(0, 80) : null,
      });
    }
    if (code !== 0) {
      // Some CLIs send a typed limit event to stdout and exit unsuccessfully.
      let failureEvent;
      try { failureEvent = parse(stdout); } catch { /* malformed error stream */ }
      if (failureEvent?.status === "quota") quota(failureEvent.resetAt);
      const failure = detectQuotaError(stderr);
      if (failure.isQuota) quota(failure.resetAt);
      throw new Error(id + ": CLI failed (exit " + code + ")");
    }
    let event;
    try { event = parse(stdout); }
    catch { throw new Error(id + ": invalid response"); }
    if (event?.status === "quota") quota(event.resetAt);
    if (event?.peerError) throw new Error(id + ": " + event.peerError);
    if (event?.status !== "complete") throw new Error(id + ": no successful terminal event");
    if (resume && (!event.sessionId || (sessionId && event.sessionId !== sessionId)))
      throw new Error(id + ": missing or changed session id");
    return {
      text: event.text, model: event.model ?? model, sessionId: resume ? event.sessionId : null,
      usage: event.usage ?? null, usageScope: event.usageScope ?? "turn_delta",
      surface: id + "-cli", subscriptionMode: "community (billing unverified)",
    };
  }});
}
