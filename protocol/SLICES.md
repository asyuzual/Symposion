# 按行取证 · Source slices

在 [`symposion_auto`](ADAPTIVE.md) 里用 `files` 列出获准阅读的全部文件，再用 `slices` 指定关键行。省略 `slices` 时沿用原有的整文件内联规则。以下请求预览一个接口核查，主机只扫描列出的三个文件。

```json
{
  "workspace": "/project",
  "goal": "核对订单接口和现有调用是否兼容",
  "task": "根据给定声明、调用和测试指出不兼容之处，并引用原始行号。",
  "check": "逐个核对必需字段和返回类型。证据不足时在 g 中说明。",
  "pool": ["codex", "claude"],
  "files": ["src/order.ts", "src/cart.ts", "test/cart.ts"],
  "slices": [{"file": "src/order.ts", "from": 12, "to": 18}]
}
```

1. 范围按原始行号从 1 开始，包含两端。换行符支持 LF、CRLF 和 CR。文件末尾的换行符不另算一行。每项只含 `file`、`from`、`to`，文件名须与 `files` 中一项完全相同。
2. 主机在所选行首查找具名声明，在其余已列文件中匹配相同的完整标识符，并附带每个匹配行的前后各一行。重叠或相邻片段合并，每行只发送一次。只补读一层，不追踪导入、路径或补读片段中的新声明。若要检查同一文件的调用、别名或更长的多行调用，请显式追加范围。
3. 预览的 `slices.ranges` 列出将发送的实际行段，`references` 统计匹配行数。v1 仍用 `sources` 中的 `{file,text}`，片段带有说明和原始行号，例如 `12|export interface Order {`。没有匹配且没有被显式选中的文件不会传给客户端。
4. `status` 始终为 `partial`。词法匹配可能包含注释、字符串或同名符号，也可能漏掉别名和动态调用。请检查行段能否支持验收。证据不足时补充声明文件或扩大范围后重新预览。客户端会收到禁止自行打开路径、将缺口写入 `g` 的指示。外部客户端的权限仍由运行环境控制。

| `slices.reason` | 含义 |
| --- | --- |
| `no-declarations` | 在指定行没有识别到具名声明 |
| `no-other-files` | 只列出了一个文件 |
| `no-references` | 其他文件中没有匹配行 |
| `unmatched-declarations` | 只有部分声明找到了匹配 |
| `lexical-only` | 每个识别出的名称都找到了文本匹配，仍需核对语义 |

## Limits and verification

- Use 1–24 ranges and 1–12 workspace-relative regular UTF-8 text files totaling at most 1 MiB. Symlinks, binary data, private key blocks and redactions that would change line numbering are rejected. The host redacts known secrets before selecting text.
- Supported declaration prefixes include `function`, `class`, `interface`, `type`, `enum`, `const`, `let`, `var`, `def`, `fn`, `func`, `struct` and `trait`. The scan recognizes one leading declaration per line. Supply explicit ranges for syntax outside this subset.
- More than 64 matching lines or more than 16 KiB of excerpt text fails the preview. The final prompt must also fit its own budget. No range gets silently truncated. `inputBytes` counts local file bytes and `sentBytes` counts UTF-8 bytes of the numbered, redacted source texts including their headers. JSON escaping, task instructions and peer handoffs add bytes. These measurements do not represent billed tokens.
- The plan stores normalized requested ranges and fingerprints covering the exact excerpts and every declared file, including omitted lines. Changing the ranges or any file invalidates reuse, including item-level reuse. Launch and resume verify the reviewed snapshot. The plan and attempt log omit source text. A client's own answer can still quote it.
