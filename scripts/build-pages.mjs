import { buildPages } from "./guide.mjs";

await buildPages(new URL("../dist/", import.meta.url));
console.log("Built dist/ with the Hybrid Salon, English and Chinese guides, and discovery files.");
