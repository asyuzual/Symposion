import { mkdir, writeFile } from "node:fs/promises";
import { renderSalonHtml } from "../src/ui-page.mjs";
const dist = new URL("../dist/", import.meta.url);
await mkdir(dist,{recursive:true});
await writeFile(new URL("index.html",dist),renderSalonHtml({hybrid:true}));
await writeFile(new URL(".nojekyll",dist),"");
console.log("Built dist/index.html (static Hybrid Salon; no local data or credentials)");
