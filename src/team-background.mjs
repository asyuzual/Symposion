import { fork } from "node:child_process";

// One detached worker per authorized run. The parent owns the MCP transport,
// never the provider pipes or turn lease. No request data appears in argv.
export async function startBackground(store, options) {
  const worker = fork(new URL("./team-worker.mjs", import.meta.url), [], {
    detached: true, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const ready = Promise.withResolvers();
  const done = Promise.withResolvers();
  const pending = new Map();
  let serial = 0, ended = false;
  const job = {
    done: done.promise, key: options.adaptive?.key,
    report: () => request("report"),
    submit: (answers, commit, rev) => request("submit", { answers, commit, rev }),
  };

  function finish(error, result) {
    if (ended) return;
    ended = true;
    ready.resolve();
    if (error) done.reject(error);
    else done.resolve(result);
    for (const { resolve, reject, type } of pending.values()) {
      if (!error && type === "report") resolve(result);
      else reject(error ?? new Error("Job ended before submission. Check the inbox."));
    }
    pending.clear();
    if (worker.connected) worker.disconnect();
    worker.unref();
  }

  function request(type, args) {
    if (ended) return type === "report" ? job.done : Promise.reject(new Error("Check the saved inbox."));
    const id = ++serial;
    const reply = Promise.withResolvers();
    pending.set(id, { ...reply, type });
    worker.channel?.ref();
    worker.send({ type, id, ...args }, error => { if (error) finish(error); });
    return reply.promise;
  }

  worker.on("message", msg => {
    if (msg.type === "ready") {
      job.id = msg.roomId;
      // Idle MCP servers can exit on stdin EOF even while workers are busy.
      worker.unref();
      worker.channel?.unref();
      ready.resolve();
    } else if (msg.type === "done") {
      finish(msg.error ? new Error(msg.error) : null, msg.result);
    } else if (msg.type === "reply") {
      const reply = pending.get(msg.id);
      pending.delete(msg.id);
      if (!pending.size) worker.channel?.unref();
      if (msg.error) reply?.reject(new Error(msg.error));
      else reply?.resolve(msg.result);
    }
  });
  worker.on("error", finish);
  worker.once("disconnect", () => finish(new Error("Worker disconnected. Inspect the room before starting any more work.")));
  worker.send({ baseDir: store.baseDir, options }, error => { if (error) finish(error); });
  await ready.promise;
  return job;
}
