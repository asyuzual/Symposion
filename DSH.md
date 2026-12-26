# 在 DeepSeek Harness 里用会饮 · Symposion for DSH

在 DSH 的 Web 端，装一次就能直接邀请 Codex、Claude Code 和 Google Antigravity。会饮复用 DSH 自带的 MCP 客户端，按需加载工具。

Install the plugin in your DSH web profile to invite Codex, Claude Code and Google Antigravity from the same chat. The built-in MCP client loads tools on demand.

## 从 GitHub 安装 · Install from GitHub

在终端运行一次，重启 DSH Web。已配置同名 MCP 服务时，请避免重复安装。

Run this once and restart DSH Web. Skip this step if you already have an MCP server named `symposion`.

```sh
dsh plugin --profile web add github:asyuzual/Symposion#v0.4.1-rc.5
```

## 本地安装 · Local install

已经下载源码的话，也可以在解压后的会饮目录运行以下命令，然后重启 DSH Web。保留解压目录，DSH 可能会链接到它。

Alternatively, run the command below from the extracted package directory and restart DSH Web. Keep this directory in place. Local installs can link to it.

```sh
dsh plugin --profile web add "$PWD"
```

试着对 DSH 说

> 用会饮建个讨论，叫上 Claude 和 Codex，看看这个方案最容易在哪儿出错。先让我看邀请名单和工作目录，等我确认再发。

Try this in DSH

> Start a Symposion discussion. Ask Claude and Codex where this plan could fail. Show me the guests and workspace first, then wait for my approval.

插件里的邀请默认只预览，建讨论会写入本地记录。明确传入 `dry_run: false` 才会启动受邀客户端。实际调用可能将文件和提示词发给服务商并消耗额度。只在信任的目录使用。有其他 MCP 配置时，先检查是否已注册同名服务。

The plugin creates rooms locally. It previews invitations unless the caller explicitly passes `dry_run: false`. A live call can send workspace content to a provider and use quota. Use trusted workspaces and check for an existing server named `symposion` before installing. Other MCP hosts retain their [usual defaults](./USAGE.md#stdio-mcp).

## 卸载 · Uninstall

```sh
dsh plugin --profile web remove symposion
```

重启 DSH Web 即可。讨论记录保留在本地。Restart DSH Web. Local discussion records stay on disk.

[让 DSH 作为嘉宾回答 · Invite DSH as a guest](./ADAPTERS.md) · [DSH MCP 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.zh.md)
