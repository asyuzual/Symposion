# 会饮 · Symposion

[English](./README.md) · [命令行与 MCP 手册](./USAGE.md) · [MIT 许可证](./LICENSE)

会饮是一个在本机运行的多模型编排工具，提供**命令行（CLI）和 stdio MCP 服务**。你可以让 Codex、Claude Code 和 Antigravity 各自评审同一个问题，也可以把任务分给它们，在一个对话里收齐结果。

比如，两条帖子共用一张照片。删掉其中一条，另一条的照片也消失了。你可以让 Claude Code 提出修复方案，让 Antigravity 写回归测试。当前对话里的助手可以同时复现问题，等两份结果到齐后再验证修复。你不用在几个窗口之间来回复制消息。

会饮 0.5.0 支持优先在本地按规则核查 JSON，无需调用模型。需要模型判断时，[自适应调度](./protocol/ADAPTIVE.md)会从已授权的客户端中挑选协作者，遇到高风险任务或意见分歧时按需加审。

## 安装与免费预览

需要 Node.js 22.13 或更高版本。先在项目目录里预览一轮独立评审。这一步无需安装模型客户端，也不消耗模型额度。

```sh
npm install -g symposion@0.5.0
symposion --version
symposion ask --goal "多条帖子共用一张照片。删帖时，什么情况下可以一并删除照片？" \
  --guests codex,claude --workspace . --id photo-review --json
```

输出中的 `mode` 应为 `preview`。`plans` 列出两份计划，分别显示服务商和提示词的字节数。预览不会创建房间或调用客户端。想离线体验完整流程，可以试试 [Echo 模拟评审](./USAGE.md#offline-echo-walkthrough)。

实际运行前，请安装并登录所选的命令行客户端。确认可以向两家服务商发送当前目录里的项目内容并使用相应额度后，在上面的 `ask` 命令末尾加上 `--run`。Codex 和 Claude Code 会分别开启只读会话，首轮作答时看不到对方的回答。

会饮将本轮评审记录保存在名为 `photo-review` 的本地房间里。你可以按返回的路径打开 `BANQUET.md`，也可以用房间 ID 查看回复和用量。

```sh
symposion read photo-review
symposion usage photo-review
```

## 通过 MCP 接入常用助手

你正在使用的助手可以主持协作，在任务计划里用 `host` 表示。以 Codex 为例，先预览配置变更，再查看会饮生成的启动参数。

```sh
symposion setup --client codex
symposion config-snippets --json
```

核对路径后，运行 `symposion setup --client codex --apply`，再重启 Codex。会饮会在修改前备份已有配置。其他可选客户端包括 `claude-code`（写入项目的 `.mcp.json`）、`claude-desktop`（macOS）和 `antigravity`。手动配置时，按生成的绝对路径让助手通过标准输入输出启动 `symposion mcp`。[配置说明](./USAGE.md#stdio-mcp)

### 在一个对话里分工

用已接入会饮的助手打开[示例代码](./examples/photo.mjs)，试试这样说。

> 用会饮排查 `photo.mjs` 里删帖误删共享照片的问题。先给我看分工和要共享的文件，等我确认后再开始。你负责复现，让 Claude Code 提出修复方案，让 Antigravity 写回归测试。先确认测试能在原版上复现问题，再看修复版能否通过。最后告诉我还有哪些风险。

在默认的完整 MCP 模式下，主对话调用 `symposion_team` 预览[团队任务](./USAGE.md#one-chat-team-work)。获准执行后，主对话可以和其他客户端并行工作，接收它们的结果和验收请求。收到 `running` 时，请保留返回的 `roomId`。即使连接断开，已授权的任务仍可在后台执行。重连后，将原 ID 作为 `room_id` 传给 `symposion_continue` 查看进度，避免重复派发。

也可以在源码仓库根目录预览[三客户端计划](./examples/team.json)。这份计划还会请一个独立的 Codex 客户端补充验收用例。

```sh
symposion team --workspace examples --plan examples/team.json --id photo-team
```

加上 `--run` 前，请核对计划里的模型 ID 和要发送的文件内容。各项成果分别保存在房间的 `artifacts/team/` 目录下。会饮不会自动把补丁写回项目或运行生成的代码。主对话仍需审查代码并执行获准的测试。

### 可选的精简 MCP 模式

下面的命令只打印[精简配置](./protocol/INCREMENTAL.md)，不会修改客户端设置。

```sh
symposion config-snippets --compact --json
```

按生成的路径配置客户端，让它启动 `symposion mcp --compact`，然后重新连接。精简模式把 17 个工具合并为 3 组。`symposion_work` 负责 `auto`、`team` 和 `continue`，`symposion_room` 负责房间操作，`symposion_invite` 负责 `summon` 和 `blind_round`。

用 `op` 指定操作，把参数放进 `args`。例如，向 `symposion_room` 传入 `{"op":"list_rooms","args":{}}` 可列出房间。省略 `args` 只查帮助，例如给 `symposion_work` 传入 `{"op":"team"}`。

## 权限与局限

- **预览与执行。** `ask` 和 `team` 默认预览。`blind`、`summon` 和 `relay` 默认会启动客户端，预览时务必加 `--dry-run`。在完整 MCP 模式下，预览 `symposion_blind_round` 或 `symposion_summon` 时请显式传入 `dry_run: true`。
- **文件与隐私。** 客户端可能把提示词、文件内容和工具结果发送给服务商。任务中的文件清单无法限制客户端实际能读取的文件。请选择不含密钥和敏感资料的工作区，妥善保管本地记录。
- **额度与费用。** 会饮免费开源。实际调用受各客户端的模型权限和计费规则约束。失败或中断的请求也可能消耗额度。客户端上报的 token 用量可能不完整，实际扣费以服务商账单为准。[用量说明](./USAGE.md#usage-and-quota)

## 升级与接续工作

直接运行 `symposion` 会显示帮助。用 `symposion chat --workspace .` 打开[中文终端对话](./protocol/CHAT.md)。需要调用模型时，先核对预览，按提示输入 `/确认 版本号`。用 `/继续` 取回结果。

用 `symposion wake --workspace .` 读取当前项目的[工作交接记录](./protocol/WORK-MEMORY.md)，无需重新启动模型。它只能恢复已交给会饮管理的任务。

升级前，请先停止旧版会饮进程，备份数据目录（通常是 `~/.symposion`）。命令行和 MCP 客户端应沿用同一个 `--home` 路径。若 MCP 配置仍指向旧安装路径，重新预览并应用 `setup`，再重启客户端。

[按需复核](./protocol/ADAPTIVE.md) · [验收与交接](./protocol/MCP.md) · [复用已验证的本地方法](./protocol/LAB.md) · [接入其他客户端](./ADAPTERS.md)
