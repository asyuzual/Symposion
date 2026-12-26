#!/usr/bin/env node
// Offline recording. Never read a path supplied in a request.
import { readFileSync } from "node:fs";

const sample = JSON.parse(readFileSync(new URL("./example.json", import.meta.url)));
const keys = ["v", "id", "goal", "task", "checks", "to", "files", "sources", "inputs"];
const text = x => typeof x === "string" && x.trim().length > 0;
const id = x => text(x) && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(x) && !x.endsWith(".");
const check = x => Array.isArray(x) && x.length === 2 && Number.isInteger(x[0]) &&
  x[0] >= 1 && x[0] <= 24 && text(x[1]) && !x[1].includes("\0") && Array.from(x[1]).length <= 320;

function replay(f) {
  if (!Number.isInteger(f?.v)) return { error: "invalid" };
  if (f.v !== 1) return { error: "unsupported" };
  if (Object.keys(f).some(k => !keys.includes(k)) || !id(f.id) || !text(f.goal) || !text(f.task) ||
      ("to" in f && (!id(f.to) || f.to === f.id)) || ("sources" in f && "files" in f) ||
      !Array.isArray(f.checks) || !f.checks.length || f.checks.length > 24 || !f.checks.every(check))
    return { error: "invalid" };

  if (f.goal !== sample.goal || f.task !== sample.task || JSON.stringify(f.checks) !== JSON.stringify(sample.checks) ||
      "files" in f || "sources" in f || "inputs" in f) return { error: "unsupported" };
  const result = {
    s: "小舟的资料样例",
    b: JSON.stringify({ status: 200, data: { name: "小舟" } }),
    g: "固定样例，未查询真实服务。",
  };
  if (f.to) result.q = "请核对状态码和姓名。";
  return result;
}

let reply = { error: "invalid" };
try {
  const line = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(0)).replace(/\r?\n$/, "");
  if (!/[\r\n]/.test(line)) reply = replay(JSON.parse(line));
} catch { /* Keep invalid input out of diagnostics. */ }
console.log(JSON.stringify(reply));
