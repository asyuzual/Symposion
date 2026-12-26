import { SymposionStore } from "./store.mjs";
import { runTeam } from "./team.mjs";

// IPC is optional after launch. Losing the caller must not interrupt validation,
// dependency scheduling, the provider's stdout, or journaled publication.
function send(message) {
  if (process.connected) process.send(message, () => {});
}

if (process.send) process.once("message", async ({ baseDir, options }) => {
  try {
    const result = await runTeam(new SymposionStore(baseDir), options, active => {
      process.on("message", ({ id, type, answers, commit, rev }) => {
        try {
          if (type === "submit") active.submit(answers, commit, rev);
          send({ type: "reply", id, result: type === "report" ? active.report() : undefined });
        } catch (error) {
          send({ type: "reply", id, error: error.message });
        }
      });
      // By the time this runs the first attempts have been recorded.
      queueMicrotask(() => send({ type: "ready", roomId: active.id }));
    });
    send({ type: "done", result });
  } catch (error) {
    send({ type: "done", error: error.message || "Could not execute team plan." });
  } finally {
    if (process.connected) process.disconnect();
  }
});
