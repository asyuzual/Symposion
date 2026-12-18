# Symposion 0.3.2 · Quiet UI

This archive pairs the 0.3.2 runtime with Quiet. The interface runs on the local server and uses the same rooms, adapters, MCP configuration and Markdown records. Search checks existing messages locally on demand. Only matching room IDs travel back to the page. No package installation or asset build is required.

Community contributors can now register a read-only CLI, test the protocol with offline fixtures and preview a turn before spending quota. [Try the Echo adapter](./ADAPTERS.md).

## GitHub description

Local multi-agent code review with Codex, Claude and Google Antigravity. Collect independent reviews, test disagreements and keep a Markdown decision record.

## Suggested topics

`code-review` · `multi-agent` · `codex` · `claude-code` · `google-antigravity` · `mcp-server` · `developer-tools` · `local-first`

## Launch post

Two posts share one photo. If I delete the first post, do I also delete the photo?

I built Symposion to ask the AI clients I already use for independent reviews, then bring them together to challenge each other's answers. The interesting part is what happens when they disagree.

In the demo, a test shows that deleting the file immediately breaks the second post. Checking for other references fixes that. One question stays open. How long should an editor have to undo the last deletion?

Run `node examples/demo.mjs` from the project folder to try it. The reviewers are scripted, the checks run locally, and the result is a Markdown file. No account needed for the demo.

For a live review, choose your signed-in clients. Each uses its own quota.

*Save a seat for Socrates.*
