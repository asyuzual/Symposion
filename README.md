# Symposion · 会饮

[简体中文](./README.zh-CN.md) · [DeepSeek Harness (DSH)](./DSH.md) · [CLI & MCP](./USAGE.md)

https://github.com/user-attachments/assets/b5f947b3-866f-4ea1-8451-2a222f497bf6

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

## Can Claude and Codex review the same change?

> Ask Claude and Codex to review this retry loop independently. Could it charge someone twice? If they disagree, ask for the smallest test that would settle it.

In a [blind round](./USAGE.md#stdio-mcp), each reviewer gets the same starting snapshot before seeing the other replies. Then they can challenge each other’s assumptions.

Some disagreements need a test. Others need a human decision. Symposion tracks them separately in [Markdown](./examples/BANQUET.md). Save a decision with a reason to revisit it, and a future discussion can bring it back **after** the first independent review.

## Another subscription?

Symposion is free and open source. It works with the official clients you’re already signed in to. Each client’s [usage limits and billing](./USAGE.md#usage-and-quota) still apply.

## Why Symposion?

More than two thousand years ago, Plato wrote the *Symposium*. A group of friends got together over wine and took turns talking about love.

Today we can pull up a few chairs for our AIs.

Let’s get pedaling.

Built by [asyuzual](https://asyuzual.com/)
