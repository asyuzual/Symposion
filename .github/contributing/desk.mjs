import { labels, states, classify, scope, status, issueNumber, lightweight, commands,
  canApprove, transition } from "./policy.mjs";

const marker = "<!-- symposion-desk-v1 ";
const loginPattern = /^[a-zA-Z0-9-]+$/;
const guidance = {
  discussion: "先讨论改动范围和验收方式，等维护者发 /ready。 · Agree on scope and checks before coding.",
  ready: "已同意开工。想接手请单独发 /claim。 · Post /claim to take this issue.",
  claimed: "认领人可以开 PR，正文单列下方的 Issue 行。 · Use the Issue line below in your PR.",
  review: "等待人工审查。 · Ready for human review.",
  deferred: "暂缓，请等待维护者重新开放。 · Implementation is on hold.",
};

function render(state, text) {
  return marker + JSON.stringify(state) + " -->\n" + text;
}

function issueNote(state, open) {
  const phase = status(state);
  return render(state, [
    "**会饮 · Contribution desk**",
    open ? guidance[phase] : "已关闭 · Closed",
    state.approval && "Approved by " + state.approval.login + " · [讨论记录 / Approval](#issuecomment-" + state.approval.id + ")",
    state.claim && "认领 / Claimed by **" + state.claim.login + "** · /release 可释放",
    state.pr && "PR #" + state.pr,
    open && "PR → `Issue: #" + state.number + "`",
    open && "更改标题或正文会重置批准。 · Changes to the title or body require renewed approval.",
    open && "[贡献指南](https://github.com/asyuzual/Symposion/blob/main/CONTRIBUTING.zh-CN.md) · [Guide](https://github.com/asyuzual/Symposion/blob/main/CONTRIBUTING.md)",
  ].filter(Boolean).join("\n\n"));
}

