#!/usr/bin/env node
// Black-box checks against a fixed, public example. No shell or user workspace data.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const local = file => fileURLToPath(new URL(file, import.meta.url));
const sample = JSON.parse(readFileSync(local("example.json")));
const argv = process.argv.slice(2);
if (argv[0] === "--help") {
  console.log("node protocol/check.mjs [-- PROGRAM ARG ...]\nRuns the sample checks against a trusted command, or both bundled peers by default.");
  process.exit(0);
}
if (argv[0] === "--") argv.shift();
const bundled = !argv.length;
const commands = bundled ? [
  [process.execPath, local("peer.mjs")],
  ["python3", local("peer.py")],
] : [argv];
const env = Object.fromEntries(["PATH", "LANG", "LC_ALL", "SystemRoot", "TEMP", "TMPDIR"]
  .filter(k => process.env[k]).map(k => [k, process.env[k]]));

function exchange([command, ...args], input) {
  const child = spawnSync(command, args, {
    input, shell: false, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, env,
  });
  if (child.error || child.status !== 0) throw new Error(child.error?.code || "Peer process failed");
  try {
    const line = new TextDecoder("utf-8", { fatal: true }).decode(child.stdout).replace(/\r?\n$/, "");
    if (!/[\r\n]/.test(line)) return JSON.parse(line);
  } catch { /* Avoid quoting the peer's output in errors. */ }
  throw new Error("Expected one UTF-8 JSON reply");
}

const text = s => typeof s === "string" && s.trim().length > 0;
function success(reply, delegated) {
  const keys = delegated ? ["b", "g", "q", "s"] : ["b", "g", "s"];
  if (!reply || !isDeepStrictEqual(Object.keys(reply).sort(), keys) || !text(reply.s) || !text(reply.b) ||
      !(reply.g === "" || text(reply.g) && Array.from(reply.g).length <= 1024) ||
      delegated && (!text(reply.q) || Array.from(reply.q).length > 399))
    throw new Error("Invalid reply fields");
  if (bundled && !reply.g.includes("样例")) throw new Error("Missing recording disclosure");
  let value;
  try { value = JSON.parse(reply.b); } catch { throw new Error("The sample requires JSON inside b"); }
  if (!isDeepStrictEqual(value, { status: 200, data: { name: "小舟" } }))
    throw new Error("Unexpected sample result");
}

const cases = [
  ["sample", sample],
  ["delegated", { ...sample, to: "review" }],
  ["version", { ...sample, v: 2 }, "unsupported"],
  ["missing task", { ...sample, task: undefined }, "invalid"],
  ["invalid check", { ...sample, checks: [[0, "missing"]] }, "invalid"],
  ["unexpected field", { ...sample, extra: true }, "invalid"],
  ["two source forms", { ...sample, files: ["a"], sources: [{ file: "a", text: "a" }] }, "invalid"],
  ["bad JSON", "{", "invalid"],
  ["multiple frames", JSON.stringify(sample) + "\n" + JSON.stringify(sample), "invalid"],
];
if (bundled) cases.push(["outside recording", { ...sample, task: "另一个任务" }, "unsupported"]);

let passed = 0;
for (const [index, command] of commands.entries()) {
  for (const [name, frame, error] of cases) {
    try {
      const reply = exchange(command, (typeof frame === "string" ? frame : JSON.stringify(frame)) + "\n");
      if (!error) success(reply, !!frame.to);
      else if (!isDeepStrictEqual(reply, { error })) throw new Error("Expected error " + error);
      passed++;
    } catch (failure) {
      console.error(JSON.stringify({ ok: false, peer: index + 1, case: name, reason: failure.message }));
      process.exit(1);
    }
  }
}
console.log(JSON.stringify({ ok: true, v: 1, peers: commands.length, passed }));
