const ALWAYS = new Set(["rule", "pending", "failure", "correction"]);
const WORD = /[\p{Script=Latin}\p{N}_]/u;
const TOKENS = /[\p{Script=Latin}\p{N}]+/gu;
const HAN = /\p{Script=Han}+/gu;
// Asks that reach beyond the tasks they name: do not narrow.
const BROAD = /\b(?:everything|all tasks|others?|the rest|except|instead)\b|全部|所有任务|其他|其它|另外|除了|整体/;
// Requests to preserve an existing constraint do not expand the task scope.
// Mask only the qualifying phrase. A second, genuine broad request still wins,
// and explicit block IDs and tags are always checked against the original text.
const SAME_EN = /\b(?:(?:keep|retain|preserve)\s+(?:all\s+)?other\s+(?:rules?|constraints?|requirements?|settings?|parameters?|fields?|keys?|formats?|limits?|criteria|conditions?)|(?:keep|leave)\s+(?:everything else|the rest)\s+(?:unchanged|as is|intact)|in other words|on the other hand)\b/g;
const SAME_ZH = /(?:保持|保留|沿用|维持)(?:其他|其它|其余)(?:规则|条件|要求|约束|设置|参数|字段|格式|限制|标准)|(?:其他|其它|其余)(?:规则|条件|要求|约束|设置|参数|字段|格式|限制|标准)?(?:都|均|全部)?(?:不变|不动|照旧|保持原样)/g;
// Words too generic to identify a task.
const GENERIC = /继续|实现|完成|修复|修改|检查|处理|开始|需要|任务|代码|这个|那个|一下|帮我|我们|可以|的|了|请|把/g;
const STOP = new Set(
  ("the and for with from into that this then than are was were has have had not but you your our its it is in on " +
    "of to at by or as be do we me my an if so no can will should would could please fix add update make use " +
    "implement change check continue finish start run task work code next now new").split(" "),
);

const norm = (text) => text.normalize("NFKC").toLowerCase();

// Literal search; Latin/digit edges must fall on word boundaries.
function mentions(text, phrase) {
  const p = norm(phrase).trim();
  if (!p) return false;
  const head = WORD.test(p[0]);
  const tail = WORD.test(p.at(-1));
  for (let i = text.indexOf(p); i >= 0; i = text.indexOf(p, i + 1)) {
    const before = text[i - 1];
    const after = text[i + p.length];
    if (head && before && WORD.test(before)) continue;
    if (tail && after && WORD.test(after)) continue;
    return true;
  }
  return false;
}

// Latin words (naive plural folding) plus Han bigrams.
function terms(text) {
  const out = new Set();
  for (const word of text.match(TOKENS) ?? []) {
    const stem = word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
    if (word.length > 1 && !STOP.has(word) && !STOP.has(stem)) out.add(stem);
  }
  for (const run of text.replace(GENERIC, " ").match(HAN) ?? []) {
    const chars = Array.from(run);
    for (let i = 1; i < chars.length; i++) out.add(chars[i - 1] + chars[i]);
  }
  return out;
}

// Kahn's algorithm: iterative, and covers nodes that would be hidden.
function assertDag(blocks, byId) {
  const waiting = new Map();
  const dependents = new Map(blocks.map((b) => [b.id, []]));
  for (const { id, needs = [] } of blocks) {
    waiting.set(id, needs.length);
    for (const need of needs) {
      if (!byId.has(need)) throw new Error(`Missing dependency: ${id} -> ${need}`);
      dependents.get(need).push(id);
    }
  }
  const ready = blocks.filter((b) => waiting.get(b.id) === 0).map((b) => b.id);
  let done = 0;
  while (ready.length) {
    done++;
    for (const id of dependents.get(ready.pop())) {
      const left = waiting.get(id) - 1;
      waiting.set(id, left);
      if (left === 0) ready.push(id);
    }
  }
  if (done !== blocks.length) throw new Error("Dependency cycle");
}

// Returns relevant task IDs, or null when the ask is too ambiguous to narrow.
function matchTasks(blocks, text) {
  const scope = text.replace(SAME_EN, " ").replace(SAME_ZH, " ");
  if (BROAD.test(scope)) return null;
  const wanted = terms(scope);
  const matched = new Set();
  let confident = false;
  for (const { id, kind, tags = [], value } of blocks) {
    if (kind !== "task") continue;
    // A complete Han task label can be shorter than two bigrams, or be
    // composed entirely of filtered words. Keep literal matches alongside
    // other tasks. A generic label on its own cannot narrow the view.
    const label = norm(value).trim();
    const literal = /^\p{Script=Han}{2,}$/u.test(label) && scope.includes(label);
    const named = [id, ...tags].some((p) => mentions(text, p)) ||
      (literal && label.replace(GENERIC, "").length >= 2);
    let hits = 0;
    for (const term of terms(norm([id, ...tags, value].join("\n")))) {
      if (wanted.has(term)) hits++;
    }
    if (literal || named || hits) matched.add(id);
    if (named || hits >= 2) confident = true;
  }
  return confident ? matched : null;
}

export function prune(blocks, ask, all = false) {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  assertDag(blocks, byId);

  const text = norm(ask);
  const tasks = all ? null : matchTasks(blocks, text);
  const isRoot = ({ id, kind, tags = [] }) => {
    if (all || ALWAYS.has(kind)) return true;
    if (kind === "archive") return mentions(text, id);
    if (!tasks) return true; // fail open
    if (kind === "task") return tasks.has(id);
    return [id, ...tags].some((p) => mentions(text, p));
  };

  const stack = blocks.filter(isRoot).map((b) => b.id);
  const keep = new Set(stack);
  while (stack.length) {
    for (const need of byId.get(stack.pop()).needs ?? []) {
      if (keep.has(need)) continue;
      keep.add(need);
      stack.push(need);
    }
  }
  return {
    keep: [...keep].sort(),
    hidden: blocks.map((b) => b.id).filter((id) => !keep.has(id)).sort(),
  };
}
