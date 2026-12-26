#!/usr/bin/env node
// Offline example. Replace the answer with a call to your own agent.
import { text } from "node:stream/consumers";

const request = JSON.parse(await text(process.stdin));
if (request.schemaVersion !== 1 || request.access !== "read") process.exit(1);
const answer = `@${request.handle} received ${Buffer.byteLength(request.prompt)} bytes. No model called.`;
console.log(JSON.stringify({ status: "complete", text: answer, model: "offline-example" }));
