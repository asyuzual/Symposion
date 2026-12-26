# Symposion · 会饮 0.5.0

**Multi-agent orchestration · 多代理编排版**

CLI and stdio MCP only · 仅提供命令行与 stdio MCP · Node.js 22.13+

## Install from [npm](https://www.npmjs.com/package/symposion/v/0.5.0) · 通过 npm 安装

```sh
npm install -g symposion@0.5.0
symposion --version
symposion config-snippets
```

## What's new

One chat can assign parallel tasks, receive handoffs and verify the results. For example, one guest can propose a fix while another writes a regression test. The host checks both against the original bug.

- Preview independent reviews with `ask` or a dependency graph with `team`. Team plans can limit calls, concurrency and prompt bytes. Add `--run` to launch clients with either command.
- In MCP, use `symposion_team` to plan and `symposion_continue` to collect results. With a v1 `spec`, review the checks, launch with the plan revision and `run: true`, then submit evidence against the result revision. A conditional reviewer can wait for a gap or disagreement.
- Use `symposion_auto` for local JSON checks or to choose among authorized guests. Verified independent claims can be reused on matching inputs. The host still needs to check the evidence when guests agree.
- An approved stdio team job can continue after disconnection. Keep the returned room ID and check its status before retrying. A response timeout does not cancel a running job.

## Upgrade

1. **Running without arguments now prints help.** Replace `open` and `ui` with `chat` for a terminal conversation or `mcp` for a host. The standalone DSH plugin entry is gone. A detected DeepSeek Harness CLI can still participate as a read-only guest.
2. Stop older processes before sharing a store. Disable any old autostart or duplicate plugin registration, back up the store and keep the same `--home` path and workspace for existing work.
3. Run `symposion config-snippets` after npm installation or `node bin/symposion.mjs config-snippets` from the extracted release for absolute launch paths. Update the host and reconnect. Use `mcp` for 17 named tools or `mcp --compact` for three grouped tools. Add `--compact` to `config-snippets` for that profile.
4. **Check invitation defaults.** Compact `symposion_invite` previews by default. In full MCP, explicitly pass `dry_run: true` to preview `symposion_summon` and `symposion_blind_round`. CLI `summon`, `blind` and `relay` need `--dry-run` for preview. Live clients may send workspace data to providers and consume quota. Read-only requests cannot sandbox external executables. Token estimates cannot cap billing.

## 新版要点

主对话可以并行分派任务、接收交付并验收。例如，让一个代理提出修复方案，另一个编写回归测试，再由主对话复现问题、验证修复。

- 用 `ask` 预览独立评审，用 `team` 预览有依赖关系的任务。团队计划可限制调用次数、并发数和提示词字节数。这两个命令都要加 `--run` 才会启动客户端。
- 在 MCP 中用 `symposion_team` 规划任务，用 `symposion_continue` 收取结果。采用 v1 `spec` 时，先核对验收条件，带上计划版本和 `run: true` 启动，再按结果版本提交证据。可预先安排只在有疑点或分歧时介入的评审。
- `symposion_auto` 支持在本地核对 JSON，也可从已授权的客户端中选择协作者。输入和约束匹配时，可复用已经独立验收的判断。投票一致仍需核实。
- 已授权的 stdio 团队任务可在断开连接后继续执行。请保存返回的房间号，重试前先查进度。单次等待超时不会取消正在运行的任务。

## 升级指引

1. **无参数运行改为显示帮助。** 原有 `open` 和 `ui` 已移除。终端对话用 `chat`，接入宿主用 `mcp`。不再提供 DSH 独立插件入口，检测到的 DeepSeek Harness CLI 仍可作为只读访客参与。
2. 先停用旧进程、旧版自启动项和重复的插件注册，备份原有数据。继续已有工作时，请沿用同一存储目录（`--home`）和工作区。
3. 通过 npm 安装后运行 `symposion config-snippets`，或在解压目录运行 `node bin/symposion.mjs config-snippets`。用生成的绝对路径更新宿主配置并重新连接。`mcp` 提供 17 个具名工具，`mcp --compact` 提供 3 个分组工具。生成精简配置时也给 `config-snippets` 加上 `--compact`。
4. **请核对邀请默认值。** 精简模式的 `symposion_invite` 默认预览。完整模式的 `symposion_summon` 和 `symposion_blind_round` 请显式传入 `dry_run: true` 预览。命令行 `summon`、`blind` 和 `relay` 预览时须加 `--dry-run`。实际调用可能发送工作区数据并消耗额度。只读请求无法隔离外部程序，预估 token 数也无法限制实际账单。

## Preview from the release directory · 在发布目录中预览

```sh
node bin/symposion.mjs --version --json
node bin/symposion.mjs team --plan examples/team.json --workspace examples --json
node bin/symposion.mjs config-snippets --compact
```

[CLI & MCP](https://github.com/asyuzual/Symposion/blob/v0.5.0/USAGE.md) · [中文说明](https://github.com/asyuzual/Symposion/blob/v0.5.0/README.zh-CN.md) · [Task protocol / 任务协议](https://github.com/asyuzual/Symposion/blob/v0.5.0/protocol/README.md)

---

## Maintainer checks

Run from a clean checkout with Node.js 22.13+ and Python 3 for the bundled Python peer.

```sh
node bin/symposion.mjs
node bin/symposion.mjs describe --json
node bin/symposion.mjs ask --goal "Which claim needs a test?" --guests codex,claude --json
node protocol/check.mjs
node examples/demo.mjs
npm test
npm pack --dry-run
```

- [ ] Confirm version `0.5.0`, default help, and previews with no room or client call. Run the offline examples separately from any live account checks.
- [ ] Launch the generated full and compact stdio configurations. Check `initialize`, `tools/list`, preview defaults and the [offline v1 flow](./protocol/MCP.md).
- [ ] Check that the source archive includes the tests and contributor guides. Inspect the npm tarball for the CLI, server, protocol, examples, skill and user documentation. Exclude local state, credentials, logs and client configuration from both.
