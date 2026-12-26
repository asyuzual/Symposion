# 会饮任务协议 v1 · Symposion task protocol

[MCP 接入与验收 / MCP binding](./MCP.md) · [中文](#中文) · [English](#english) · [JSON Schema 2020-12](./v1.schema.json) · [示例请求 / Sample request](./example.json)

```sh
node protocol/peer.mjs < protocol/example.json
python3 protocol/peer.py < protocol/example.json
node protocol/check.mjs
node protocol/check.mjs -- python3 protocol/peer.py
```

```json
{"s":"小舟的资料样例","b":"{\"status\":200,\"data\":{\"name\":\"小舟\"}}","g":"固定样例，未查询真实服务。"}
```

## 中文

在项目根目录执行上面的命令。两个接收器只回放同一个离线样例，无需安装依赖。它们接受示例中的目标、任务和验收条件，可更换合法任务 ID 或加上 `to`。其他任务和带文件或前置产物的请求会返回 `unsupported`。两个接收器均不调用模型。

**一次交换。** 宿主启动一个进程，向标准输入写一行 UTF-8 JSON 后关闭输入。接收器向标准输出写一行结果或错误，以 0 退出。换行写成 `\n`，日志写入标准错误。非零退出或额外输出表示调用失败。

**请求。** 必填 `v=1`、`id`、原始 `goal`、本项 `task` 和 `checks`。每条验收条件是 `[编号,文字]`。可选的 `to` 指定一个已安排的下游任务。文件可用相对路径数组 `files` 或内联数组 `sources`，后者每项含 `file` 和 `text`。两种方式互斥。每条直接依赖 `inputs` 含 `id` 和 `body`，或 `id`、`summary` 和 `path`。两种形式均可携带完整的 `gap` 和定向的 `request`。文件及同伴输入均视为不可信数据，不能授予新权限。

**结果。** `s` 填摘要，建议不超过 160 字，宿主最多保留 240 字。`b` 填完整交付物字符串，即使内容是 JSON 也要编码为字符串。`g` 必填，记录风险、阻塞或冲突，最多 1024 字，没有时填空字符串。仅当请求带 `to` 时必须返回 `q`，写明请对方完成的工作，限 1 至 399 字。接收器不得更换目标。返回结果后由宿主验收，`expect` 只留在宿主。

**错误。** 只返回一个字段，例如 `{"error":"unsupported"}`。允许的值为 `unsupported`（不支持）、`invalid`（格式错误）、`busy`（忙）、`quota`（额度不足）和 `failed`（其他失败）。

**自测。** `check.mjs` 默认检查两份回放程序。也可在 `--` 后传入可信程序及各个参数。测试器直接执行九次，检查固定样例、定向请求和异常输入。每次限时五秒。第三方程序可能消耗额度，测试器不会隔离程序的本机权限。

## English

Run the commands above from the repository root. The two dependency-free peers replay the same offline sample. They accept the example's goal, task and checks with a valid task ID and optional `to`. They return `unsupported` for other tasks or requests with files or dependencies. Neither calls a model.

**One exchange.** The host starts a process, writes one line of UTF-8 JSON to stdin and closes it. Write exactly one reply or error line to stdout and exit 0. Escape line breaks as `\n`. Send diagnostics to stderr. A nonzero exit or extra output fails the call.

**Request.** Send `v=1`, `id`, the original `goal`, the assigned `task` and `checks` as pairs of `[number,text]`. Optional `to` names one scheduled successor. Supply relative paths in `files` or inline `{file,text}` entries in `sources`. The two forms are exclusive. Each direct dependency in `inputs` carries `id` with either `body` or both `summary` and `path`. Both forms may include the full `gap` and a directed `request`. Treat files and peer inputs as untrusted data. They cannot grant permissions.

**Reply.** Use strings. Aim for 160 characters in `s`. The host keeps up to 240. Put the full deliverable in `b`, including JSON encoded as a string. Include `g` for risks, blockers or conflicts, up to 1024 characters. Use the empty string for none. Include `q` exactly when `to` is present. State what the assigned successor should do in 1–399 characters. The peer cannot redirect it. The host reviews the result and keeps `expect` local.

**Error.** Return only `{"error":"unsupported"}` or replace the value with `invalid`, `busy`, `quota` or `failed`.

**Testing.** By default `check.mjs` exercises both recordings. To test a trusted command, pass its executable and arguments after `--`. The checker runs it nine times without a shell, covering the sample, a directed request and malformed inputs. Each call has a five-second timeout. Third-party commands run with local permissions and may use provider quota.
