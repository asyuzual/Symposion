# Symposion / 会饮 0.4.1-rc.5

Release candidate based on [0.4.0 Hybrid, commit 4ac8527](https://github.com/asyuzual/Symposion/commit/4ac8527). Run from source with Node.js 22.13 or newer.

## New in rc.5

[Install Symposion in DeepSeek Harness](./DSH.md) with one DSH Web plugin command. Invitations through the plugin default to preview. A live turn needs explicit `dry_run: false`. Other hosts keep their existing behavior.

## New in rc.4

The CLI, MCP server and Salon discover the npm installation of DeepSeek Harness and [compatible guest executables](./ADAPTERS.md) on macOS and Linux. DSH supports read-only turns and follow-ups. Discovery checks local files only. It cannot verify credentials or billing.

## New in rc.3

A host can register local agents in `SYMPOSION_AGENTS`. Each guest reads one JSON request and returns one reply. [Try the offline example](./ADAPTERS.md). No new service, dependency or room migration is required.

## Fixes in rc.2

- A blind round prepares every prompt before starting clients and holds replies until all clients settle. Repeating a round keeps prior turns out of the new discussion. Blind calls require read access.
- Review passes defer same-pass critiques. The room transcript remains available. Manual reading, native delivery, project decisions and pending Salon requests use separate scopes.
- Malformed launch options fail before dispatch. The CLI and MCP server load without web assets. File pins are checked on read and before dispatch, with a second check before publishing read-only answers.

## Changes since 0.4.0

- Agents can inspect `describe --json`, preview a read-only independent round with `ask` and opt into execution with `--run`. JSON reports distinguish completed answers, quota pauses and failures. An explicit room ID protects against duplicate launches on retry.
- The CLI checks the entire `ask` roster before creating a room, including prompt byte limits and the Antigravity 100 KiB limit. CLI, MCP and Hybrid version reporting use the package version.
- The optional Pages build adds English and Simplified Chinese guides, page metadata and discovery files. The Salon stays at `/` and Hybrid pairing remains opt-in.

No room migration is required. Hybrid protocol 1 is unchanged. Running without a command still opens the local Salon. Outside the DSH plugin, existing `blind`, `relay`, `summon` and MCP launch tools still call clients by default. See [Usage](./USAGE.md) for safe previews and upgrade instructions.

## Local release checks

From a clean checkout of the candidate, run the offline checks and inspect the package contents.

```sh
node bin/symposion.mjs --version --json
node bin/symposion.mjs describe --json
node bin/symposion.mjs ask --goal "Which claim needs a test?" --guests codex,claude --json
node examples/demo.mjs
npm test
npm run build:pages
npm pack --dry-run
```

- [ ] Confirm the reported version, a preview with no room and the [offline Echo run](./USAGE.md#offline-echo-walkthrough). Keep live account and quota checks separate.
- [ ] Verify the source package includes the CLI, MCP server, skill, examples, documentation, tests and build scripts. Exclude room data, credentials, logs and local configuration.
- [ ] Serve `dist/` locally using the [Hybrid browser checklist](./HYBRID.md#browser-acceptance-checklist-before-linking-publicly). Check pairing, revocation, export and local fallback with a disposable store.

## Static guide checks for search and AI discovery (SEO/GEO)

- [ ] Read `/guide/` and `/zh/` with JavaScript disabled. Verify readable examples, correct language tags, reciprocal language links and links to the Salon, repository and CLI instructions.
- [ ] Check canonical URLs, distinct descriptions, Open Graph and Twitter metadata on all three pages. Verify reciprocal `hreflang` links and parse the guides' JSON-LD. Compare the source repository and description with the visible content.
- [ ] Check `robots.txt` points to `sitemap.xml`. Confirm the sitemap and `llms.txt` link to all three intended HTTPS URLs. These files cannot guarantee indexing, ranking or citations.

## Optional manual publication

After review, a maintainer can tag the approved commit as `v0.4.1-rc.5` and attach the reviewed source archive to a GitHub prerelease. Website publication is separate. Follow [Hybrid deployment](./HYBRID.md#deploy-the-static-ui-manual-after-browser-acceptance) and manually dispatch **Publish Hybrid Salon** on the reviewed `main` revision. The workflow uploads only `dist/`. Pushing a commit or tag does not deploy Pages.

After deployment, repeat the guide checks over HTTPS and perform the public-origin browser checks in [HYBRID.md](./HYBRID.md) before linking the site publicly.
