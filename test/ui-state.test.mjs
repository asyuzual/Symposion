import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/salon.js", import.meta.url), "utf8");

// Exercise the actual event handlers. Only the clock, DOM and network are fake.
function salon(room = {}) {
  const elements = new Map(), timers = new Set(), posts = [], reads = [], alerts = [];
  let now = 0;
  function get(id) {
    if (!elements.has(id)) elements.set(id, {
      style: {}, dataset: {}, hidden: true, value: "", focus() {}, setAttribute() {},
      classList: { add() {}, remove() {}, toggle() {} }, querySelectorAll: () => [],
      addEventListener(type, fn) { this[type] = () => fn({ preventDefault() {} }); },
    });
    return elements.get(id);
  }
  const document = { documentElement: { dataset: {} }, getElementById: get,
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };
  async function fetch(path, opts) {
    if (opts.method === "POST" && path !== "/api/models") {
      const { promise, resolve } = Promise.withResolvers();
      posts.push({ path, body: JSON.parse(opts.body), resolve });
      const data = await promise;
      return { ok: !data.error, json: async () => data };
    }
    reads.push(path);
    const id = path.split("/").at(-1);
    return { ok: true, json: async () => ({ room: { id, goal: id, ...room }, messages: [] }) };
  }
  const run = new Function("document", "fetch", "EventSource", "matchMedia", "alert", "Date",
    "setInterval", "clearInterval", source + "\nreturn {openBanquet, showWelcome, state};");
  const app = run(document, fetch, class { addEventListener() {} }, () => ({ matches: false }),
    message => alerts.push(message), { now: () => now },
    fn => { timers.add(fn); return fn; }, fn => timers.delete(fn));
  function invite(runtime) {
    get("invRuntime").value = runtime;
    get("btnInviteModal").click();
    get("invInstruction").value = "same question";
    return get("btnConfirmInvite").click();
  }
  function tick(seconds) {
    now += seconds * 1000;
    for (const fn of timers) fn();
  }
  return { ...app, get, timers, posts, reads, alerts, invite, tick };
}

test("invitations have independent clocks and completions, even with identical drafts", async () => {
  const { openBanquet, get, timers, tick, invite, posts } = salon();
  const activity = () => get("thinkingArea").innerHTML;
  await openBanquet("one");
  const first = invite("codex");
  tick(9);
  const second = invite("claude");
  tick(2);
  assert.match(activity(), /@Codex.*11s.*@Claude.*2s/);
  assert.equal(timers.size, 1);
  posts[0].resolve({});
  await first;
  assert.doesNotMatch(activity(), /@Codex/);
  assert.match(activity(), /@Claude.*2s/);
  assert.equal(get("invInstruction").value, "same question");
  await openBanquet("two");
  assert.equal(activity(), "");
  assert.equal(timers.size, 0);
  tick(10);
  await openBanquet("one");
  assert.match(activity(), /@Claude.*12s/);
  await openBanquet("two");
  const third = invite("codex");
  const before = get("folioGoal").textContent;
  posts[1].resolve({});
  await second;
  assert.equal(get("folioGoal").textContent, before);
  assert.equal(get("invInstruction").value, "same question");
  assert.match(activity(), /@Codex/);
  posts[2].resolve({});
  await third;
  assert.equal(get("invInstruction").value, "");
  assert.equal(activity(), "");
  assert.equal(timers.size, 0);
});

test("home hides blind activity and another room never receives its errors or refresh", async () => {
  const { openBanquet, showWelcome, get, posts, alerts, reads, timers } = salon();
  await openBanquet("one");
  get("btnRunBlind").click();
  get("blindChoices").querySelectorAll = () => [{ value: "codex" }, { value: "claude" }];
  get("blindChoices").change();
  const pending = get("btnConfirmBlind").click();
  assert.match(get("thinkingArea").innerHTML, /@Codex.*@Claude/);
  assert.equal(posts[0].path, "/api/rooms/one/blind");
  showWelcome();
  assert.equal(get("thinkingArea").innerHTML, "");
  assert.equal(timers.size, 0);
  await openBanquet("two");
  const count = reads.length;
  posts[0].resolve({ errors: [{ error: "private" }], results: [] });
  await pending;
  assert.deepEqual(alerts, []);
  assert.equal(reads.length, count);
  await openBanquet("one");
  assert.equal(get("thinkingArea").innerHTML, "");
});

