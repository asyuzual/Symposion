import { mkdir, readFile, writeFile } from "node:fs/promises";
import { VERSION, WEB_ORIGIN } from "../src/hybrid.mjs";
import { renderSalonHtml } from "../src/ui-page.mjs";

const repo = "https://github.com/asyuzual/Symposion";
const source = repo + "/blob/main/";
const en = WEB_ORIGIN + "/guide/";
const zh = WEB_ORIGIN + "/zh/";
const asset = name => readFile(new URL(name, import.meta.url), "utf8");
const [css, photo, english, chineseText] = await Promise.all([
  "guide.css", "guide-photo.svg", "guide.en.html", "guide.zh.html"
].map(asset));

function metadata(url, title, description) {
  return `<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${url}">
<meta property="og:site_name" content="Symposion">
<meta property="og:type" content="website">
<meta property="og:locale" content="${url === zh ? "zh_CN" : "en_US"}">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">`;
}

// Leave the local app, hosted CSP and hashed client script untouched.
function salon() {
  const html = renderSalonHtml({ hybrid: true });
  const heading = /<h1 id="hybridTitle">.*?<\/h1>/;
  if (!heading.test(html) || !html.includes("<title>")) throw new Error("Missing hosted Salon markup");
  return html.replace(/<title>.*?<\/title>/, metadata(WEB_ORIGIN + "/",
    "Symposion · 会饮 — Multi-agent review via MCP, CLI and DeepSeek Harness",
    "Ask Codex, Claude Code and Google Antigravity for independent reviews. Compare answers in Markdown with the Symposion CLI, MCP server or DeepSeek Harness plugin."))
    .replace('<section id="hybridGate" hidden', '<section id="hybridGate"')
    .replace(heading, `$&
  <p>Symposion · 会饮 brings your agents together for independent reviews over MCP or the CLI.</p>
  <p><a href="./guide/">Quick start</a> · <a href="./zh/" lang="zh-Hans">中文指南</a> · <a href="${source}DSH.md">DeepSeek Harness</a> · <a href="${repo}">GitHub</a></p>`);
}

function guide(chinese) {
  const t = (a, b) => chinese ? b : a;
  const url = t(en, zh);
  const title = t("Symposion CLI guide · Ask Codex and Claude for a second opinion", "会饮 Symposion 入门 · 用命令行让 Codex 和 Claude 独立评审");
  const description = t(
    "Learn how to run an independent review with Codex and Claude Code using the Symposion CLI, an MCP client or the DeepSeek Harness plugin. Try the offline demo.",
    "用会饮 Symposion 让 Codex 和 Claude Code 分别审查同一段代码。先跑离线示例，再从命令行、MCP 客户端或 DeepSeek Harness 插件发起讨论。");
  const article = t(english, chineseText).replace("<!-- PHOTO -->", photo);
  const schema = {
    "@context": "https://schema.org", "@type": "SoftwareSourceCode",
    name: "Symposion", alternateName: "会饮", version: VERSION, description, url, codeRepository: repo,
    license: source + "LICENSE", programmingLanguage: "JavaScript", runtimePlatform: "Node.js 22.13+",
    inLanguage: t("en", "zh-Hans"), mainEntityOfPage: url, sameAs: repo,
    keywords: ["Symposion", "会饮", "MCP server", "DeepSeek Harness", "multi-agent review"]
  };
  return `<!doctype html>
<html lang="${t("en", "zh-Hans")}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'">
<meta name="referrer" content="no-referrer">
${metadata(url, title, description)}
<link rel="alternate" hreflang="en" href="${en}">
<link rel="alternate" hreflang="zh-Hans" href="${zh}">
<link rel="alternate" hreflang="x-default" href="${en}">
<link rel="icon" href="data:,">
<script type="application/ld+json">${JSON.stringify(schema)}</script>
<style>${css}</style>
</head>
<body>
<header>
  <a class="brand" href="../index.html"><svg width="30" height="30" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <path d="M3 10C6 31 30 31 33 10M18 26v4m-7 1q7-2 14 0"/><ellipse cx="18" cy="10" rx="15" ry="3.5"/><ellipse cx="18" cy="15" rx="13.5" ry="3.5"/><ellipse cx="18" cy="20" rx="10.5" ry="3.5"/><circle stroke="none" cx="18" cy="6" r="2.7"/>
  </svg>Symposion</a>
  <nav>${t('<a href="../zh/index.html" lang="zh-Hans">中文</a>', '<a href="../guide/index.html" lang="en">English</a>')}
  <a href="${repo}">GitHub</a><a href="../index.html">${t("Open Salon", "打开 Salon")} →</a></nav>
</header>
<main>
<article>
${article}
</article>
</main>
<footer>
  <small>Symposion v${VERSION}</small>
  <a href="${source}USAGE.md">${t("CLI &amp; MCP", "命令行与 MCP")}</a>
  <a href="${source}skill/SKILL.md">${t("Agent instructions", "智能体指南")}</a>
  <a href="${source}LICENSE">MIT</a>
</footer>
</body>
</html>\n`;
}

export async function buildPages(dist) {
  const pages = {
    "index.html": salon(), "guide/index.html": guide(false), "zh/index.html": guide(true),
    ".nojekyll": "",
    "robots.txt": `User-agent: *\nAllow: /\nSitemap: ${WEB_ORIGIN}/sitemap.xml\n`,
    "sitemap.xml": `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[WEB_ORIGIN + "/", en, zh].map(url => `  <url><loc>${url}</loc></url>`).join("\n")}
</urlset>\n`,
    "llms.txt": `# Symposion

> Symposion (会饮) is an open-source CLI, MCP server and DeepSeek Harness (DSH) plugin. It asks Codex, Claude Code and Google Antigravity for independent replies and saves the discussion in BANQUET.md.

The first round withholds peer replies. Guests can still read the same workspace. The local CLI requires Node.js 22.13 or later. Real calls use the selected clients’ accounts and may consume quota.

## How to preview

- CLI: \`ask\` previews unless you pass \`--run\`.
- MCP: set \`dry_run: true\` on \`symposion_blind_round\` and \`symposion_summon\`. Standalone MCP runs invitations by default. The DSH plugin previews by default.
- [DSH Web installation and removal](${source}DSH.md)
- [Release notes](${source}RELEASE.md)

## Start here

- [Quick start](${en}): offline demo and JSON preview
- [中文指南](${zh}): 离线示例和审查预览
- [Source code](${repo})
- [CLI and MCP usage](${source}USAGE.md)
- [Agent instructions](${source}skill/SKILL.md)
- [中文项目介绍](${source}README.zh-CN.md)
- [Invite DeepSeek Harness or install a compatible JSON guest](${source}ADAPTERS.md)
- [Sample review](${source}examples/BANQUET.md)
- [Salon](${WEB_ORIGIN}/): optional interface requiring a local Companion

From the release directory, preview with \`node bin/symposion.mjs describe --json\` and \`node bin/symposion.mjs ask --goal "Review the first round" --guests codex,claude --json\`.
Only add \`--run\` to \`ask\` with explicit approval. Live clients may share data with providers and consume quota.
`
  };
  for (const [name, content] of Object.entries(pages)) {
    const file = new URL(name, dist);
    await mkdir(new URL(".", file), { recursive: true });
    await writeFile(file, content);
  }
}
