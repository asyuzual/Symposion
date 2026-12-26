# Symposion 0.4.0 · Hybrid

The Salon is the same Quiet interface. GitHub Pages serves only its HTML, CSS and JavaScript; the Node Companion runs on your own computer. Discussions, pins, Markdown records, local client discovery, model lists, CLI calls and MCP remain local. No cloud inference proxy or account server is introduced.

## Run on your computer

Node 22.13+ is required. No npm dependencies need installation. Stop any old server on port 4321 first.

```sh
npm test
npm run companion
```

Open http://127.0.0.1:4321/pair. The local page shows which origin you are authorizing. Copy the one-use code to the hosted Salon. Allow the browser's Local Network Access permission when asked. The code expires in five minutes; the bearer expires in eight hours and is stored only in browser memory, so refreshing the tab requires pairing again. Pairing a new browser replaces the old session. Disconnect in the Salon or revoke via the local pairing page. Restarting the Companion invalidates every token.

For an entirely local experience use `npm start` and http://127.0.0.1:4321/ (no hosted access enabled), or the existing Finder launcher. It uses its own free loopback port.

### Optional macOS login agent

Keep the checkout in a permanent directory. Stop the manual server before installing.

```sh
node scripts/install-companion.mjs           # preview only
npm run companion:install                   # explicit install in your user LaunchAgents
npm run companion:uninstall                 # explicit unload/remove, retains data
```

The plist uses your installed Node's absolute path and current PATH, runs as your user without sudo, and starts at login. Logs: ~/.symposion/logs. Run the installer again after moving the checkout or changing Node. If port 4321 is taken, stop the conflicting process and reinstall/restart. No auto-install, no auto-updater, no downloads, no automatic permission changes. Linux/Windows: use the foreground command. The macOS agent's actual launchctl lifecycle requires validation on macOS.

## Deploy the static UI (manual, after browser acceptance)

1. Build: `npm run build:pages`. The build generates the Salon, static guides at `/guide/` and `/zh/`, `robots.txt`, `sitemap.xml`, `llms.txt` and `.nojekyll`. Publish only these files from a clean build. Do not publish the store, workspaces, logs or .env files.
2. In GitHub repository Settings → Pages, choose GitHub Actions. Set custom domain to **symposion.asyuzual.com**; at the DNS provider create a CNAME for `symposion` pointing to `asyuzual.github.io`. Verify domain ownership and enable HTTPS once available. Custom domains for Actions deployments are configured through Pages settings, not the artifact's CNAME file.
3. In Actions → Publish Hybrid Salon → Run workflow, select main. This workflow is manual-only, tests before build and deploys dist only. A regular push does not publish it. The first run is required to make the public HTTPS browser test possible; treat it as a controlled preview and do not add the personal-homepage link until it passes.
4. Open the deployed HTTPS address on the computer running Companion. Perform the acceptance checklist below. No public domain is assumed to be live by this release.
5. On asyuzual.com, add this link after deployment is accepted (adapt styling to the homepage):

```html
<a href="https://symposion.asyuzual.com/">Symposion — Open Salon</a>
```

Alternative: the repository URL is a public project link, not a privileged origin. If you intentionally use the default GitHub Pages origin, run `npm run companion -- --web-origin https://asyuzual.github.io` only when you trust every project served on that **same origin**. A URL path is not a security boundary. The dedicated subdomain is preferable. Do not use the apex personal website as an allowed origin.

## Architecture & threat model

