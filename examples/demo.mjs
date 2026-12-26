import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SymposionStore } from "../src/store.mjs";
import { ledger } from "./retry.mjs";

const home = mkdtempSync(join(tmpdir(), "symposion-demo-"));
const store = new SymposionStore(home);
const id = "retry-review";
store.createRoom({
  id, workspace: home,
  goal: "Could a retry after a timeout charge someone twice? (Scripted review, in-memory simulation.)",
});
const post = (from, intent, body, fields = {}) => store.postMessage(id, { from, intent, body, ...fields });
post("author", "proposal", "We never got a receipt. I’d retry the charge once.", { blindRound: true });
post("reviewer", "proposal", "What if the charge went through and only the receipt got lost?", { blindRound: true });
const review = post("reviewer", "critique", "Record request A, drop its reply, then send A again. Count the entries. Send a new request B to make sure it still goes through.", {
  objections: [{ severity: "critical", text: "Even a single retry can charge the customer twice." }],
  cruxes: [
    { kind: "empirical_probe", title: "How many times does A appear in the ledger?", detail: "Compare retries with and without a request ID check.", probe: "node examples/demo.mjs" },
    { kind: "value_fork", title: "How long should we ask the customer to wait?", detail: "The team needs to decide when to show a pending status." },
  ],
});
const [objection, probe] = review.ledgerIds;

// The first attempt reaches the ledger, but the caller never sees the reply.
const before = ledger();
before.charge("A");
before.charge("A");
assert.deepEqual(before.entries(), ["A", "A"]);
console.log("1. Lost reply, retry A        A was charged twice");
const after = ledger();
after.charge("A", true);
after.charge("A", true);
assert.deepEqual(after.entries(), ["A"]);
console.log("2. Check the request ID       A was charged once");
after.charge("B", true);
assert.deepEqual(after.entries(), ["A", "B"]);
console.log("3. Send a new request B       A and B were each charged once");

post("author", "answer", "I assumed a timeout meant the charge failed. The first attempt was already in the ledger.", {
  revisions: [{ from: "Retry once after a timeout", to: "Check the request ID before recording a charge", because: "The retry added a second entry for A." }],
});
const note = "Without the check, A appeared twice. With the check, A and B each appeared once.";
store.resolveCrux(id, probe, { resolution: note });
store.updateObjectionState(id, objection, { status: "verified", note, by: "human" });
store.concludeRoom(id, { summary: "Count each request ID once in the simulation. We still need to choose how long customers should wait." });
console.log("Open question                 How long should we ask the customer to wait?");
console.log("\nScripted guests · no model calls · no real payments · no changes to your usual rooms");
console.log("Read the review in " + store.markdownFile(id));
console.log("From the project root, inspect the room with");
console.log("node bin/symposion.mjs read " + id + " --home " + JSON.stringify(home));
