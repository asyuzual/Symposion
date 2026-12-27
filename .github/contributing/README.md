# 维护者操作 · Contribution desk

## 首次启用 / Activation

1. 将本次变更审阅后合并到默认分支。确认仓库开启 Issues 和 Actions，允许使用固定版本的 actions/checkout 与 actions/setup-node。当前离线 CI 监听 PR 和推送到 main 的提交。
2. 在 Actions 里选择 **Contribution desk → Run workflow**，选择默认分支。只补缺失的标签，不改已有名称、颜色或其他标签。安装后建议先手动初始化一次，便于表单直接打标。每次处理也会按需补齐缺少的标签。
3. 默认允许 GitHub admin、maintain 角色发维护指令。若个人仓库还需指定有 write 权限的协作者，在仓库 Actions 变量 `CONTRIBUTION_MAINTAINERS` 中填 GitHub 登录名，以英文逗号分隔，不带 @。只有实际具备 write 权限的列名用户会额外获得维护指令权限。变量不给用户增加 GitHub 权限。
4. 用测试 Issue 走一遍下表。在 PR 上确认没有关联时有一条提醒，修正后机器人会更新原评论。检查普通贡献者无法 /ready，重复 /claim 不会抢走认领。
5. 维护者合并前仍须检查 Issue 中的当前状态、范围与测试。自动化给出提示，不自动合并、关 PR、强制分支保护或修改仓库设置。

Merge to the default branch, enable Issues and Actions, and run **Contribution desk** manually once to seed missing labels. Existing labels are preserved. Admin and maintain roles can approve. List additional write collaborators in the comma-separated repository variable `CONTRIBUTION_MAINTAINERS`. The desk is advisory. A human checks current scope, ownership and tests before merge.

## 在 Issue 单独发一条评论 / Standalone issue commands

| 命令 | 谁能用 | 作用 |
|---|---|---|
| `/ready` | 维护者 | 确认当前标题、正文及讨论范围。可以认领。已有认领不会被替换 |
| `/claim` | 任一普通用户 | 只有处于 ready 时才能认领。首个成功记录的认领生效。外部贡献者无需指派权限 |
| `/release` | 认领人或维护者 | 释放认领及审查关联，保留批准，回到 ready |
| `/discuss` | 维护者 | 撤回批准、认领和审查关联，继续讨论 |
| `/defer` | 维护者 | 暂停并释放认领，以后用 /ready 或 /discuss 恢复 |

Post each command alone on the issue. Maintainers can approve, return to discussion or defer. Anyone can claim a ready issue. A maintainer or claimant can release it. Editing a comment into a command does not execute it. Commands on PRs are ignored. Use a new comment to retry.

一条机器人状态评论记录批准来源、认领人及当前 PR。不要编辑或删除它。它不替代 GitHub 的 Assignees。机器人会重新核对批准人的权限与原始评论。修改或删除批准、认领评论会使对应记录失效。标题、正文变动和关闭 Issue 也会重置状态。修改标签不能授予批准。普通留言不会触发新派工。需要改变讨论范围时先发 `/discuss`。

One tracking comment records approval, claim and PR independently of GitHub assignees. Keep it intact. The desk rechecks the original comments and current approver permissions. Editing the issue title/body, closing the issue or withdrawing approval invalidates the old scope. Labels alone cannot grant approval.

## 自动化边界 / Automation boundaries

- 类型来自表单或标题前缀，领域来自下拉选项。空白 Issue 也可以直接讨论。类型与领域仅用于分流。状态由脚本维护。保留其他标签。
- 代码 PR 的描述应有且只有一行 `Issue: #42`。检查同一仓库的开放 Issue、维护者批准和认领人登录名。正式 PR 进入 review，转回草稿、解除关联或关闭 PR 回到 claimed。一个 Issue 同时只跟踪一个正式 PR。PR 评论显示上次检查的快照。Issue 状态变化后，编辑 PR 描述或推送一次即可刷新。
- [表单](../ISSUE_TEMPLATE)可能在新标签建立前跳过缺失的标签，故脚本还识别标题前缀。未匹配的故障可在 Actions 中查看。遇到中断，先读原讨论记录，再重新运行事件或发一条新指令。不要直接补状态标签代替批准。
- PR 事件先触发无写权限、无检出的 [PR signal](../workflows/pr-signal.yml)。默认分支通过 workflow_run 接收通知，重新查询仓库内的 PR 并核对来源仓库、分支和提交。不会加载 PR 代码、缓存或产物。Fork 首次运行可能需人工确认。若 PR 存在合并冲突，先解决冲突并重新推送，保证 pull_request 事件能触发。
- [元数据工作流](../workflows/contributions.yml)只读默认分支中的受信脚本，通过 REST 操作本仓库的标签与评论。禁止检出 PR 分支、运行提交者的脚本、下载其产物或共用缓存。权限为 contents 读、issues 写。只有受信任的 pr-comment 任务额外获得 pull-requests 写权限，用于维护 PR 提醒。GitHub.com [并发队列](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)串行处理，最多 100 个待执行事件。异常高峰后请核查状态。
- [离线 CI](../workflows/offline.yml)用独立的只读 runner 跑 PR 代码，不携带写令牌、模型密钥或订阅配置。新贡献者的 Fork 可能需要维护者先在 GitHub 审查并确认运行。普通工作流权限不能代替审阅。
- 维护者本地可从仓库根目录运行 `npm run test:contributions`。测试用内存模拟 GitHub，不会向仓库发评论。回退时先停用 Contribution desk，保留历史评论，手动核对讨论；离线测试可独立保留。

PR metadata is checked against one local open issue and its claimant. Drafts do not start review. Refresh the snapshot by editing the PR description or pushing a change. Keep privileged metadata processing on trusted default-branch code, entirely separate from read-only PR tests. Never run PR code or reuse its artifacts in the privileged workflow. Run `npm run test:contributions` for offline simulation. Disable the desk for manual fallback.
