// macOS user agent only. Nothing is installed without an explicit command.
import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { WEB_ORIGIN } from "../src/hybrid.mjs";

const args = process.argv.slice(2);
const uninstall = args.includes("--uninstall");
const apply = args.includes("--apply");
if (args.some(arg => !["--uninstall","--apply"].includes(arg))) throw new Error("Unknown option");
const root = fileURLToPath(new URL("../",import.meta.url));
const label = "com.asyuzual.symposion";
const agents = path.join(homedir(),"Library","LaunchAgents");
const plist = path.join(agents,label+".plist");
const logs = path.join(homedir(),".symposion","logs");
const domain = "gui/"+(process.getuid?.() ?? 0);
const xml = value => String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&apos;");
const str = value => "<string>"+xml(value)+"</string>";
const plistBody = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${str(label)}
<key>ProgramArguments</key><array>${[process.execPath,path.join(root,"bin/symposion.mjs"),"open","--hybrid"].map(str).join("")}</array>
<key>WorkingDirectory</key>${str(root)}
<key>RunAtLoad</key><true/>
<key>EnvironmentVariables</key><dict><key>PATH</key>${str(process.env.PATH || "/usr/local/bin:/usr/bin:/bin")}</dict>
<key>StandardOutPath</key>${str(path.join(logs,"companion.out.log"))}
<key>StandardErrorPath</key>${str(path.join(logs,"companion.err.log"))}
</dict></plist>\n`;
if (!apply) {
  console.log(uninstall ? "Would unload and remove "+plist : plistBody);
  console.log("Dry run only. Use --apply to change your Mac.");
  process.exit(0);
}
if (process.platform !== "darwin") throw new Error("LaunchAgent installation is macOS-only. Use npm run companion.");
const ctl = (...params) => execFileSync("/bin/launchctl",params,{stdio:"pipe"});
let existing;
try { existing = await readFile(plist,"utf8"); } catch (err) { if(err.code!=="ENOENT") throw err; }
if (existing && !existing.includes("<string>"+label+"</string>")) throw new Error("Refusing to replace unrelated plist");
let loaded = false;
try { ctl("print",domain+"/"+label); loaded = true; } catch {}
if (loaded) ctl("bootout",domain+"/"+label);
if (uninstall) {
  if (existing) await unlink(plist);
  console.log("Companion uninstalled; discussions and client login data retained.");
} else {
  await mkdir(agents,{recursive:true});
  await mkdir(logs,{recursive:true,mode:0o700});
  await writeFile(plist,plistBody,{mode:0o600});
  ctl("bootstrap",domain,plist);
  console.log("Companion installed for "+WEB_ORIGIN+". Open http://127.0.0.1:4321/pair to pair. Keep this checkout at its current path.");
}
