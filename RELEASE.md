# Symposion · 会饮 0.5.1

The [README](https://github.com/asyuzual/Symposion/blob/v0.5.1/README.md) brings back the original opening and the story behind the name. It now shows how to coordinate agents through the CLI and stdio MCP. Could a retry charge someone twice? The [offline demo](https://github.com/asyuzual/Symposion/blob/v0.5.1/examples/demo.mjs) tests that question with simulated payments in memory. Orchestration works exactly as in 0.5.0.

[中文版 README](https://github.com/asyuzual/Symposion/blob/v0.5.1/README.zh-CN.md) 恢复了原来的开场和“会饮”这个名字的由来，也介绍了如何通过 CLI 和 stdio MCP 编排多个代理。重试会不会重复扣款？现在可以用纯内存的模拟支付示例和离线演示亲自验证。0.5.0 的编排行为保持不变。

## [Install · 安装](https://www.npmjs.com/package/symposion/v/0.5.1) · Node.js 22.13+

```sh
npm install -g symposion@0.5.1
symposion --version
symposion config-snippets --compact --json
```

[CLI & MCP](https://github.com/asyuzual/Symposion/blob/v0.5.1/USAGE.md) · [Examples · 示例](https://github.com/asyuzual/Symposion/tree/v0.5.1/examples)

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

- [ ] Confirm version `0.5.1`, default help, and previews with no room or client call. Run the offline examples separately from any live account checks.
- [ ] Launch the generated full and compact stdio configurations. Check `initialize`, `tools/list`, preview defaults and the [offline v1 flow](./protocol/MCP.md).
- [ ] Check that the source archive includes the tests and contributor guides. Inspect the npm tarball for the CLI, server, protocol, examples, skill and user documentation. Exclude local state, credentials, logs and client configuration from both.
