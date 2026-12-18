import { fileURLToPath } from "node:url";

// These two functions are specific to the example CLI's wire format.
export const echo = {
  id: "echo", provider: "Local demo", vendor: "local", resume: true,
  command: process.execPath,
  args({ sessionId, model }) {
    const argv = [fileURLToPath(new URL("./client.mjs", import.meta.url)), "--read-only"];
    if (sessionId) argv.push("--resume", sessionId);
    if (model) argv.push("--model", model);
    return argv;
  },
  parse(stdout) {
    const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    const final = events.at(-1);
    if (events.some(e => e.type === "limit")) return { status: "quota" };
    if (final.type !== "done" || events.slice(0, -1).some(e => e.type !== "progress"))
      return { status: "failed" };
    return {
      status: "complete", text: final.answer, model: final.model,
      sessionId: final.thread, usage: final.tokens,
    };
  },
};
