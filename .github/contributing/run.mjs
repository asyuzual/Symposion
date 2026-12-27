import { readFileSync } from "node:fs";
import { desk } from "./desk.mjs";

// No event-derived shell commands, external repositories or redirects.
const { GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_EVENT_NAME, GH_TOKEN } = process.env;
const api = "https://api.github.com/repos/" + GITHUB_REPOSITORY;
async function request(method, path, body) {
  const res = await fetch(api + path, {
    method, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + GH_TOKEN, Accept: "application/vnd.github+json",
      "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error("GitHub metadata request failed: " + method + " " + res.status +
    " (accepted permissions: " + (res.headers.get("x-accepted-github-permissions") ?? "unspecified") + ")"),
    { status: res.status });
  return res.status === 204 ? null : res.json();
}
const report = await desk(request, GITHUB_EVENT_NAME, JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")),
  process.env.CONTRIBUTION_MAINTAINERS ?? "");
if (report === "Discussion required") {
  console.log("::warning::Discussion or claim missing. See the contribution note on the PR.");
} else console.log(report);
