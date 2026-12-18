// Finder launcher. Use a fresh loopback port so an older server cannot answer this URL.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createUiServer } from "../src/ui-server.mjs";

process.chdir(fileURLToPath(new URL("../",import.meta.url)));
const ui = createUiServer({port:0});
const {url} = await ui.listen();
console.log("Symposion Quiet · 0.4.0\n" + url + "/\nKeep this window open. Press Ctrl+C to stop.");
if (process.platform === "darwin") {
  execFile("/usr/bin/open", [url + "/"], error => {
    if (error) console.log("Open the URL above in your browser.");
  });
}
for (const signal of ["SIGINT","SIGTERM"]) {
  process.once(signal, async () => {
    ui.server.closeAllConnections();
    await ui.close();
  });
}
