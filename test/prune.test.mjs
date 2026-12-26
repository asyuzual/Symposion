import assert from "node:assert/strict";
import test from "node:test";
import { prune } from "../src/prune.mjs";

const blocks = [
  { id: "r1", kind: "rule", needs: ["a1"], value: "预算上限" },
  { id: "p1", kind: "pending", value: "待确认" },
  { id: "f1", kind: "failure", value: "方案失败" },
  { id: "c1", kind: "correction", needs: ["old"], value: "以新值为准" },
  { id: "old", kind: "archive", value: "旧值" },
  { id: "a1", kind: "archive", value: "预算来源" },
  { id: "a2", kind: "archive", tags: ["cache"], value: "历史记录" },
  { id: "t1", kind: "task", tags: ["剪枝"], needs: ["e1"], value: "自动裁剪上下文" },
  { id: "t2", kind: "task", tags: ["cache"], value: "缓存写入只保留最新记录" },
  { id: "t3", kind: "task", tags: ["handoff"], value: "incremental snapshot" },
  { id: "e1", kind: "evidence", value: "裁剪记录" },
  { id: "e2", kind: "evidence", tags: ["bench"], value: "timings" },
];
const nonArchive = ["a1", "c1", "e1", "e2", "f1", "old", "p1", "r1", "t1", "t2", "t3"];

test("Chinese tag keeps its task, mandatory nodes and transitive needs", () => {
  assert.deepEqual(prune(blocks, "修复剪枝"), {
    keep: ["a1", "c1", "e1", "f1", "old", "p1", "r1", "t1"],
    hidden: ["a2", "e2", "t2", "t3"],
  });
});

test("Chinese value text selects a task without a tag mention", () => {
  const { keep, hidden } = prune(blocks, "缓存写入有问题");
  assert.ok(keep.includes("t2"));
  assert.ok(hidden.includes("t1") && hidden.includes("t3"));
});

test("corrections and what they correct survive an unrelated ask", () => {
  const { keep } = prune(blocks, "cache");
  assert.ok(keep.includes("c1") && keep.includes("old"));
});

test("English matches respect word boundaries", () => {
  const nodes = [
    { id: "T1", kind: "task", value: "alpha" },
    { id: "T10", kind: "task", value: "beta" },
    { id: "X", kind: "task", tags: ["art"], value: "gamma" },
  ];
  assert.deepEqual(prune(nodes, "start T10"), { keep: ["T10"], hidden: ["T1", "X"] });
});

test("tied tasks are all kept", () => {
  const nodes = [
    { id: "A", kind: "task", value: "incremental snapshot writer" },
    { id: "B", kind: "task", value: "incremental snapshot reader" },
    { id: "C", kind: "task", value: "validation" },
  ];
  assert.deepEqual(prune(nodes, "incremental snapshots"), { keep: ["A", "B"], hidden: ["C"] });
});

test("vague, weak or broad asks fail open but leave archives hidden", () => {
  for (const ask of ["", "继续", "snapshot", "cache, then everything else"]) {
    assert.deepEqual(prune(blocks, ask), { keep: nonArchive, hidden: ["a2"] }, ask);
  }
});

test("evidence matches by tag or ID; archives only by ID", () => {
  const byTag = prune(blocks, "cache bench");
  assert.ok(byTag.keep.includes("e2"));
  assert.ok(byTag.hidden.includes("a2") && byTag.hidden.includes("e1"));
  const byId = prune(blocks, "cache e1 a2");
  assert.ok(byId.keep.includes("e1") && byId.keep.includes("a2"));
});

test("all keeps everything; input order does not matter", () => {
  assert.deepEqual(prune(blocks, "cache", true), {
    keep: blocks.map((b) => b.id).sort(),
    hidden: [],
  });
  assert.deepEqual(prune([...blocks].reverse(), "cache"), prune(blocks, "cache"));
});

test("missing dependencies and cycles throw, even in hidden nodes", () => {
  const add = (...nodes) => [...blocks, ...nodes];
  const missing = { id: "z", kind: "archive", needs: ["nope"], value: "" };
  const x = { id: "x", kind: "archive", needs: ["y"], value: "" };
  const y = { id: "y", kind: "archive", needs: ["x"], value: "" };
  assert.throws(() => prune(add(missing), "cache"), /Missing dependency/);
  assert.throws(() => prune(add(x, y), "cache"), /cycle/);
  assert.throws(() => prune(add(x, y), "cache", true), /cycle/);
});

test("unchanged constraints and conversational phrases preserve task focus in either language", () => {
  for (const ask of [
    "For cache, retain other settings and fields.",
    "In other words, work on cache. Keep all other requirements.",
    "On the other hand, leave everything else unchanged. Fix cache.",
    "处理 cache，其他规则不变。",
    "修改 cache，保持其它要求和字段。",
    "完善 cache，其余全部照旧。",
  ]) assert.deepEqual(prune(blocks, ask), prune(blocks, "cache"), ask);
  assert.deepEqual(prune(blocks, "cache, keep other rules and verify bench"), prune(blocks, "cache bench"));
});

test("separate requests for additional tasks still broaden the selection", () => {
  for (const ask of [
    "Change cache and complete the other tasks. Keep other requirements.",
    "Keep all other tasks up to date after fixing cache.",
    "调整 cache，其他要求不变，再审核所有任务。",
    "修改 cache，之后还要处理其他任务。",
  ]) assert.deepEqual(prune(blocks, ask), { keep: nonArchive, hidden: ["a2"] }, ask);
});

test("a confident Han match cannot hide another explicit label composed of filtered words", () => {
  const nodes = [
    { id: "A", kind: "task", value: "代码检查", needs: ["fixture"] },
    { id: "B", kind: "task", value: "缓存写入" },
    { id: "C", kind: "task", value: "剪枝" },
    { id: "fixture", kind: "evidence", value: "失败用例" },
  ];
  assert.deepEqual(prune(nodes, "缓存写入和代码检查").keep, ["A", "B", "fixture"]);
  assert.deepEqual(prune(nodes, "修复剪枝").keep, ["C"]);
  assert.deepEqual(prune(nodes, "代码检查").hidden, []);
});
