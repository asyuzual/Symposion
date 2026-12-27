// Metadata only. Issue text selects categories, never authority or executable code.
import { createHash } from "node:crypto";

export const kinds = ["bug", "proposal", "case", "adapter", "contribution", "documentation", "question"];
export const areas = ["core", "scheduling", "protocol", "adapters", "memory", "evaluation"];
export const states = ["discussion", "ready", "claimed", "review", "deferred"];
export const labels = new Map([
  ...kinds.map(k => [k, "6175b3"]),
  ...areas.map(k => ["area: " + k, "cbe9ee"]),
  ...states.map((k, i) => ["status: " + k, ["f6d469", "74cf98", "7eb1ff", "cdadff", "dedede"][i]]),
]);

export function classify(issue) {
  const names = issue.labels.map(l => l.name);
  const prefix = /^\[([a-z]+)\]/i.exec(issue.title)?.[1].toLowerCase();
  const kind = kinds.find(k => names.includes(k)) ?? (kinds.includes(prefix) ? prefix : null);
  const selected = /^### 涉及领域 \/ Area\s*\n\s*([a-z]+) · /m.exec(issue.body ?? "")?.[1];
  const area = areas.includes(selected) ? selected : kind === "adapter" ? "adapters" : null;
  return { kind, area };
}

export function scope(issue) {
  return createHash("sha256").update(JSON.stringify([issue.number, issue.title, issue.body])).digest("hex");
}

export function status(state) {
  if (state.deferred) return "deferred";
  if (!state.approval) return "discussion";
  if (!state.claim) return "ready";
  return state.pr ? "review" : "claimed";
}

// All links refer to one issue in this repository. Never search a foreign repository.
export function issueNumber(body) {
  const links = [...(body ?? "").matchAll(/^[ \t]*Issue:[ \t]*#([1-9][0-9]{0,8})[ \t]*\r?$/gim)];
  return links.length === 1 ? Number(links[0][1]) : null;
}

export function lightweight(files) {
  const allowed = name => /^(?:README(?:\.zh-CN)?|CONTRIBUTING(?:\.zh-CN)?|CONTRIBUTORS|ADAPTERS|USAGE|ARCHITECTURE|RELEASE|protocol\/[A-Za-z0-9_-]+)\.md$/.test(name)
    || /^test\/cases\/[a-z0-9][a-z0-9-]{0,63}\.json$/.test(name);
  return files.length > 0 && files.every(f => allowed(f.filename) &&
    (!f.previous_filename || allowed(f.previous_filename)));
}

export function canApprove(user, permission, extra) {
  const listed = extra.split(",").map(s => s.trim().toLowerCase()).includes(user.toLowerCase());
  return permission.permission === "admin" ||
    (permission.permission === "write" && (permission.role_name === "maintain" || listed));
}

export const commands = ["/ready", "/claim", "/release", "/discuss", "/defer"];

export function transition(state, comment, maintainer) {
  if (comment.id <= (state.last ?? 0) || comment.user.type !== "User") return state;
  const action = comment.body.trim();
  const actor = { id: comment.id, login: comment.user.login, updated: comment.updated_at };
  const next = { ...state, last: comment.id };
  if (action === "/ready" && maintainer)
    return { ...next, approval: actor, deferred: false };
  if ((action === "/defer" || action === "/discuss") && maintainer)
    return { ...next, approval: null, claim: null, pr: null, deferred: action === "/defer" };
  if (action === "/claim" && status(state) === "ready")
    return { ...next, claim: actor };
  if (action === "/release" && state.claim && (maintainer || state.claim.login === actor.login))
    return { ...next, claim: null, pr: null };
  return state;
}
