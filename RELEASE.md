# Symposion · 会饮 0.5.2

Install Symposion directly in DeepSeek Harness Web again. The plugin loads MCP tools on demand and previews invitations before sending them. Existing CLI and MCP setups keep their defaults.

会饮恢复了 DSH Web 插件安装。工具按需加载，邀请嘉宾时默认先预览。已有的 CLI 和 MCP 配置保持不变。

## [DSH Web](https://github.com/asyuzual/Symposion/blob/v0.5.2/USAGE.md#deepseek-harness-web)

```sh
dsh plugin --profile web add symposion@0.5.2
```

Restart DSH Web after installing. 安装后重启 DSH Web。

## [CLI & MCP · 命令行与 MCP](https://www.npmjs.com/package/symposion/v/0.5.2) · Node.js 22.13+

```sh
npm install -g symposion@0.5.2
symposion --version
symposion config-snippets --compact --json
```

[CLI & MCP](https://github.com/asyuzual/Symposion/blob/v0.5.2/USAGE.md) · [Examples · 示例](https://github.com/asyuzual/Symposion/tree/v0.5.2/examples)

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

- [ ] Confirm version `0.5.2`, default help, and previews with no room or client call. Run the offline examples separately from any live account checks.
- [ ] Launch the generated full and compact stdio configurations. Check `initialize`, `tools/list`, preview defaults and the [offline v1 flow](./protocol/MCP.md).
- [ ] Check that the source archive includes the tests and contributor guides. Inspect the npm tarball for the CLI, server, protocol, examples, skill and user documentation. Exclude local state, credentials, logs and client configuration from both.
- [ ] Install the packed tarball in a disposable DSH Web profile, verify both invitation previews, then remove the plugin.
- [ ] Review merged PRs and case reports for [contributor credit](./CONTRIBUTORS.md). Keep private details out of release notes.
