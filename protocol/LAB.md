# 会饮的本地计算与投入核算

会饮保留一套用户确认过、可以在新数据上运行的计算方法。它适合结构稳定、结果可独立核验的工作。开放式判断仍交给主对话，不能把模型自己推导的答案直接当成验收依据。方法是受限 JSON 计算图，不接收脚本、命令或模型生成的可执行代码。

## 从一次解题到重复执行

使用紧凑 MCP 的 `symposion_work`，外层为 `{"op":"auto","args":{"goal":"汇总","workspace":"/project","lab":{...}}}`。全量模式用 `symposion_auto`。下面示例表示 lab 内层。也可将完整 args 写入文件后运行 `node bin/symposion.mjs lab request.json --home STORE`。输出的 calls 只计本次新发起的子模型调用。所有 lab 操作都在本地运行。

一次性计算使用 `op=compute`，给出 program，可附完整 expect。语法见 [计算图](COMPUTE.md)。按需向 symposion_work 传入 `{"op":"auto","field":"lab.program"}` 查询机器可读模式。缺失字段、危险路径、环和不精确整数会导致错误，无模型回退。

## 验证竞争方法

先确定用户原话、可验收的约束、独立真值和应拒绝的边界。若预期重复次数够多，再考虑通过 team 向允许的客户端同时征集方法。要求每位把独立的计算图 JSON 作为正文 b。无需重发数据或其他人的答案。保存结果 room_id 和 rev。未澄清的疑点须先处理。少量已知算子能直接表达的方法可由主机提供。

例如在项目目录中创建 `a/orders.json` 和 `b/orders.json`，内容分别为 `[2,3]` 和 `[8,4]`。

```json
{
  "op":"learn","name":"orders","check":"全部整数之和","files":["orders.json"],
  "candidates":[{"id":"exact","program":{"nodes":[
    {"id":"rows","op":"read","file":"orders.json"},
    {"id":"n","op":"sum","input":"rows"}
  ],"outputs":["n"]}}],
  "fixtures":[{"dir":"a","expect":{"n":5}},{"dir":"b","expect":{"n":12}}],
  "baseline":{"input":1500,"cached":800,"output":200}
}
```

- 也可用 `{"id":"one","room_id":"ROOM","task_id":"lead","rev":"RESULT_REV"}` 引用同一存储中的团队交付。程序的 read 仅可访问 files 明列的文件。拒绝含未知字段、运行失败或任一真值不符的方案。
- 支持 1–4 个候选、2–16 个相异样本目录，期望结果需要有变化。建议另留未参与选型的验收集。输出完全一致才能入选。按样本序列上平均重新计算的节点数从低到高排名，同分比较节点总数和 ID。节点数是工作量代理，不代表耗时或推理价格。
- 第一次只预览。核实来源、样本和胜者后，在同一请求加入 `"run":true,"rev":"预览返回的值"` 确认。改变数据、方法、预算记录或已有方法状态须重新预览。覆盖同名方法将重新起算，inspect 另列至多 32 个旧版本的成本摘要。
- 默认仅持久化数值和布尔中间值。显式 `cache_inputs:true` 会在本地保存包括输入内容在内的缓存，仅对可留存数据开启。使用独立可信的 STORE，状态按真实工作区和方法名隔离，限制本机文件权限。计算图中的常量、目标和验收描述也会保存，避免放入机密。摘要用于发现意外变更，本机存储应由用户保护。

## 不启动模型即可重用

```json
{"op":"run","name":"orders","dir":"current","rev":"已确认的版本摘要"}
```

同一工作区、目标和版本可以省略 check。若提供 check 则须完全一致。`dir` 是工作区下的数据目录。可附独立 `expect` 逐次核验。命令行可直接钉住版本，适用于已有构建脚本、定时器或快捷指令。

```sh
node bin/symposion.mjs replay orders --workspace /project --dir current --rev REV --home STORE --standalone
```

只有完全脱离模型时才使用 `--standalone`，表示本次主机和子客户端各消耗零模型 token。未指定费用的调用记为未知。带模型的工作流应走 lab.run 并提供实际计量。模型生成最终摘要后的费用可单独通过 meter 合并，不会被自动反填。

每次运行重新读取并校验输入。指纹由算子、参数和直接输入值摘要构成。源文件字节变化时重读对应输入，若投影或聚合的结果不变，下游仍能复用。一次针对整份文件的读取及校验无法省去。多文件请使用同一批次的稳定快照，多个读取之间没有跨文件事务。

返回 computed 表示算出了结果。只有完整 expect 匹配才返回 verified。每 4 次运行让所有合格方法独立冷算一次，额外工作单列 auditNodes。出现真值不符或审查分歧时暂停并隐藏该次结果，要求重新验收。审查一致无法证明真值。若提供独立真值，连续审查快照间变更的节点数将以滚动权重更新选型。竞争只发生在已验收的候选中。不会自行改写代码、放宽授权或启动训练。

## 成本总账

```json
{"op":"meter","host":{"input":10000,"cached":6000,"output":400},"rooms":["ids-of-distinct-child-rooms"]}
```

host 是当前工作量的已计输入、其中缓存输入及输出，或同一计数范围的 before 与 after。输入已经包含缓存。推理输出如果包含在输出中不再另加。不要重复传同一批用量。room 读取已发布子调用。缺主机计量、未发布尝试、坏记录或缺失的调用读数会令总数为 null，known 是已知小计。缓存缺失时 net 为 null。net 仅是扣除缓存输入的比较口径，无法换算账单。

命令行可以只读明确指定的本机 Codex JSONL 用量文件，不会在 MCP 中暴露任意会话路径。默认最新一轮，可传 `--turn ID`。优先采用该轮累计字段，兼容旧格式时使用任务前后的差值。只返回数字和截止时间。运行中的回执是截至当前的快照。其他客户端可以直接传 host。

```sh
node bin/symposion.mjs meter --session HOST.jsonl --peers ONE.jsonl,TWO.jsonl --rooms a,b --home STORE
```

`--peers` 仅用于与 rooms 不重叠的外部会话。每个文件最新一轮，宿主决定对应任务是否同一口径。不会自动发现会话，不能从没有上报用量的外部服务恢复计量。

```json
{"op":"quote","baseline":{"input":16000,"cached":6000,"output":1000},"host":{"input":25000,"cached":5000,"output":7000},"per_run":{"input":0,"cached":0,"output":0},"expected_runs":25}
```

quote 在投入前估算回报。baseline 为一次常规处理，host 与 rooms 构成总投入，per_run 是复用时仍需支付的主子用量。learn 也支持 host、rooms 和 baseline。通过 room 引用候选时，其整个房间计入一次，包括落选者。run 的 host 和 rooms 表示当次新增费用。相同房间不要在多次 run 重复报销。inspect 使用 name 和 check 查看当前方法、投入和回报。

摊到每次的费用为总投入除以复用次数，再加平均边际用量。目标比例乘以原基线若不高于边际成本，正投入无法摊到该比例。缺计量时不预测。估计只在质量相当、任务重复频率和开销假设成立时有意义。同一输入无需反复执行来制造节省。研发、维护、返工与样本准备若未传入，不在预测中。

[切片](SLICES.md) · [退出复审](REVIEW-POLICY.md) · [增量断言](INCREMENTAL.md)

用 `op=context` 管理[增量上下文与主对话预算](CONTEXT.md)。工作区和验收条件须保持一致。

`memory` 管理持久任务，`invest` 评估复用与投资。详见[跨客户端接班与预算](WORK-MEMORY.md)。
