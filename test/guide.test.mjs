import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildPages } from "../scripts/guide.mjs";
import { renderSalonHtml } from "../src/ui-page.mjs";
import { VERSION, WEB_ORIGIN } from "../src/hybrid.mjs";

test("Pages preserves the Salon and publishes discoverable static guides", async t => {
  const dir = await mkdtemp(join(tmpdir(), "symposion-pages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await buildPages(pathToFileURL(dir + "/"));
  const read = name => readFile(join(dir, name), "utf8");
  const root = await read("index.html");
  const unmodified = renderSalonHtml({ hybrid: true });
  assert.deepEqual((await readdir(dir, { recursive: true })).map(name => name.replaceAll("\\", "/")).sort(), [
    ".nojekyll", "guide", "guide/index.html", "index.html", "llms.txt", "robots.txt",
    "sitemap.xml", "zh", "zh/index.html"
  ]);
  for (const part of [/<script>[^]*?<\/script>/, /<style>[^]*?<\/style>/, /<meta http-equiv="Content-Security-Policy"[^>]+>/]) {
    const expected = unmodified.match(part)[0];
    assert.ok(root.includes(expected));
  }
  const gate = root.match(/<section id="hybridGate"[^]*?<\/section>/)[0];
  assert.match(gate, /id="hybridConnect"/);
  assert.doesNotMatch(gate, /^<section[^>]* hidden/);
  assert.match(gate, /DeepSeek Harness/);
  assert.match(gate, /href="\.\/guide\/"/);
  assert.match(gate, /href="\.\/zh\/"/);
  assert.ok(!unmodified.includes('href="./guide/"'));

  const base = WEB_ORIGIN + "/";
  const sitemap = await read("sitemap.xml");
  const llms = await read("llms.txt");
  assert.match(llms, /DSH Web installation/);
  assert.ok((await read("robots.txt")).includes("Sitemap: " + base + "sitemap.xml"));
  for (const path of ["", "guide/", "zh/"]) {
    const html = await read(path + "index.html");
    const url = base + path;
    assert.ok(sitemap.includes(`<loc>${url}</loc>`));
    assert.ok(llms.includes(`(${url})`));
    assert.ok(html.includes(`rel="canonical" href="${url}"`));
    assert.ok(html.includes(`property="og:url" content="${url}"`));
    assert.match(html, /name="description" content="[^"]+"/);
    assert.match(html, /name="twitter:title" content="[^"]+"/);
    if (!path) continue;

    assert.ok(html.includes(`hreflang="en" href="${base}guide/"`));
    assert.ok(html.includes(`hreflang="zh-Hans" href="${base}zh/"`));
    assert.ok(html.includes(path === "guide/" ? 'href="../zh/index.html"' : 'href="../guide/index.html"'));
    assert.match(html, /href="\.\.\/index\.html"/);
    assert.doesNotMatch(html, /<script(?! type="application\/ld\+json")|<[^>]+ src=|@import|url\(/);
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
    assert.equal(schema["@type"], "SoftwareSourceCode");
    assert.equal(schema.url, url);
    assert.equal(schema.inLanguage, path === "zh/" ? "zh-Hans" : "en");
    assert.match(html, /DeepSeek Harness/);
    assert.match(html, /dry_run: false/);
    assert.equal(schema.codeRepository, "https://github.com/asyuzual/Symposion");
    assert.ok(html.includes(`<meta name="description" content="${schema.description}">`));
    assert.match(html, /<article>[\s\S]*<h1>[^<]+<\/h1>[\s\S]*<\/article>/);
    assert.match(html, /--workspace examples/);
    assert.match(html, /--no-precedents/);
    assert.match(html, /dry_run: true/);
    assert.ok(!html.includes("<!-- PHOTO -->"));
    assert.match(html, path === "zh/" ? /第 29 秒/ : /at 29 seconds/);
    assert.ok(html.includes("v" + VERSION));
    assert.match(html, /node examples\/demo\.mjs/);
    assert.match(html, /node bin\/symposion\.mjs describe --json/);
    assert.match(html, /node bin\/symposion\.mjs ask --goal ".+" --guests codex,claude --json/);
    for (const block of html.matchAll(/<pre>([^]*?)<\/pre>/g)) assert.doesNotMatch(block[1], /--run/);
  }
});
