# Symposion · 会饮

[简体中文](./README.zh-CN.md) · [CLI & MCP](./USAGE.md) · [MIT license](./LICENSE)


https://github.com/user-attachments/assets/0cc86466-08f5-45b3-885d-dbc0fe16a779


I pay for ChatGPT, Claude and Gemini.

Sometimes I ask all three about a project. Then I copy Claude’s answer into ChatGPT, take ChatGPT’s objections over to Gemini, and paste them in.

Or Gemini has a good idea and I want Codex to build it. More copying and pasting.

Time to give Ctrl+C and Ctrl+V a break.

Symposion is a lightweight MCP tool that brings the agents on your computer to the same table.

It’s a local-first **AI council** for Codex, Claude Code, Antigravity and DeepSeek Harness. The MCP server lets you ask for a second opinion without leaving your coding agent.

## How do I use it?

You can ask your agent directly.

> Install [Symposion](https://github.com/asyuzual/Symposion) as an MCP server and bring Claude and Gemini in to discuss this project.

They each take a first look on their own. Then they read each other’s answers, challenge what they disagree with and sometimes change their minds.

Jump in whenever you like, or catch up later in the [discussion notes](./examples/BANQUET.md).

## What about that idea Gemini had?

> I like Gemini’s idea. Show me the plan first. Once I give you the go-ahead, have Codex build it while Claude comes up with a few ways to break it. Try them out. If Claude and Codex disagree, have them compare notes. Then tell me what you found.

They can [work in parallel](./USAGE.md#one-chat-team-work). I get to stay in the same chat.

## Can Claude and Codex review the same change?

> Ask Claude and Codex to review this retry loop independently. Could it charge someone twice? If they disagree, ask for the smallest test that would settle it.

In a [blind round](./USAGE.md#stdio-mcp), each reviewer gets the same starting snapshot before seeing the other replies. Then they can challenge each other’s assumptions.

Some disagreements need a test. Others need a human decision. Symposion tracks them separately in [Markdown](./examples/BANQUET.md). Save a decision with a reason to revisit it, and a future discussion can bring it back **after** the first independent review.

## Can I try it from the terminal?

Symposion 0.5.2 comes with a CLI and a stdio MCP server. You’ll need Node.js 22.13 or newer.

```sh
npm install -g symposion@0.5.2
symposion config-snippets --compact --json
symposion ask --goal "Could this retry loop charge someone twice?" --guests claude,codex
```

The second command prints the [MCP settings](./USAGE.md#stdio-mcp). Add the matching entry to your agent’s configuration and reconnect.

The [`ask` command](./USAGE.md#agent-cli) gives you a preview without calling either model. Add `--run` when you’re ready to share files from the current directory and use your quota.

## Another subscription?

Symposion is free and open source. It works with the official clients you’re already signed in to. Each client’s [usage limits and billing](./USAGE.md#usage-and-quota) still apply.

## Want to contribute?

A short example of a missed constraint helps. For code, discuss the change on an issue first. Wait for a maintainer’s `/ready`, then post `/claim`.

[Contribution guide](https://github.com/asyuzual/Symposion/blob/main/CONTRIBUTING.md) · [Share a case or idea](https://github.com/asyuzual/Symposion/issues/new/choose) · [Find ready issues](https://github.com/asyuzual/Symposion/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22status%3A%20ready%22)

## Why Symposion?

More than two thousand years ago, Plato wrote the *Symposium*. A group of friends got together over wine and took turns talking about love.

Today we can pull up a few chairs for our AIs.

Let’s get pedaling.

Built by [asyuzual](https://asyuzual.com/)
