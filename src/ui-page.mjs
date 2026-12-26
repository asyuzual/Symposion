import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { COMPANION_URL, HYBRID_PROTOCOL } from "./hybrid.mjs";
import { listAdapters } from "./adapters/registry.mjs";

const asset = name => readFileSync(new URL(name, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const template = asset("./salon.html");
const STYLE = asset("./salon.css");
const SCRIPT = asset("./salon.js");
const HASH = createHash("sha256").update(SCRIPT).digest("base64");

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderSalonHtml({ baseDir = "", hybrid = false } = {}) {
  const ADAPTERS = (hybrid ? [] : listAdapters())
    .filter(a => a.kind === "community" && a.enabled)
    .map(({ id, vendor }) => {
      const key = escapeHtml(id);
      const label = vendor === "deepseek" ? "DeepSeek (DSH)" : key + " (community)";
      const marker = vendor === "deepseek" ? 'data-community="deepseek"' : 'data-community';
      return '<label class="choice"><input type="radio" name="invRuntime-pick" ' +
        marker + ' value="' + key + '"/><span>' + label + '</span></label>';
    }).join("");
  const parts = { STYLE, SCRIPT, HASH, ADAPTERS, DIRECTORY: escapeHtml(hybrid ? "" : baseDir), MODE: hybrid ? "1" : "0", CONNECT: hybrid ? " " + COMPANION_URL : "", PROTOCOL: HYBRID_PROTOCOL, COMPANION: COMPANION_URL };
  return template.replace(/<!-- (STYLE|SCRIPT|HASH|ADAPTERS|DIRECTORY|MODE|CONNECT|PROTOCOL|COMPANION) -->/g, (_, key) => parts[key]);
}
