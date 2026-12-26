# 会饮轻量 MCP 与增量审查

## 入口

`node bin/symposion.mjs mcp --compact` 以 stdio 发布三个工具。用 `setup --compact` 预览配置，`config-snippets --compact` 查看参数。全量模式省略 `--compact`，仍有 17 个具名工具。切换后让客户端重新连接。若宿主不能传递对象型参数，使用全量模式。安装器不给轻量入口自动批准。

| 工具 | op | 使用范围 |
| --- | --- | --- |
| symposion_work | auto、team、continue | 自动分配、并行任务、回收和验收 |
| symposion_room | doctor、list_rooms、create_room、join、read、post、pin、read_pin、claim、status、conclude、resume | 查看和协作，不启动模型 |
| symposion_invite | summon、blind_round | 传统邀请。默认为 dry_run，明确授权后才可传 false |

把原工具 `symposion_OP` 的完整参数对象放入 `args`。省略 `args` 只查帮助。调用 `symposion_work` 时还可单独查询字段。三个例子各自独立。

```json
{"op":"auto"}
```

```json
{"op":"auto","field":"allocate"}
```

```json
{"op":"auto","args":{"workspace":"/project","goal":"检查接口兼容性","task":"分别判定断言是否成立","check":"用同版本接口测试核对","files":["contract.txt"],"pool":["claude","codex"],"items":["支持空数组","保留重复值","支持空数组"]}}
```

## 增量验收

1. 只有各项相互独立、无先后关系、无上下文指代时才用 `items`。工作区、任务、目标、验收标准、文件内容与顺序、候选客户端及预算共同决定复用范围。任务和标准中避免写死题数。跨项推理改用原来的 `votes` 或任务图。可直接计算时优先用 `local` 或 [allocate](ALLOCATION.md)。
2. 文本列表允许 1 至 128 项，单项最多 2048 个 UTF-16 单元，整个 JSON 数组不超过 64 KiB。实际发送还受提示预算约束。相同文本只发一次。上例预览的 `items.sent` 为 `[1,2]`。所有批次位置从 1 开始。只对待处理的不同断言计算派工和复核需求。
3. 核对预览后，以 `{"op":"continue","args":{"room_id":"ROOM","rev":"PREVIEW_REV","run":true,"wait_ms":0}}` 启动。若返回 running，用返回的房间号读进度。等待超时不重启。原始回复只含实际发出的断言，`decision.verdicts`、争议和未决项已还原到请求的完整顺序。
4. 根据独立测试提交验收，使用**结果**的 rev。下面假设观察结果为支持空数组、重复值被合并。验收覆盖原顺序的全部位置。省略 truth 不会产生可复用标签。意见一致不能代替测试。主对话负责确认证据真实、检查覆盖原意。

```json
{"op":"continue","args":{"room_id":"ROOM","rev":"RESULT_REV","run":true,"proof":[{"n":1,"result":"pass","method":"接口回归测试","evidence":"空数组通过，两个相同输入合并为一个。","truth":[true,false,true]}]}}
```

5. 保留相同约束，可以再发全部文本，也可以用 `base` 引用已经验收的批次。整数表示该批次原始位置，字符串一律是断言正文。下例仅第 2 项需要处理。已验收的旧断言、答案和回执不会随新题发送给客户端。

```json
{"op":"auto","args":{"workspace":"/project","goal":"检查接口兼容性","task":"分别判定断言是否成立","check":"用同版本接口测试核对","files":["contract.txt"],"pool":["claude","codex"],"base":{"room_id":"ROOM","rev":"RESULT_REV"},"items":[2,"保留输入顺序",1]}}
```

全部命中时立即返回 `mode:"reuse_items"`、`calls:0`、`verdicts` 和证据来源。不会新建房间，下一次仍引用有验收回执的批次。`items.reused` 统计由历史覆盖的位置数，同批内重复只算一次派工。

## 失效与复核

- 只检查同工作区最近 96 个交接房间。核对计划摘要、结果版本、主对话验收与原始证据时间，期限为 24 小时。复用不会延长原证据寿命。有冲突、更正或未通过的同范围判断会阻止对应原始派工项的复用。增量计划在首次启动前再次检查来源。
- 时间敏感、高风险或 `fresh:true` 的请求要求提供完整文本。引用失效、越界或来源不同也要求补齐文本。重要任务主动设置 `high_risk:true`。未声明的外部变化需要主动使用 fresh。新的独立验收可以用于将来的普通任务。
- 投票、证据与用量分别计数。被选中的协作者只对其实际处理的条目计分。若投票有争议、无效或存在疑点，用具体证据说明处理经过，或保留未决。请勿把旧答案写入共享任务或附件。
- [调度与时限](ADAPTIVE.md) · [完整模式](MCP.md) · [跨厂商 v1](README.md)
