# 贡献一个反例 · Share a small case

不会用 Git？直接[开一个 Case Issue](https://github.com/asyuzual/Symposion/issues/new?template=03-case.yml)。用自造的两三行材料说明你原本希望发生什么、实际发生了什么、别人如何复核。请勿上传真实会话、账号、密钥或私人数据。

No Git experience needed. Use the [Case form](https://github.com/asyuzual/Symposion/issues/new?template=03-case.yml) with synthetic data, expected and actual outcomes and a way to verify the difference.

## One file, one check · 一个文件，一次核对

这里接收一种可直接跑的案例，检查任务拆分后，引用片段有没有覆盖原话。对语义判断、模型质量、调度表现等更开放的问题，请提 Case Issue。这个测试不会调用模型，也不判断一句话本身是否正确。

These files exercise literal coverage in the real [spec validator](../../src/spec.mjs). Use an issue for open-ended judgment, scheduling or model quality. No model runs.

```json
{
  "goal": "Prepare a draft. Do not publish.",
  "quotes": ["Prepare a draft.", "Do", "publish."],
  "expected": "missing",
  "why": "The omitted word 'not' reverses the request."
}
```

1. 在本目录新增一个小写短名文件，如 `lost-not.json`。文件名用小写字母、数字和短横线，主体最多 64 字符，UTF-8 JSON 最多 16 KiB。不要添加代码、命令或路径字段。
2. `goal` 是原话，`quotes` 是 1–24 段互不重复的引用，`why` 用一句话解释为何会通过或被拦下。`expected` 选下表中的一个值。
3. 在仓库根目录运行 `npm run test:cases`。如果发现真正的回归，先提 Issue，保留能复现它的正确预期。只改案例可以直接提 PR。

Use a lowercase slug like `lost-not.json` (up to 64 lowercase letters, digits or hyphens before the extension), UTF-8 and at most 16 KiB. Supply the four fields above with 1–24 distinct quotes. Run `npm run test:cases` at the repository root. If the correct expectation fails, report the regression and keep the expectation intact. Data-only PRs are welcome.

| expected | 含义 / Meaning |
|---|---|
| covered | 引文已覆盖原文，可忽略规则允许的分隔符。 / All required text is covered. |
| missing | 引文均可找到，仍有文字缺失。 / All quotes exist but required text is missing. |
| not_found | 至少一个引文不在原文里。 / At least one quote is not an exact substring. |

例子 / Examples · [漏掉否定词](./missing-negation.json) · [Covered list](./quoted-list.json)