export async function desk(request, event, payload, extra = "") {
  const get = path => request("GET", path);
  async function optional(path) {
    try { return await get(path); } catch (e) { if (e.status !== 404) throw e; return null; }
  }
  async function* pages(path) {
    for (let page = 1; ; page++) {
      const rows = await get(path + "?per_page=100&page=" + page);
      yield* rows;
      if (rows.length < 100) break;
    }
  }
  async function ensure(names) {
    const existing = new Set();
    for await (const row of pages("/labels")) existing.add(row.name.toLowerCase());
    for (const name of names) {
      if (!existing.has(name)) await request("POST", "/labels", { name, color: labels.get(name) });
    }
  }
  if (event === "workflow_dispatch") {
    await ensure(labels.keys());
    return "Labels initialized";
  }

  async function note(number) {
    for await (const c of pages("/issues/" + number + "/comments")) {
      if (c.user.type !== "Bot" || c.user.login !== "github-actions[bot]" || !c.body?.startsWith(marker)) continue;
      const end = c.body.indexOf(" -->");
      if (end < 0) continue;
      const data = JSON.parse(c.body.slice(marker.length, end));
      if (data.number === number) return { data, id: c.id, body: c.body };
    }
    return {};
  }
  async function save(number, previous, body) {
    if (previous.body === body) return;
    if (previous.id) await request("PATCH", "/issues/comments/" + previous.id, { body });
    else await request("POST", "/issues/" + number + "/comments", { body });
  }
  async function authorized(login) {
    if (!loginPattern.test(login)) return false;
    const permission = await optional("/collaborators/" + encodeURIComponent(login) + "/permission");
    return !!permission && canApprove(login, permission, extra);
  }
  async function current(number, actor, command) {
    if (!actor || !Number.isSafeInteger(actor.id)) return false;
    const comment = await optional("/issues/comments/" + actor.id);
    return comment && comment.issue_url.endsWith("/issues/" + number) && comment.user.type === "User" &&
      comment.user.login === actor.login && comment.updated_at === actor.updated && comment.body.trim() === command;
  }
  async function load(number) {
    const issue = await optional("/issues/" + number);
    if (!issue || issue.pull_request) return null;
    const previous = await note(number);
    const hash = scope(issue);
    const old = previous.data;
    let state = { number, hash, last: old?.last ?? 0 };
    if (issue.state === "open" && old?.hash === hash) {
      state = { ...old };
      if (state.approval && (!await current(number, state.approval, "/ready") ||
          !await authorized(state.approval.login))) {
        state.approval = state.claim = state.pr = null;
      }
      if (state.claim && !await current(number, state.claim, "/claim")) state.claim = state.pr = null;
    }
    return { issue, previous, state };
  }
  async function publish({issue, previous, state}) {
    const {number} = issue;
    const active = issue.state === "open";
    const {kind, area} = classify(issue);
    const desired = [kind, area && "area: " + area, active && "status: " + status(state)].filter(Boolean);
    const actual = issue.labels.map(l => l.name);
    const add = desired.filter(name => !actual.includes(name));
    const managed = states.map(s => "status: " + s);
    if (previous.data?.area) managed.push("area: " + previous.data.area);
    state.area = area;
    await save(number, previous, issueNote(state, active));
    if (add.length) {
      await ensure(add);
      await request("POST", "/issues/" + number + "/labels", { labels: add });
    }
    for (const name of actual.filter(n => managed.includes(n) && !desired.includes(n)))
      await request("DELETE", "/issues/" + number + "/labels/" + encodeURIComponent(name));
  }

  // Re-read the original comments on edit/delete. Only a fresh standalone comment executes.
  if (event === "issues" || event === "issue_comment") {
    if (payload.issue.pull_request) return "PR commands ignored";
    const comment = payload.comment;
    if (comment && comment.user.type !== "User") return "Ignored";
    const created = comment && payload.action === "created";
    if (created && !commands.includes(comment.body.trim())) return "Ignored";
    const row = await load(payload.issue.number);
    if (!row) return "Issue unavailable";
    if (comment && !created) {
      const prior = row.previous.data;
      if (![prior?.approval?.id, prior?.claim?.id].includes(comment.id)) return "Ignored";
    }
    if (created) {
      if (row.issue.state !== "open" || scope(payload.issue) !== row.state.hash ||
          !await current(row.issue.number, {id:comment.id,login:comment.user.login,updated:comment.updated_at}, comment.body.trim()))
        return "Stale command";
      const maintainer = comment.body.trim() !== "/claim" && await authorized(comment.user.login);
      row.state = transition(row.state, comment, maintainer);
    }
    await publish(row);
    return "Issue updated";
  }

  if (event !== "workflow_run") throw Error("Unsupported trigger");
  // Only consume GitHub metadata. An untrusted run title is a lookup hint for
  // forks without pull_requests entries, never proof of identity or approval.
  const run = payload.workflow_run;
  if (run.event !== "pull_request" || run.path !== ".github/workflows/pr-signal.yml" ||
      run.conclusion !== "success" || !run.head_repository?.id || !payload.repository?.id ||
      !run.head_branch || !run.head_sha) return "Ignored signal";
  const number = Number(/^Contribution PR #([1-9][0-9]{0,8})$/.exec(run.display_title)?.[1]);
  if (!number || (run.pull_requests?.length && !run.pull_requests.some(p => p.number === number)))
    return "Unverified signal";
  const pr = await optional("/pulls/" + number);
  if (!pr || pr.base.repo.id !== payload.repository.id || pr.head.repo?.id !== run.head_repository.id ||
      pr.head.ref !== run.head_branch || pr.head.sha !== run.head_sha) return "Stale or unrelated PR";
  const previous = await note(number);
  const linked = issueNumber(pr.body);
  let required = pr.state === "open";
  if (required && !linked && pr.changed_files <= 100) {
    const files = await get("/pulls/" + number + "/files?per_page=100");
    if (files.length === pr.changed_files && lightweight(files)) required = false;
  }
  // A PR can switch its link, become a docs-only change, or close before its issue.
  const prior = previous.data?.issue;
  if (prior && (prior !== linked || !required)) {
    const old = await load(prior);
    if (old?.state.pr === number) {
      old.state.pr = null;
      await publish(old);
    }
  }
  if (!required) {
    if (previous.id) await save(number, previous, render({number}, "无需继续处理 · Closed or exempt."));
    return "Closed or exempt";
  }
  const row = linked && await load(linked);
  const state = row?.state;
  let message;
  if (!row || row.issue.state !== "open")
    message = "请在正文单列 Issue: #编号，关联本仓库一个开放的 Issue。 · Add one line such as `Issue: #42` to the PR body.";
  else if (!state.approval)
    message = "请先与维护者讨论并等待 /ready。 · Discuss scope on the issue and wait for /ready.";
  else if (state.claim?.login !== pr.user.login)
    message = "认领人与 PR 作者需一致。 · The PR author must claim the issue with /claim first.";
  else if (state.pr && state.pr !== number)
    message = "已有其他 PR 在审查。 · Another PR is under review.";
  if (row && (row.previous.id || !message)) {
    if (!message && !pr.draft) state.pr = number;
    else if (state.pr === number) state.pr = null;
    await publish(row);
  }
  const title = "**会饮 · 讨论检查 / Discussion check**" + (linked ? " · #" + linked : "");
  const text = message ?? (pr.draft ? "已关联草稿 · Draft linked." : "已核对认领，等待人工审查。 · Claim verified. Awaiting human review.");
  await save(number, previous, render({number,issue:linked}, title + "\n\n" + text +
    "\n\n本次快照 · Edit the PR description after resolving an issue to refresh."));
  return message ? "Discussion required" : "PR linked";
}
