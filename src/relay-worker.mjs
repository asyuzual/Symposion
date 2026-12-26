import { SymposionStore } from "./store.mjs";
import { reserve, finish } from "./relay.mjs";
import { executeBrief } from "./brief.mjs";

// Once reserved, the job belongs to this process. Losing IPC must neither
// cancel the client pipes nor leave another host free to repeat the call.
function notify(message) {
  if (!process.connected) return;
  process.send(message, () => { if (process.connected) process.disconnect(); });
}

process.once("message", async ({ baseDir, args }) => {
  const store = new SymposionStore(baseDir);
  let job;
  try { job = reserve(store, args); }
  catch { return notify({ rejected: "Relay reservation failed. Check revision and preview again." }); }
  if (job.status !== "reserved") return notify(job);
  const { name, rev, decision, workspace } = job;
  notify({ mode: "relay", status: "running", name, rev, decision, calls: 1 });
  const result = await executeBrief(workspace, job);
  finish(store, job, result);
});
