# Contributing to Symposion

[简体中文](./CONTRIBUTING.zh-CN.md) · [Find an issue](https://github.com/asyuzual/Symposion/issues) · [Open an issue](https://github.com/asyuzual/Symposion/issues/new/choose)

**Discuss code changes with a maintainer before coding.** Join an existing issue if one fits. Reporting a problem or describing an experiment is already a contribution. You do not have to implement it.

## Choose an entry point

| Form | What helps |
|---|---|
| Bug | Small reproduction, expected and observed behavior, versions |
| Proposal | Who is blocked, trade-offs and what success looks like |
| Case | Synthetic inputs, a missed condition and an independent check |
| Adapter | Which side initiates, documented interface, permissions and billing |
| Code contribution | Current gap, scope, preserved behavior and verification |
| Documentation | Page, confusing step and suggested wording |
| Question | Goal and what you tried |

Forms classify by type and area. Select “unsure” if needed, or open a blank issue. Labels help triage. Approval comes from the maintainer's explicit comment.

Use synthetic data. Leave credentials, login files, private chats, raw logs and room contents out of public issues. For sensitive security reports, use [private reporting](https://github.com/asyuzual/Symposion/security/advisories/new) if enabled or contact a maintainer privately. Keep exploit details out of public threads.

## A code change from start to finish

1. Search for an existing issue. Share the problem, intended scope, preserved behavior and a check. For larger changes you can paste the [short proposal](./proposals/template.md) into the issue.
2. After discussion a maintainer posts `/ready` on its own. When the issue shows **ready**, post `/claim` as a separate comment. Wait for the bot's tracking comment to show your login. One person holds the claim at a time.
3. Fork and branch from main. Add an offline regression or behavior test. Post progress in comments. **Editing the issue title or body resets approval and the claim.** Revisit any scope change with the maintainer.
4. Open the PR from the claiming account. Write `Issue: #42` on its own line in the description, replacing 42 with the local issue number. Explain your change, checks and remaining gaps. Drafts stay claimed until ready for review. Add a separate `Closes #42` if you want GitHub to close the issue on merge.
5. If the bot reports a missing step, resolve it on the issue and edit the PR description or push an update to refresh. A human reviews the PR. To step away, post `/release` on the issue.

Small changes can skip the issue line when limited to the root README and CONTRIBUTING files in either language, CONTRIBUTORS, ADAPTERS, USAGE, ARCHITECTURE or RELEASE Markdown, ordinary Markdown directly under protocol, and data-only JSON examples under test/cases. Changes over 100 files, mixed changes, scripts, skills, configuration and workflows require discussion.

## Contribute a case without writing code

“Draft only” loses a constraint if a plan quotes just “Draft”. Copy an [example](./test/cases/quoted-list.json) and follow the [case guide](./test/cases/README.md), or use the Case issue form. If the desired outcome currently fails, keep the intended expectation and discuss the regression before changing code.

## Offline checks

From a trusted checkout with Node.js 22.13+ you can run the tests without installing packages, signing into clients or supplying keys. The bundled cross-language protocol check also needs Python 3.

```sh
npm run test:cases
npm run test:contributions
npm run test:adapters
node protocol/check.mjs
npm test
```

Start with a focused check and run the suite before submitting when possible. Use fixtures and temporary stores. Never put personal accounts, live provider calls or paid benchmarks in CI.

- For a new [guest](./ADAPTERS.md), try the external JSON interface first. For a provider adapter, supply offline success, failure and quota fixtures.
- For platforms calling Symposion, prefer [MCP](./protocol/MCP.md) or the CLI. Keep platform details in the integration layer.
- [Architecture](./ARCHITECTURE.md) · [Code map and invariants](./AGENTS.md) · [Maintainer operations](./.github/contributing/README.md) · [Credit](./CONTRIBUTORS.md)

Symposion uses the [MIT license](./LICENSE). Submit only material you can share. AI-assisted work is welcome. The submitter should understand the change, check its behavior and describe outstanding uncertainties.
