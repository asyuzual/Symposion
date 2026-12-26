import fs from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isExecutableFile } from "../discovery.mjs";
import { communityCli } from "./community-cli.mjs";

// Only the launcher sets commands. Requests select an ID, never an argv.
export const guestProtocol = {
  schemaVersion: 1, transport: "stdio", configuration: "SYMPOSION_AGENTS",
  directory: "~/.symposion/guests",
  input: ["schemaVersion", "handle", "access", "prompt", "model", "effort", "schema"],
  output: { status: "complete", text: "Your answer" },
  access: "read", resume: false,
};

export function externalAgent(id, argv) {
  const wire = argv?.v === 1 && !Array.isArray(argv) && Object.keys(argv).length === 2 && Object.hasOwn(argv,"command");
  if (wire) argv = argv.command;
  if (!Array.isArray(argv) || !argv.length ||
      argv.some(s => typeof s !== "string" || s.includes("\0")) || !isAbsolute(argv[0]))
    throw new Error("Expected an absolute executable path and fixed arguments.");
  const [command, ...args] = argv;
  if (wire) {
    const adapter = communityCli({
      id, vendor: "external", provider: "Peer (" + id + ")", resume: false, command, args: () => args,
      encode({frame}) {
        if (frame?.v !== 1) throw new Error("This peer requires a v1 task.");
        return JSON.stringify(frame) + "\n";
      },
      parse(stdout) {
        const line = stdout.replace(/\r?\n$/, "");
        if (/[\r\n]/.test(line) || !line.trim().startsWith("{")) throw new Error("Expected a single JSON reply.");
        const reply = JSON.parse(line);
        if (Object.keys(reply).length === 1 && ["unsupported","invalid","busy","quota","failed"].includes(reply.error))
          return { status: reply.error, peerError: reply.error };
        return { status: "complete", text: line };
      },
    });
    return { ...adapter, wireVersion: 1 };
  }
  return communityCli({
    id, vendor: "external", provider: "External (" + id + ")", resume: false,
    command, args: () => args,
    encode({ handle, access, prompt, model, effort, schema }) {
      return JSON.stringify({ schemaVersion: guestProtocol.schemaVersion, handle, access, prompt, model, effort, schema }) + "\n";
    },
    parse(stdout) {
      const event = JSON.parse(stdout);
      if (event.status === "complete" && event.usageScope === "thread_cumulative")
        throw new Error("Stateless guests must report per-turn counts.");
      return event;
    },
  });
}

// Only the user's personal directory is trusted. A project, --home or room
// can select a guest by ID but cannot register a command here.
export function* installedGuests() {
  const home = homedir();
  if (!isAbsolute(home) || process.platform === "win32") return;
  const dir = join(home, ".symposion", "guests");
  let entries;
  try {
    for (const folder of [join(home, ".symposion"), dir]) {
      const stat = fs.lstatSync(folder);
      if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o022)) return;
    }
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch { return; }
  for (const entry of entries) {
    try {
      const file = join(dir, entry.name);
      if (!entry.isFile() || !isExecutableFile(file)) continue;
      const stat = fs.lstatSync(file);
      if (stat.uid !== process.getuid() || (stat.mode & 0o022)) continue;
      yield externalAgent(entry.name, [file]);
    } catch { /* Ignore invalid guest names and files removed during discovery. */ }
  }
}
