# 声明式增量计算

用一张有向无环图描述可复算的数据处理步骤。计算核心只读取工作区中的 JSON 文件，不执行脚本、不联网、不启动模型。调用方选择工作区、决定是否保留缓存，并负责独立核验程序是否覆盖目标。

## 两份文件的例子

将下面两段 JSON 分别保存为工作区中的 `orders.json` 和 `policy.json`。

```json
{"orders":[{"id":"a","state":"paid","cents":250},{"id":"b","state":"open","cents":100},{"id":"c","state":"paid","cents":-20}]}
```

```json
{"limit":300}
```

下面的程序统计已付款金额，核查订单号唯一性，并判断金额是否在上限内。金额使用整数分。

```json
{
  "nodes": [
    {"id":"orders","op":"read","file":"orders.json","pointer":"/orders"},
    {"id":"paid","op":"filter","input":"orders","field":"/state","equals":"paid"},
    {"id":"amounts","op":"project","input":"paid","field":"/cents"},
    {"id":"total","op":"sum","input":"amounts"},
    {"id":"unique","op":"unique","input":"paid","field":"/id"},
    {"id":"cap","op":"read","file":"policy.json","pointer":"/limit"},
    {"id":"fits","op":"lte","left":"total","right":"cap"},
    {"id":"ok","op":"and","left":"unique","right":"fits"}
  ],
  "outputs":["total","ok"]
}
```

使用 Node.js 导入核心。下例中 `workspace` 指向上述文件所在目录，`program` 为解析后的程序对象。

```js
import { compute } from "./src/compute.mjs";

const first = compute(workspace, program);
console.log(first.outputs); // { total: 230, ok: true }
const next = compute(workspace, program, first.cache);
console.log(next.computed); // [] if unchanged
```

只将未支付的订单金额改为 120 时，`orders` 和 `paid` 需要重算。筛选结果仍相同，后续节点直接复用。只把政策上限改成 200 时，重算 `cap`、`fits`、`ok`，得到 `{"total":230,"ok":false}`。

## 节点和类型

每个节点必须有唯一的 `id` 及 `op`，其他字段按表提供，禁止多余字段。ID 匹配 `[A-Za-z][A-Za-z0-9_-]{0,63}`。依赖用 ID 引用，可前向引用。所有节点按依赖顺序求值，包括未列为输出的节点和条件的两个分支。遇到未知引用、环、类型错误或缺失数据，整次调用抛错。没有部分结果。

| op | 其他字段 | 语义 |
| --- | --- | --- |
| read | file，可选 pointer | 在相对路径的文件中选值，默认取根 |
| const | value | 字符串、布尔值、有限数或 null |
| filter | input、field、equals | 逐项按标量严格相等筛选，保留原行和顺序 |
| project | input、field | 按原顺序取每行对应值 |
| count | input | 数组长度 |
| sum、min、max | input，可选 field | 安全整数聚合。空数组的和为 0，最小值和最大值无定义 |
| unique、distinct | input，可选 field | 比较标量键。前者返回是否全唯一，后者按首次出现顺序返回去重后的键 |
| eq、ne | left、right | 标量相等或不等，区分数字、字符串、布尔值和 null |
| lt、lte、gt、gte | left、right | 安全整数的大小比较 |
| add、sub、mul、div | left、right | 安全整数运算。除法要求非零除数及整除 |
| and、or | left、right | 两个布尔值的与、或 |
| not | input | 布尔取反 |
| if | test、then、else | test 必须为布尔值，选择对应节点的值 |

`pointer` 和 `field` 使用 JSON Pointer，长度上限 1024 个 UTF-16 单元。`""` 表示文件根或数组元素本身。省略可选的 `field` 等同于 `""`。用 `~1` 表示斜线，`~0` 表示波浪号。数组下标从零开始，不能包含多余前导零。缺失值会报错，显式 `null` 可以参与相等和唯一性判断。任何中间整数都不得超过 JavaScript 安全整数范围。

## 复算和缓存边界

- `outputs` 为所选节点的值，`values` 含所有节点的值。用同一程序分别读取两个工作区下的同名文件时，可直接按 ID 对照。独立盲测时省略第三个参数，把测试输入与期望值留在验证方。
- `computed`、`reused` 按执行顺序列出重算、复用的 ID。`sources` 将文件名映射为原始字节的 SHA-256。每次调用都为每个文件名取一次快照，检查真实路径、常规文件、大小和读取期间的稳定性。各文件分别读取，不保证跨文件原子性。
- `cache` 是调用方持有的 JSON 对象。按节点 ID 查找后，校验版本、操作、参数和有序直接输入值的摘要。读节点用文件字节摘要判定。文件排版变化也会重做对应读取。对象键顺序和负零已规范化，未变的值会阻止无关重算。损坏条目按未命中处理。
- 校验和只能发现意外损坏。仅复用自己保存的可信缓存，勿接受外部请求提交的缓存。缓存和 `values` 可能包含整份输入。按源文件的权限保护，避免写入聊天记录或发送给模型。内置敏感格式检测无法识别所有机密。
- 程序和输出各限 64 KiB，按紧凑 JSON 的 UTF-8 字节计。节点及不重复的输出 ID 各为 1 至 64 个。最多 8 个文件，每个至多 1 MiB。单节点值最多 1 MiB，合计最多 4 MiB。数组上限 65,536 项，文件从根起最多向下 64 层。
- 输入文件须为 UTF-8 JSON，键不可重复。拒绝不安全整数、解析后十进制值变化的数字、无效 Unicode、已识别的密钥模式和 `__proto__`、`constructor`、`prototype` 键。调用方传入的是已解析的程序对象，若程序源自文本，应在解析时检查重名键和数字精度。

在仓库根目录运行 `node --test test/compute.test.mjs test/local-checks.test.mjs` 可离线复核。
