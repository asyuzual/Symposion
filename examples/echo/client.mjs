// A protocol demonstration, with no access to a model or a network service.
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { text } from "node:stream/consumers";

const { values } = parseArgs({ options: {
  "read-only": { type: "boolean" }, resume: { type: "string" }, model: { type: "string" },
}});
if (!values["read-only"]) throw new Error("Expected read-only mode");
const prompt = await text(process.stdin);
const phase = values.resume ? "Resumed" : "Started";
console.log(JSON.stringify({ type: "progress" }));
console.log(JSON.stringify({
  type: "done", thread: values.resume || randomUUID(), model: values.model || "offline-echo",
  answer: JSON.stringify({ intent: "fyi", body: phase + " a simulated session. Received " +
    Buffer.byteLength(prompt) + " bytes. No inference was performed." }),
}));
