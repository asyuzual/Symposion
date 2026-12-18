import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const script = readFileSync(new URL("../src/salon.js", import.meta.url), "utf8");
const escSource = script.slice(script.indexOf("function esc("), script.indexOf("function renderMarkdownSafe("));
const thinkingSource = script.slice(script.indexOf("function thinkingMarkup("), script.indexOf("function startThinking("));
const render = new Function(escSource + thinkingSource + "return thinkingMarkup;")();

test("guest names keep their accent styling when the wait becomes longer", () => {
  const early = render(["claude"], 2);
  assert.match(early, /class="thinking-guest">@Claude<\/span>/);
  assert.match(early, /has the floor\./);
  const late = render(["claude"], 18);
  assert.match(late, /class="thinking-guest">@Claude<\/span>/);
  assert.match(late, /is gathering their thoughts\./);
  assert.match(late, /class="thinking-time">18s/);
});
test("multi-guest grammar and custom handles are safely escaped", () => {
  const late = render(["codex","antigravity","<script>"], 30);
  assert.match(late, /@Codex/);
  assert.match(late, /@Antigravity/);
  assert.match(late, /@&lt;script&gt;/);
  assert.doesNotMatch(late, /<script>/);
  assert.match(late, /are gathering their thoughts\./);
  assert.match(render(["claude","codex"],0),/have the floor\./);
});