- Bind: 127.0.0.1 only; reject non-loopback Host headers (DNS rebinding). Hosted mode is opt-in. Exact HTTPS origin, or explicit HTTP loopback development origin; no wildcard CORS or cookie credentials. Preflight allows GET/POST, Authorization/Content-Type and the private-network flag only for the configured origin.
- The local pairing page does not expose CORS, cannot be framed, and does not include external assets. 96-bit random code, time-limited, one-use, rate-limited. 256-bit random bearer, hashed in Companion memory, scoped to the approved origin. No token in URL, query, logs or web storage. All hosted data and write endpoints require it; only minimal health and code exchange are public to that origin.
- Local SSE stays unchanged. Hosted Salon polls authenticated room/precedent endpoints every 2.5 seconds and reloads active discussion when it changes; Markdown export uses an authenticated fetch and local Blob download. The hosted build shares the same template, CSS, JS and CSP script hash, dynamically loads enabled community adapters only after pairing.
- The website grants a paired browser substantial authority over the local application, including reading discussions/files surfaced by the API, configuring MCP, and starting installed clients. A compromised trusted Pages deployment, browser extension, OS user process, or malware is outside the protection of CORS and pairing. Protect the GitHub account, review deployment commits, use the dedicated origin, revoke when not in use. Local clients on the same machine retain the existing local access model. No remote listening, tunnel, vendor credential access, or model call is introduced by the Hybrid transport itself.
- Browser consent is separate from Companion consent. Chrome's Local Network Access permission governs public HTTPS → local HTTP; earlier browser versions may use private-network preflight. Safari/Firefox and managed browsers may block it. Use local Salon rather than weakening browser security. A paired UI uses the explicit loopback target address space; network errors include a local fallback. Browser behavior must be tested on the actual machine.
- Credits remain false unless the request explicitly opts in. Claude built-in WebSearch/WebFetch are denied by default even for edit mode, with read-only research permission per invocation; no opt-in via MCP. Read-only defaults also deny shell/edit tools. This is not an OS-level network sandbox: explicit edit permissions and independently configured client/MCP tools are governed by the client and its policies. Symposion cannot guarantee that arbitrary local tools never use networking.
- Protocol 1 is declared by both sides. A mismatching protocol is rejected before accepting the pairing code; compatible patch releases may work. No background auto-update. Local data format preserved; no migration needed.

## Browser acceptance checklist (before linking publicly)

First use two local HTTP origins to check basic browser behavior, without Pages or DNS:

Terminal 1:
```sh
npm run build:pages
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```
Terminal 2:
```sh
npm run companion -- --web-origin http://127.0.0.1:8080
```
Open http://127.0.0.1:8080, pair via companion port 4321. This only verifies cross-origin browser mechanics, **not** public HTTPS Local Network Access.

Then test the actual deployed HTTPS origin with Companion running in its default hybrid mode. Use a disposable data store to avoid accessing real material: `npm run companion -- --home /tmp/symposion-hybrid-smoke`. Do not summon real guests. Run in Chrome, Safari and Firefox (record browser versions):
- Deny local-network permission: no data displayed; local fallback works.
- Allow it: valid code opens Salon; wrong code denied; second use denied. On another origin the API is rejected.
- Create a fixture discussion, add a human message, pin a nonsensitive note, search, export Markdown. Confirm it is recorded under the local test store, not GitHub.
- Open local Salon separately and post a human message. Confirm hosted UI updates within a few seconds.
- Refresh and confirm re-pair required. Revoke at local /pair and confirm hosted UI loses authorization. Restart and verify old token invalid.
- Inspect browser network requests: no bearer in URL; no request with discussion contents to Pages; no client invocation. Confirm both Credits and Claude web toggles default off. Test model picker only with fixture clients to avoid quota.
- If public HTTPS access fails, capture browser console and permission settings. Do not disable security flags. Do not link the hosted site until Chrome acceptance passes; keep the local option.

## Audit / verification, 2026-12-18

Public main: 16af50b06fe95c1a5dc7a4a421db04cd665bc8f6. Exact reconstructed Git tree: e7199d485e21c18e58c125b66c2c4113df7ff387 (46 tracked files). The public repo had neither the Credits v2 nor Quiet upgrade v2 change; both are included in the cumulative update. The Quiet v2 source retains its model catalog, Markdown renderer, activity typography, explicit web/credits consent and original offline/CLI/MCP functions.

Node 24.24.0 on Linux: 59/59 automated tests passed (including preflight, forbidden origins, DNS rebinding, replay, expiry, revoke, protocol version, authenticated create/export, CSP hash and disabled default). Static build and installer dry-run succeeded. Chromium executable unavailable in this environment: real browser permission prompt, public HTTPS interaction, macOS launchctl and actual Pages deployment are **not** verified. No real model calls, remote write, push, release or DNS change was made. The personal homepage repository path was not confirmed; entry snippet is prepared above, not published.

Official references:
- https://developer.chrome.com/blog/local-network-access
- https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access
- https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site
- https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site
