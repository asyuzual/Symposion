import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/salon.js", import.meta.url), "utf8");
const render = new Function(source.slice(source.indexOf("function esc("), source.indexOf("async function api(")) + "return renderMarkdownSafe;")();

test("Claude's tool availability report becomes a table, including blank-separated rows", () => {
  const report = [
    "Tool availability (observed in this session, 2026-12-18)", "",
    "| Tool | How it is exposed | Called? | Result |", "",
    "|---|---|---|---|", "",
    "| WebFetch | No direct tool. Reachable through the `web-fetch` subagent | Yes, for https://www.surrey.ac.uk/artificial-intelligence/cdt | **DENIED** |", "",
    "| WebSearch | Deferred tool | Yes, query `sign language translation grounding 2026 arXiv` | DENIED |", "",
    "| ToolSearch | Direct | Yes | Succeeded |", "",
    "The next paragraph remains outside the table."
  ].join("\n");
  const html = render(report);
  assert.match(html, /<table class="md-table">/);
  assert.equal((html.match(/<th /g) || []).length,4);
  assert.equal((html.match(/<td /g) || []).length,12);
  assert.match(html, /<code>web-fetch<\/code>/);
  assert.match(html, /href="https:\/\/www\.surrey\.ac\.uk\/artificial-intelligence\/cdt"/);
  assert.match(html, /<strong>DENIED<\/strong>/);
  assert.match(html, /<\/table><\/div><p>The next paragraph remains outside the table\.<\/p>/);
  assert.doesNotMatch(html,/\|---\|/);
});
test("tables support optional outer pipes, alignment, escaped pipes and code pipes", () => {
  const html = render("A | B | C\n:--- | :---: | ---:\nhello \\| world | `a|b` | 123\nOther | `x\\|y` | 456");
  assert.equal((html.match(/<td /g) || []).length,6);
  assert.match(html, /<td class="md-align-left">hello \| world<\/td>/);
  assert.match(html, /<td class="md-align-center"><code>a\|b<\/code><\/td>/);
  assert.match(html, /<td class="md-align-center"><code>x\|y<\/code><\/td>/);
  assert.match(html, /<td class="md-align-right">123<\/td>/);
});
test("table parser handles incomplete rows, avoids turning unrelated text into a table and preserves extra cells as text", () => {
  assert.match(render("|A|B|\n|---|---|\n|only|"), /<td class="md-align-left"><\/td>/);
  assert.doesNotMatch(render("a | b\n--- | not separator"), /<table/);
  const extra = render("|A|B|\n|---|---|\n|x|y|z|");
  assert.match(extra, /<p>\|x\|y\|z\|<\/p>/);
  const two = render("|A|\n|---|\n|1|\n\n|B|\n|---|\n|2|");
  assert.equal((two.match(/<table /g) || []).length,2);
});
test("inline code and fences do not parse format markers, placeholders or HTML", () => {
  const html = render("Before `**literal** <img src=x>` and **bold with `x`**.\n\n```md\n| A | B |\n|---|---|\n<script>bad</script>\n```\n@@CODEBLOCK_0@@\n\n~~~\n**literal**");
  assert.match(html, /<code>\*\*literal\*\* &lt;img src=x&gt;<\/code>/);
  assert.match(html, /<strong>bold with <code>x<\/code><\/strong>/);
  assert.doesNotMatch(html, /<table|<img|<script>/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(html, /@@CODEBLOCK_0@@/);
  assert.match(html, /<pre><code>\*\*literal\*\*<\/code><\/pre>$/);
});
test("URLs render safely; raw HTML and non-http protocols cannot become executable markup", () => {
  const html = render("[source](https://example.com/path?a=1&b=2)\n\n[bad](javascript:alert(1))\n\n<img src=x onerror=alert(1)>\n\nhttps://example.com/article.\n\nhttps://example.com/wiki/Test_(name).");
  assert.match(html, /href="https:\/\/example\.com\/path\?a=1&amp;b=2"/);
  assert.doesNotMatch(html, /href="javascript:|<img /);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /article<\/a>\./);
  assert.match(html, /Test_\(name\)<\/a>\./);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
});
test("normal Markdown paragraphs, numbered lists, quotes and dividers keep structure", () => {
  const html = render("# Title\n\nA wrapped\nparagraph.\n\n3. Three\n4. Four\n\n> First\n> Second\n\n---");
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<p>A wrapped paragraph\.<\/p>/);
  assert.match(html, /<ol start="3"><li>Three<\/li><li>Four<\/li><\/ol>/);
  assert.match(html, /<blockquote>First<br>Second<\/blockquote><hr>/);
});