test("starting a blind review does not lock the home screen until clients finish", async () => {
  const { get, state, posts, alerts, showWelcome } = salon();
  get("optBlindStart").checked = true;
  state.selectedGuests.add("codex");
  get("newGoal").value = "Review";
  const creating = get("btnTakeSeat").click();
  posts[0].resolve({ room: { id: "created" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posts[1].path, "/api/rooms/created/blind");
  assert.match(get("thinkingArea").innerHTML, /@Codex/);
  showWelcome();
  assert.equal(get("btnTakeSeat").disabled, false);
  posts[1].resolve({ error: "Previous room" });
  await creating;
  assert.deepEqual(alerts, []);
  assert.equal(get("welcomeStatus").textContent, "");
});

test("a delayed room creation cannot redirect a newer view or launch its blind round there", async () => {
  const { openBanquet, get, state, posts } = salon();
  get("optBlindStart").checked = true;
  state.selectedGuests.add("codex");
  get("newGoal").value = "First";
  const creating = get("btnTakeSeat").click();
  get("newGoal").value = "Second";
  await openBanquet("existing");
  posts[0].resolve({ room: { id: "created" } });
  await creating;
  assert.equal(state.activeRoomId, "existing");
  assert.equal(get("newGoal").value, "Second");
  assert.equal(posts.length, 1);
});

test("pending writes lock only their own room and never clear another room's input", async () => {
  const { get, openBanquet, posts, alerts } = salon();
  const button = get("btnSavePin");
  get("pinKind").value = "note";
  await openBanquet("one");
  get("btnPinModal").click();
  get("pinTarget").value = "First";
  const first = button.click();
  assert.equal(button.disabled, true);
  await openBanquet("two");
  assert.equal(button.disabled, false);
  get("btnPinModal").click();
  get("pinTarget").value = "Second";
  const second = button.click();
  assert.deepEqual(posts.map(p => p.path), ["/api/rooms/one/pin", "/api/rooms/two/pin"]);
  posts[0].resolve({});
  await first;
  assert.equal(button.disabled, true);
  assert.equal(get("pinTarget").value, "Second");
  posts[1].resolve({ error: "Rejected" });
  await second;
  assert.equal(button.disabled, false);
  assert.equal(get("pinTarget").value, "Second");
  assert.deepEqual(alerts, ["Rejected"]);
  const retry = button.click();
  get("pinTarget").value = "New draft";
  posts[2].resolve({});
  await retry;
  assert.equal(get("pinTarget").value, "New draft");
});

test("conclusion excludes resolved questions and guest status uses the native delivery cursor", async () => {
  const valueForks = [{ kind: "value_fork", status: "decided", title: "Keep" },
    { kind: "value_fork", status: "open", title: "Choose" }];
  const empiricalProbes = [{ kind: "empirical_probe", status: "probed", title: "Checked" }];
  const { get, openBanquet } = salon({
    ledger: { cruxes: [...valueForks, ...empiricalProbes] },
    typedResidue: { valueForks, empiricalProbes, openObjections: [{}] },
    participants: { codex: { handle: "codex", lastSeenSeq: 8, delivery: { through: 3 },
      quotaState: { status: "paused_quota" } } },
  });
  await openBanquet("one");
  get("btnConcludeModal").click();
  assert.match(get("concludeResidueSummary").innerHTML, /1 decisions · 0 tests · 1 Open Objection/);
  assert.match(get("marginaliaCruxes").innerHTML, /Choose/);
  assert.match(get("decisionList").innerHTML, /Keep/);
  assert.match(get("testList").innerHTML, /Checked/);
  assert.match(get("folioBanner").innerHTML, /preserved at #3/);
  assert.match(get("marginaliaGuests").innerHTML, /Seen #3/);
});
