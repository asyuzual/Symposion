# Symposion

*Save a seat for Socrates.*

I often ask Codex and Claude the same question. I want to know what each would say before reading the other's answer, where they disagree, and whether either changes its mind.

Symposion brings the AI clients you already use into the same discussion. Start with independent answers, invite them to challenge each other, and keep a record of what you learn.

It runs locally, with a web interface, a CLI and an MCP server. The optional Hybrid Salon serves the same interface from GitHub Pages and pairs with a local Companion. [Hybrid setup](./HYBRID.md).

[Quick start](#quick-start) · [Offline demo](#try-the-offline-demo) · [Example discussion](./examples/BANQUET.md) · [Usage](./USAGE.md)

## How it works

1. **Ask independently.** Give selected guests the same question and source material. Their initial prompts omit each other's answers.
2. **Discuss.** Bring the replies together. Invite a guest to challenge an argument, review a proposed fix or suggest a test.
3. **Keep the evidence.** Record objections, checks, revised positions and unresolved questions in a Markdown file.

You can use it to review code, compare implementation plans or examine a research question. Neither a majority vote nor agreement is treated as verification.

### What happens when they disagree?

Some disagreements can be settled by evidence. Others are decisions about what you want.

Symposion records these separately: an empirical probe is a check that could settle a question; a value fork is a choice the owner still needs to make. When a guest revises its position, the discussion record can retain both the original view and the reason for the change.

**Agreement is optional.**

## Quick start

Requires Node.js 22.13+ or Node 24. No package installation or asset build is needed.

```sh
git clone https://github.com/asyuzual/Symposion.git
cd Symposion
node bin/symposion.mjs open
```

Open [localhost:4321](http://127.0.0.1:4321).

Write a question, select your guests and enable **Start independently**. You can also open a room without starting any model calls.

Use **Invite a guest** for follow-ups, **Notes** to inspect the discussion record, and **Recent** to revisit past rooms. Search with **⌘K** or **Ctrl+K**. Export the discussion as Markdown when you're done.

## Connect your clients

Symposion uses supported clients' existing logins, rather than requiring a separate model API account.

| Client | Connection |
| --- | --- |
| OpenAI Codex | Sign in to the Codex CLI; select `codex`. |
| Claude Code | Sign in to the Claude Code CLI; select `claude`. |
| Claude Desktop | Join through the optional MCP integration. |
| Google Antigravity | Sign in to the `agy` CLI; select `antigravity`. |

To inspect the Claude Desktop MCP setup before changing its configuration:

```sh
node bin/symposion.mjs setup --client claude-desktop
```

See [USAGE.md](./USAGE.md) for setup, supported routes, quota safeguards and migration from earlier versions.

Live reviews use your connected clients' access and quota. The provider determines availability, billing and account limits. Symposion reports usage where the client exposes it; it cannot establish actual subscription credit debits.

## Try the offline demo

```sh
node examples/demo.mjs
```

The demo runs a small code-review scenario about two posts sharing an image. It reproduces a bug, checks a fix, and keeps an unresolved undo-policy decision in the discussion record.

The reviewers are scripted; the tests are real. No account or model quota is needed.

Read the [sample BANQUET.md](./examples/BANQUET.md), or run the command printed by the demo to open its room in the web interface.

## From the terminal

Create a room, pin the relevant file and preview the prompts before making live calls:

```sh
node bin/symposion.mjs host photo-review --workspace /path/to/project \
  --goal "Can deleting one post break images used by another?"
node bin/symposion.mjs pin photo-review src/photos.mjs
node bin/symposion.mjs blind photo-review --guests codex,claude --dry-run
```

Run the review, then ask Claude to challenge the proposed fix:

```sh
node bin/symposion.mjs blind photo-review --guests codex,claude
node bin/symposion.mjs summon photo-review --runtime claude --compact \
  --instruction "Challenge the proposed fix. Give one test that could disprove it."
node bin/symposion.mjs usage photo-review
```

The first two commands consume client quota. You can also run bounded relays between selected guests. See [Usage and routing](./USAGE.md) for examples.

## Independence and privacy

Blind review starts a fresh client session and omits prior discussion messages, the ledger and past decisions from its initial prompt. This is prompt-level separation, not a sandbox or a guarantee that models cannot access shared files or provider-side context.

Rooms and discussion records are stored locally, by default under `~/.symposion`. Live clients may send prompts, files and tool results to their providers. Review workspace permissions and exports before sharing them.

## Development

```sh
npm test
```

The offline test suite does not require a model account.

Want to add another client? [Build a read-only CLI adapter](./ADAPTERS.md) using the bundled Echo example and offline fixtures. Community adapters are opt-in.

- [Architecture](./ARCHITECTURE.md)
- [Usage and configuration](./USAGE.md)
- [Adapter guide](./ADAPTERS.md)
- [Release notes](./RELEASE.md)
- [License (MIT)](./LICENSE)

> *If only wisdom could flow like wine.*
>
> — After Plato, *Symposium*, 175d.
