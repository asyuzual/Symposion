import fs from "node:fs";
import path from "node:path";
import { isExecutableFile } from "../discovery.mjs";
import { communityCli } from "./community-cli.mjs";
import { detectQuotaError } from "./quota.mjs";

// Other programs also use the name dsh. Check the npm entry point without
// executing anything during discovery, previews or MCP tools/list.
export function discoverDsh() {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(dir) || path.resolve(dir) === process.cwd()) continue;
    // npm scripts prepend the project's own binaries to PATH.
    if (dir.endsWith("/node_modules/.bin") &&
        !path.relative(path.resolve(dir, "../.."), process.cwd()).startsWith("..")) continue;
    const file = path.join(dir, "dsh");
    if (!isExecutableFile(file)) continue;
    try {
      const command = fs.realpathSync(file);
      const root = path.dirname(path.dirname(command));
      const manifest = path.join(root, "package.json");
      const stat = fs.statSync(manifest);
      if (!stat.isFile() || stat.size > 256 * 1024) return null;
      const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
      if (pkg.name !== "@deepseek-ai/dsh" || !["lib/bin.js", "./lib/bin.js"].includes(pkg.bin?.dsh) ||
          path.join(root, "lib/bin.js") !== command) return null;
      return communityCli({
        id: "dsh", provider: "DeepSeek Harness (headless)", vendor: "deepseek",
        command, resume: true, parse,
        args: ({ sessionId }) => ["--profile", "headless", "--permission-mode", "read-only",
          "--approval-policy", "never", "--json", ...(sessionId ? ["--session-id", sessionId] : []), "-"],
      });
    } catch { return null; }
  }
  return null;
}

// Only the final event is a reply. Intermediate text may include tool output.
function parse(stdout) {
  const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const first = events.shift(), last = events.pop();
  if (first?.type !== "session" || last?.type !== "final" ||
      first.sessionId !== last.sessionId ||
      events.some(e => ["session", "error", "final"].includes(e.type)))
    return { status: "failed" };
  if (last.reason?.kind !== "completed") {
    const failure = detectQuotaError(JSON.stringify(last.reason));
    return { status: failure.isQuota ? "quota" : "failed", resetAt: failure.resetAt };
  }
  return { status: "complete", sessionId: first.sessionId, text: last.text };
}
