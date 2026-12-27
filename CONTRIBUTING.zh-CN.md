# 参与会饮

[English](./CONTRIBUTING.md) · [查找已有讨论](https://github.com/asyuzual/Symposion/issues) · [发起讨论](https://github.com/asyuzual/Symposion/issues/new/choose)

如果你想改代码，**先在 Issue 里和维护者聊一聊，等方向确认并认领后再开工**。可以直接加入已有讨论。只想报告问题、分享失败案例或提建议，也非常欢迎。不需要自己负责实现。

## 选一个入口

| 我想做什么 | 入口 | 带来什么最有帮助 |
|---|---|---|
| 报告异常 | Bug | 最短复现、预期、实际结果及版本 |
| 讨论新能力 | Proposal | 谁遇到了什么困难，怎么知道改动有用 |
| 分享一次遗漏或误判 | Case | 可公开的替代数据、预期和独立验收方法 |
| 接入工具或平台 | Adapter | 谁调用谁、公开接口、权限与费用边界 |
| 实现一个改动 | Code contribution | 现状、打算改什么、保留什么、怎么验证 |
| 改进文档 | Documentation | 链接、读不懂的一步和建议写法 |
| 请教用法 | Question | 你想完成的任务和已经尝试的方法 |

表单自动标注类型、领域和讨论状态。如果不确定选哪个领域，选“暂不确定”就行。空白 Issue 也可用。标签帮助找人，开工需要维护者明确确认。

**公开材料请先脱敏。** 用虚构数据代替真实客户信息。不要上传凭据、登录文件、私人聊天、原始调用日志或整个房间。涉及可能被利用的安全问题，请通过 [GitHub 私密报告入口](https://github.com/asyuzual/Symposion/security/advisories/new)（若已启用）或维护者的私下渠道联系，勿贴公开复现细节。

## 一次代码贡献怎么走

1. 搜索已有 Issue。已有同一问题时直接留言，讲清你准备怎么改、范围多大、用什么例子验收。大改动可把[简短提案](./proposals/template.md)贴进 Issue。
2. 和维护者谈妥后，等维护者单独发一条 `/ready`。看到 **ready** 再单独发 `/claim`。机器人会在同一条状态评论里记录认领人。确认是自己再开始，避免重复劳动。每个 Issue 同时只认领一人。
3. Fork 并从 main 建分支。保留旧行为的测试，再加入你的复现或新行为。任务范围变了，先回到 Issue 讨论。**修改标题或正文会让批准和认领失效**，普通进展请发评论。
4. 提交 PR，在正文单独写一行 `Issue: #42`，替换为本仓库实际编号。由认领人开 PR，正文说明改动、检查结果和没验证的部分。草稿仍是 claimed，正式 PR 才进入 review。关联行只用于核对讨论；希望合并时关闭 Issue 可另写 `Closes #42`。
5. 缺少讨论或关联时，机器人会说明下一步。补齐后编辑 PR 正文或推送更新即可重新检查。机器人不会替维护者批准合并。暂时没空时，发 `/release` 把位置留给别人。

**小改动可直接交 PR。** 仅修改根目录的 README、CONTRIBUTING（含中英文）、CONTRIBUTORS、ADAPTERS、USAGE、ARCHITECTURE、RELEASE 文档，protocol 下的普通 Markdown，或 test/cases 下的纯数据 JSON 时，可省略关联行。超过 100 个文件、混合改动、脚本、Skill、配置和工作流都需要先讨论。已有 Issue 则优先在原处协作。

## 不写代码也能贡献测试

例如原话是“生成草稿，不发布”，拆分时引用了“生成草稿”和“发布”。只漏掉一个“不”，意思就反了。复制 [这个 JSON](./test/cases/missing-negation.json)，换成你的最小样例。详见[案例说明](./test/cases/README.md)。不会用 Git 也可以直接提 Case Issue。新发现的失败先保留正确预期，和维护者讨论修复；不要为了测试变绿而改掉预期。

## 从源码离线验证

需要 Node.js 22.13+。克隆仓库后直接运行，无需安装依赖、登录模型或配置密钥。内置的跨语言协议检查另需 Python 3。

```sh
npm run test:cases
npm run test:contributions
npm run test:adapters
node protocol/check.mjs
npm test
```

先选与你改动相关的一条，提交前尽量跑全量测试。只运行你信任的代码。测试使用本地样例。不要在 CI 里运行真实模型或借用他人的订阅。

- [接入现有 Agent](./ADAPTERS.md)时，先看能否用外部 JSON 来宾解决，再考虑内置适配器。提交离线成功、失败、限额的样例。
- 让其他平台调用会饮，优先复用 [MCP](./protocol/MCP.md) 或 CLI，平台专用字段留在接入层。
- [架构](./ARCHITECTURE.md) · [代码入口与约束](./AGENTS.md) · [维护者操作](./.github/contributing/README.md) · [贡献署名](./CONTRIBUTORS.md)

会饮采用 [MIT](./LICENSE)。请只贡献自己有权分享的材料。可以用 AI 帮忙，提交者需要理解改动、检查结果，并能解释仍有哪些不确定性。
