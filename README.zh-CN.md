# 会饮 · Symposion

我同时订阅了 ChatGPT、Claude 和 Gemini。

有时候做一个项目，我会挨个问一遍。然后把 Claude 的回答复制给 ChatGPT，再把 ChatGPT 的反驳复制给 Gemini。

又或者，Gemini 想出了一个好主意，我得把它复制给 Codex 去实现。

是时候解放 Ctrl+C 和 Ctrl+V 了。

会饮是一个轻量的 MCP 工具，让你电脑上的 Agent 们坐到一张桌子上。

会饮是一个本地优先的开源 MCP 服务器，支持 Codex、Claude Code、Antigravity 和 DeepSeek Harness。你可以直接在常用的编程助手里发起多模型讨论。

## 怎么用？

直接跟你的 Agent 说：

> 帮我安装会饮 Symposion 这个 MCP，叫上 Claude 和 Gemini 一起讨论一下这个项目。

它们会先各自给出看法，再交换意见，互相质疑，必要时修改自己的判断。

你随时可以插话，也可以等它们聊完再看[记录](./examples/BANQUET.md)。

## 还能一起干活吗？

> Gemini 刚才那个主意不错。先给我看看你们打算怎么分工。等我点头，再让 Codex 动手实现，Claude 同时想几个能把它难倒的例子。你拿这些例子试一试，有分歧再让它们互相看看，最后告诉我结果。

## 怎么让 Claude 和 Codex 一起审查代码？

> 请 Claude 和 Codex 各自看一下这段重试逻辑。有没有可能重复扣款？如果意见不同，让它们给出一个能验证判断的最小测试。

[首轮盲评](./USAGE.md#stdio-mcp)时，双方拿到同一份讨论快照，各自作答后再看对方的意见。

“会不会重复扣款”可以写测试验证。“让用户等多久才合适”需要人来权衡。会饮会在 [Markdown 讨论记录](./examples/BANQUET.md)里分别记下这两类问题。你还可以写下这次为什么这样决定、什么情况下值得重议。下次遇到相关问题，等首轮独立评审结束，再回看旧结论。

## 想在终端里试试？

会饮 0.5.2 提供 CLI 和 stdio MCP 服务，需要 Node.js 22.13 或更高版本。

```sh
npm install -g symposion@0.5.2
symposion config-snippets --compact --json
symposion ask --goal "这段重试逻辑有没有可能重复扣款？" --guests claude,codex
```

第二条命令只打印配置。把对应的配置加到你常用的助手里，再重新连接。最后一条只预览，不消耗模型额度。确认可以共享当前目录里的内容并使用额度后，再加上 `--run`。

[English](./README.md) · [CLI 与 MCP 用法](./USAGE.md) · [并行分工](./USAGE.md#one-chat-team-work) · [按需复核](./protocol/ADAPTIVE.md) · [精简 MCP 配置](./protocol/INCREMENTAL.md)

## 还要再付一份钱吗？

会饮免费、开源。直接使用你已经登录的官方客户端和已有的订阅额度，无需额外配置 API Key。

## 想一起做会饮？

发现会饮漏掉了一个“不”字？一份能复现问题的小例子就很有用。改代码前，请先在 Issue 里和维护者聊聊，等 `/ready` 后再 `/claim` 认领。

[贡献指南](https://github.com/asyuzual/Symposion/blob/main/CONTRIBUTING.zh-CN.md) · [提交案例或想法](https://github.com/asyuzual/Symposion/issues/new/choose) · [寻找可以认领的任务](https://github.com/asyuzual/Symposion/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22status%3A%20ready%22)

## 为什么叫会饮？

两千多年前，柏拉图写了一本《会饮篇》。一群人聚在一起，喝着酒，各自谈论什么是爱。

今天，我们也可以请几个 AI 坐下来聊聊。

一起蹬轮子。

作者 [asyuzual](https://asyuzual.com/)
