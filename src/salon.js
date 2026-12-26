const hosted = document.documentElement?.dataset?.hybrid === "1";
const companionURL = hosted ? document.documentElement.dataset.companion : "";
let companionToken = "";
const community = Array.from(document.querySelectorAll("[data-community]"), input=>input.value);
const isDsh = id => id === "dsh" && !!document.querySelector('[data-community="deepseek"]');
const dshNote = "DSH headless login is unchecked. API charges may apply.";
const state = {
  doctor: null,
  rooms: [],
  precedents: [],
  activeRoomId: null,
  activeRoomData: null,
  selectedGuests: new Set(),
  activeIntent: "proposal",
  invitations: new Set(),
  thinkingTimer: null,
};

const $ = (id) => document.getElementById(id);

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdownSafe(md) {
  const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let list = null;
  const closeList = () => { if (list) { out.push("</" + list + ">"); list = null; } };

  function safeLink(label, url) {
    try {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) return esc(label);
      return '<a href="' + esc(parsed.href) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + '</a>';
    } catch { return esc(label); }
  }

  // Tokenize raw text, never run formatting replacements over generated HTML.
  function inline(value, depth = 0) {
    const text = String(value);
    if (depth > 8) return esc(text);
    const pattern = /\\(?<escaped>[\\`*_[\]{}()#+.!|>~-])|(?<ticks>`+)(?<code>[^\n]*?)\k<ticks>(?!`)|\[(?<label>[^\]\n]+)\]\((?<href>https?:\/\/[^\s)<>]+)\)|(?<url>https?:\/\/[^\s<>"`]+)|(?<bold>\*\*|__)(?<strong>[^\n]+?)\k<bold>|(?<strike>~~)(?<deleted>[^\n]+?)\k<strike>|\*(?<italic>[^*\n]+)\*|(?<![\w])_(?<italicAlt>[^_\n]+)_(?![\w])/gi;
    let html = "", cursor = 0;
    for (const m of text.matchAll(pattern)) {
      html += esc(text.slice(cursor, m.index));
      const g = m.groups;
      if (g.escaped !== undefined) html += esc(g.escaped);
      else if (g.code !== undefined) html += "<code>" + esc(g.code) + "</code>";
      else if (g.label !== undefined) html += safeLink(g.label, g.href);
      else if (g.url !== undefined) {
        let url = g.url.replace(/[.,;:!?]+$/, "");
        const openings = (url.match(/\(/g) || []).length;
        let closings = (url.match(/\)/g) || []).length;
        while (url.endsWith(")") && closings > openings) { url = url.slice(0, -1); closings--; }
        html += safeLink(url, url) + esc(g.url.slice(url.length));
      } else if (g.strong !== undefined) html += "<strong>" + inline(g.strong, depth + 1) + "</strong>";
      else if (g.deleted !== undefined) html += "<del>" + inline(g.deleted, depth + 1) + "</del>";
      else html += "<em>" + inline(g.italic ?? g.italicAlt, depth + 1) + "</em>";
      cursor = m.index + m[0].length;
    }
    return html + esc(text.slice(cursor));
  }

  // Preserve escaped pipes and pipes inside inline code. Optional outer pipes.
  function tableRow(raw) {
    const text = raw.trim();
    let cell = "", ticks = 0, separators = 0, ended = false;
    const cells = [];
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "\\" && text[i + 1] === "|") {
        cell += ticks ? "|" : "\\|"; i++; ended = false; continue;
      }
      if (c === "\\" && text[i + 1] === "\\") {
        cell += "\\\\"; i++; ended = false; continue;
      }
      if (c === "`") {
        let j = i + 1;
        while (text[j] === "`") j++;
        const length = j - i;
        ticks = !ticks ? length : ticks === length ? 0 : ticks;
        cell += text.slice(i, j); i = j - 1; ended = false; continue;
      }
      if (c === "|" && !ticks) { cells.push(cell.trim()); cell = ""; separators++; ended = true; }
      else { cell += c; ended = false; }
    }
    if (!separators) return null;
    cells.push(cell.trim());
    if (text.startsWith("|")) cells.shift();
    if (ended) cells.pop();
    return cells.length ? cells : null;
  }

  const nextNonempty = i => {
    while (i < lines.length && !lines[i].trim()) i++;
    return i;
  };
  function tableHead(i) {
    const header = tableRow(lines[i]);
    if (!header) return null;
    const sep = nextNonempty(i + 1);
    // Blank lines sometimes appear between rows in model-generated Markdown.
    // Only accept that variant if the candidate is clearly a pipe table.
    if (sep !== i + 1 && !lines[i].trim().startsWith("|")) return null;
    const delimiter = sep < lines.length ? tableRow(lines[sep]) : null;
    if (!delimiter || header.length !== delimiter.length || !delimiter.every(c => /^:?-{3,}:?$/.test(c))) return null;
    const align = delimiter.map(c => c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left");
    return {header, align, sep};
  }
  function renderTable(table) {
    const {header, align, sep} = table;
    const cell = (tag, value, col) => "<" + tag + (tag === "th" ? ' scope="col"' : "") +
      ' class="md-align-' + align[col] + '">' + inline(value) + "</" + tag + ">";
    const rows = ['<div class="md-table-scroll" tabindex="0" role="region" aria-label="Table"><table class="md-table"><thead><tr>' +
      header.map((h, n) => cell("th", h, n)).join("") + "</tr></thead><tbody>"];
    let i = sep + 1;
    while (i < lines.length) {
      const candidate = nextNonempty(i);
      if (candidate >= lines.length) break;
      const raw = lines[candidate].trim();
      if (candidate !== i && !(raw.startsWith("|") && raw.endsWith("|"))) break;
      const row = tableRow(raw);
      if (!row || row.length > header.length || tableHead(candidate)) break;
      if (/^(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(raw)) break;
      if (row.every(c => /^:?-{3,}:?$/.test(c))) break;
      rows.push("<tr>" + header.map((_, n) => cell("td", row[n] ?? "", n)).join("") + "</tr>");
      i = candidate + 1;
    }
    rows.push("</tbody></table></div>");
    return { html: rows.join(""), next: i };
  }

  const fence = /^\s{0,3}(`{3,}|~{3,})([^\n]*)$/;
  const heading = /^(#{1,6})\s+(.+)$/;
  const bullet = /^[-*+]\s+(.+)$/;
  const numbered = /^(\d+)[.)]\s+(.+)$/;
  const rule = /^(?:[-*_]\s*){3,}$/;
  const blockStart = i => {
    const line = lines[i].trim();
    return !line || fence.test(lines[i]) || heading.test(line) || /^>/.test(line) ||
      bullet.test(line) || numbered.test(line) || rule.test(line) || !!tableHead(i);
  };

  for (let i = 0; i < lines.length;) {
    const raw = lines[i], trimmed = raw.trim();
    if (!trimmed) { closeList(); i++; continue; }
    const opening = raw.match(fence);
    if (opening) {
      closeList();
      const marker = opening[1][0], length = opening[1].length;
      const code = [];
      i++;
      while (i < lines.length) {
        const line = lines[i++], end = line.trim();
        if (end.length >= length && [...end].every(c => c === marker)) break;
        code.push(line);
      }
      out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>");
      continue;
    }
    const table = tableHead(i);
    if (table) {
      closeList();
      const rendered = renderTable(table);
      out.push(rendered.html); i = rendered.next; continue;
    }
    const title = trimmed.match(heading);
    if (title) {
      closeList();
      const tag = title[1].length > 3 ? "h4" : "h3";
      out.push("<" + tag + ">" + inline(title[2].replace(/\s+#+$/, "")) + "</" + tag + ">");
      i++; continue;
    }
    if (rule.test(trimmed)) { closeList(); out.push("<hr>"); i++; continue; }
    if (trimmed.startsWith(">")) {
      closeList();
      const quote = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) quote.push(lines[i++].trim().replace(/^>\s?/, ""));
      out.push("<blockquote>" + quote.map(inlineLine => inline(inlineLine)).join("<br>") + "</blockquote>");
      continue;
    }
    const item = trimmed.match(bullet), ordered = trimmed.match(numbered);
    if (item || ordered) {
      const tag = item ? "ul" : "ol";
      if (list !== tag) {
        closeList(); list = tag;
        const start = ordered ? Number(ordered[1]) : 1;
        out.push("<" + tag + (tag === "ol" && Number.isSafeInteger(start) && start !== 1 ? ' start="' + start + '"' : "") + ">");
      }
      out.push("<li>" + inline(item ? item[1] : ordered[2]) + "</li>");
      i++; continue;
    }
    closeList();
    const paragraph = [];
    do {
      const line = lines[i++];
      const hard = / {2}$|\\$/.test(line);
      paragraph.push(inline(line.trim().replace(/\\$/, hard ? "" : "\\")) + (hard ? "<br>" : " "));
    } while (i < lines.length && !blockStart(i));
    out.push("<p>" + paragraph.join("").trim() + "</p>");
  }
  closeList();
  return out.join("");
}

async function apiResponse(path, opts = {}) {
  if (hosted && !companionToken && !["/api/hybrid/health", "/api/hybrid/pair"].includes(path)) {
    throw new Error("Pair your local Companion first.");
  }
  const res = await fetch(companionURL + path, {
    ...opts,
    ...(hosted ? { mode:"cors", credentials:"omit", redirect:"error", cache:"no-store", referrerPolicy:"no-referrer", targetAddressSpace:"loopback" } : {}),
    headers: { "Content-Type": "application/json", ...(opts.headers || {}),
      ...(hosted && companionToken ? { Authorization:"Bearer " + companionToken } : {}) },
  });
  if (hosted && res.status === 401 && companionToken) {
    companionToken = "";
    globalThis.location.reload();
    throw new Error("Pairing expired or revoked.");
  }
  return res;
}

async function api(path, opts = {}) {
  const res = await apiResponse(path, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

// Static form controls are reused across rooms. Track their writes separately.
const writes = new Map();
function onWrite(control, action, type="click") {
  control.addEventListener(type, async event => {
    event.preventDefault();
    const roomId = state.activeRoomId;
    const version = modalVersion;
    const button = type === "submit" ? control.querySelector('[type="submit"]') : control;
    if (!roomId || button.disabled) return;
    const pending = writes.get(button) || new Set();
    pending.add(roomId);
    writes.set(button, pending);
    button.disabled = true;
    try { await action(roomId, () => roomId === state.activeRoomId && version === modalVersion); }
    catch (error) { if (roomId === state.activeRoomId) alert(error.message); }
    finally {
      pending.delete(roomId);
      if (!pending.size) writes.delete(button);
      button.disabled = pending.has(state.activeRoomId);
    }
  });
}

function thinkingMarkup(guests, secs) {
  const names = guests.map(value => {
    const handle = String(value).replace(/^@/, "");
    const labels = new Map([["codex", "Codex"], ["claude", "Claude"], ["antigravity", "Antigravity"]]);
    const display = labels.get(handle.toLowerCase()) || handle;
    return '<span class="thinking-guest">@' + esc(display) + '</span>';
  });
  const plural = names.length > 1;
  const phrase = secs >= 8
    ? (plural ? "are gathering their thoughts." : "is gathering their thoughts.")
    : (plural ? "have the floor." : "has the floor.");
  const people = names.length > 2
    ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1]
    : names.join(" and ");
  return '<div class="thinking-bar"><span class="pulse-dot" aria-hidden="true"></span>' +
    '<span class="thinking-copy">' + people + ' <span class="thinking-phrase">' + phrase +
    '</span></span><span class="thinking-time">' + secs + 's</span></div>';
}

function startThinking(guests) {
  const request = { roomId: state.activeRoomId, guests, startedAt: Date.now() };
  state.invitations.add(request);
  renderThinking();
  return request;
}

function renderThinking() {
  const visible = [...state.invitations].filter(r => r.roomId === state.activeRoomId);
  $("thinkingArea").innerHTML = visible.map(r =>
    thinkingMarkup(r.guests, Math.floor((Date.now() - r.startedAt) / 1000))
  ).join("");
  if (visible.length && state.thinkingTimer === null) {
    state.thinkingTimer = setInterval(renderThinking, 1000);
  } else if (!visible.length && state.thinkingTimer !== null) {
    clearInterval(state.thinkingTimer);
    state.thinkingTimer = null;
  }
}

async function loadDoctor(withQuota = false) {
  try {
    if (withQuota) $("quotaResult").textContent = "Checking available usage…";
    state.doctor = await api("/api/doctor" + (withQuota ? "?quota=1" : ""));
    if (withQuota) {
      const lines = Object.entries(state.doctor.runtimes || {}).flatMap(([client, runtime]) =>
        (runtime?.quota?.groups || []).flatMap(g => (g.buckets || []).filter(b => b.remainingPct != null)
          .map(b => client + " · " + g.name + " " + b.window + " " + b.remainingPct + "% left")));
      $("quotaResult").textContent = lines.join(" / ") || "No quota reported. Check usage in each client.";
    }
    renderGuestPicker();
    renderClients();
  } catch (err) {
    $("clientStatus").textContent=err.message;
    $("quotaResult").textContent = "";
    state.selectedGuests.clear();
    renderCost();
    $("guestGrid").innerHTML = '<div class="guest-seat"><div class="guest-seat-sub">' + esc(err.message) + '</div></div>';
  }
}

$("btnRefreshDoctor").addEventListener("click", () => loadDoctor(true));
function renderCost(){
  const eligible = state.selectedGuests.has("antigravity") && $("optBlindStart").checked;
  $("startCreditsRow").hidden = !eligible;
  if (!eligible) $("startCredits").checked = false;
  const claudeEligible = state.selectedGuests.has("claude") && $("optBlindStart").checked;
  $("startClaudeWebRow").hidden = !claudeEligible;
  if (!claudeEligible) $("startClaudeWeb").checked = false;
  const count = state.selectedGuests.size;
  $("seatCost").textContent = count && $("optBlindStart").checked
    ? count + " CLI guest" + (count === 1 ? "" : "s") + " will run using client quota."
    : "No calls on start. You can invite guests later.";
  if (count && !$("optBlindStart").checked) $("seatCost").textContent = "No calls. Enable independent reviews in Files and options to run these guests.";
  if (state.selectedGuests.has("antigravity") && $("optBlindStart").checked) {
    $("seatCost").textContent += " Antigravity uses Google quota, including for Claude." + ($("startCredits").checked ? " G1 credits allowed." : " G1 credits off.");
  }
  if (claudeEligible && $("startClaudeWeb").checked) $("seatCost").textContent += " Claude web research allowed.";
  if ($("optBlindStart").checked && state.selectedGuests.has("dsh") && isDsh("dsh"))
    $("seatCost").textContent += " " + dshNote;
  $("seatCost").hidden = count === 0;
}
$("optBlindStart").addEventListener("change", renderCost);
$("startCredits").addEventListener("change", renderCost);
$("startClaudeWeb").addEventListener("change", renderCost);
function confirmClaudeWeb(allowed) {
  return !allowed || confirm("Allow Claude Code to use WebSearch and WebFetch for this request? Search queries and URLs may be sent to external services. Do not include private information.");
}
function confirmCredits(allowed) {
  return !allowed || confirm("Allow Antigravity to consume G1 credits for this request? Credits may be deducted from your Google balance.");
}
function renderGuestPicker() {
  const r = state.doctor?.runtimes;
  if (!r) return;
  const cards = [
    { key: "codex", name: "Codex", vendor: "openai", info: r.codex, sub: "OpenAI · Codex login" },
    { key: "antigravity", name: "Antigravity", vendor: "google", info: r.antigravity, sub: "Google quota · Default" },
    { key: "claude", name: "Claude", vendor: "anthropic", info: r.claude, sub: "Anthropic · Claude login" },
  ];
  for (const key of community) cards.push({ key, name: isDsh(key) ? "DSH" : key });
  const selectable = key => community.includes(key) || r[key]?.canSummon;
  for (const key of state.selectedGuests) if (!selectable(key)) state.selectedGuests.delete(key);
  renderCost();
  $("guestGrid").innerHTML = cards.map((c) => {
    const ready = selectable(c.key);
    const mcpReady = Boolean(c.info?.desktopMcp?.configured || c.info?.desktopMcp?.legacyAgoraConfigured || c.info?.insideSession);
    const selected = state.selectedGuests.has(c.key);
    const symbol = {
      codex: '<path stroke-width="3.3" stroke-linejoin="round" d="m3.4 5.8 3.9 6.6-3.9 6.3M13 18.7h7.8"/>',
      antigravity: '<path d="M2 19C9 19 7 5 12 5s3 14 10 14M9 16l3-5 3 5"/>',
      claude: '<path fill="currentColor" stroke="none" transform="matrix(.375 0 0 .375 -14.25 -11.25)" d="M64 59 44.8 47.5Q42.3 45.9 43.9 43.3Q45.5 41 48.1 42.7L64.8 54.5 53.9 35.8Q51.9 32 55.5 30.6Q58.7 29.4 60.1 33L69.8 54.5 72.8 34Q73.3 31.5 75.7 32Q77.8 32.4 77.4 34.8L74.8 53.7 87.4 38.8Q89.6 36.3 92 38.3Q94.3 40.2 92 43.2L81 57.5 98 55Q100.8 54.6 101 56.8Q101.2 59 98.8 59.4L80.9 62.6 99.2 65.8Q102.2 66.5 101.2 69.2Q100.6 71.4 97.8 70.9L79.3 67.2 94.2 80.1Q95.8 81.7 94.4 83.1Q93.3 84.4 91.4 83L77 71.7 87 85.1Q88.5 87 86.7 88.1Q85.2 89.3 83.7 87.5L72.9 72.1 70.8 91.3Q70.5 94 67.5 93.5Q65.3 93.1 65.6 90.4L68.4 71.1 55.6 88Q54.4 89.5 52.9 88.3Q51.6 87.1 53 85.3L65.3 68.9 48.8 79.1Q46.3 80.7 45.2 78.5Q44 76.5 46.5 75.1L64.2 65 40.4 62.8Q38.3 62.6 38.5 60.7Q38.6 59 40.7 59.1L64.2 61.2Z"/>',
    }[c.key] || '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>';
    const hint = ready ? (selected ? "Remove " : "Invite ") + c.name : mcpReady ? "Connected via MCP. Open settings" : "Open connection settings";
    return '<button type="button" class="guest-seat' + (selected ? " selected" : "") + (!ready ? " unavailable" : "") +
      '" data-guest="' + esc(c.key) + '" aria-pressed="' + selected + '" title="' + esc(hint) + '">' +
      '<span class="guest-icon"><svg class="initial" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2">' + symbol + '</svg><svg class="tick" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg></span>' + esc(c.name) + '</button>';
  }).join("");

  $("guestGrid").querySelectorAll(".guest-seat").forEach((el) => {
    el.addEventListener("click", () => {
      const k = el.dataset.guest;
      if (!selectable(k)) return $("btnOpenSetup").click();
      if (state.selectedGuests.has(k)) state.selectedGuests.delete(k);
      else state.selectedGuests.add(k);
      renderCost();
      const on = state.selectedGuests.has(k);
      el.classList.toggle("selected",on);
      el.setAttribute("aria-pressed",String(on));
      el.title=(on?"Remove ":"Invite ")+cards.find(c=>c.key===k).name;
    });
  });
}

let listVersion=0,roomVersion=0;
async function loadRoomsAndPrecedents() {
  const version=++listVersion;
  const [rData, pData] = await Promise.all([api("/api/rooms"), api("/api/precedents")]);
  if(version!==listVersion)return;
  state.rooms = rData.rooms || [];
  state.precedents = pData.precedents || [];
  renderRail();
}


function renderRail() {
  const hasRooms = state.rooms.length > 0;
  const recent = hasRooms ? state.rooms.slice(0,3) : [
    {goal:"Review the attached change. What could break, and how would you test it?"},
    {goal:"What can we cut from this release without losing its main benefit?"}
  ];
  $("recentTitle").textContent = hasRooms ? "Recent" : "Try a question";

  $("recentList").innerHTML = recent.map((r,i) =>
    '<button class="entry" data-index="' + i + '">' +
    '<b>' + esc(r.goal) + '</b><span class="go"><svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M20 5v10H4m5-5-5 5 5 5"/></svg></span></button>'
  ).join("");
  $("recentList").querySelectorAll(".entry").forEach(el => el.addEventListener("click", () => {
    const item = recent[Number(el.dataset.index)];
    if (item.id) return openBanquet(item.id);
    $("newGoal").value = item.goal;
    fitQuestion();
    $("newGoal").focus();
  }));

  renderHistory();
}

function renderHistory(){
  const terms=$("historyFilter").value.trim().toLowerCase().split(/\s+/);
  const matches=text=>terms.every(word=>text.toLowerCase().includes(word));
  const found=state.rooms.filter(r=>matches(r.goal)||searchHit($("historyFilter"),r.id));
  const saved=state.precedents.filter(p=>p.status==="active" && matches(p.decision+" "+(p.reopeningCondition||"")));
  $("banquetList").innerHTML=found.map((r,i)=>
    '<button class="entry history-item" data-result="'+i+'"><b>'+esc(r.goal)+'</b><span class="go" aria-hidden="true">↗</span></button>'
  ).join("");
  $("banquetList").querySelectorAll(".history-item").forEach(el=>el.addEventListener("click",()=>{
    const room=found[Number(el.dataset.result)];
    if(room)openBanquet(room.id);
  }));
  $("savedGroup").hidden=!saved.length;
  $("railPrecedents").innerHTML=saved.map(p=>'<p>'+esc(p.decision)+(p.reopeningCondition?'<small>'+esc(p.reopeningCondition)+'</small>':'')+'</p>').join("");
  $("noMatches").hidden=!!(found.length+saved.length);
  $("noMatches").textContent=$("historyFilter").value.trim()?"No matches found.":"No discussions yet.";
}
$("historyFilter").addEventListener("input",renderHistory);
$("historyFilter").addEventListener("keydown",e=>{
  if(e.key==="Enter"&&!e.isComposing)$("banquetList").querySelector(".history-item")?.click();
});

// Drafts stay in memory and belong to one conversation.
const drafts = new Map();
const modeHints={
  debate:"Compare views, then discuss.",
  review:"Review code or a document.",
  handoff:"Pass work to another guest.",
  freeform:"Discuss without a set format."
};
document.querySelectorAll(".text-choice").forEach(group=>{
  const target=$(group.dataset.for);
  group.addEventListener("change",event=>{
    const option=event.target;
    if(option.type!=="radio" || !option.checked)return;
    target.value=option.value;
    target.dispatchEvent(new Event("change"));
    if(target.id==="newMode")$("modeHint").textContent=modeHints[option.value];
    if(target.id==="pinKind"){
      const file=target.value === "file";
      $("pinTarget").placeholder=file?"e.g. src/store.mjs":"Write a note…";
      $("pinLines").parentElement.hidden=!file;
      if(!file)$("pinLines").value="";
    }
    if(target.id==="cruxKind"){
      const test=target.value==="empirical_probe";
      $("cruxProbe").parentElement.hidden=!test;
      if(!test)$("cruxProbe").value="";
    }
  });
});
const colorsByGuest=new Map([
  ["human","copper"],["codex","teal"],["claude","coral"],["antigravity","indigo"],
  ["mira","iris"],["leon","teal"],["eli","blue"],["noor","berry"],
  ["editor","blue"],["reviewer","berry"]
]);
let nextTint=0;
function personTint(handle){
  const name=String(handle||"").toLowerCase().replace(/^@/,"");
  if(!colorsByGuest.has(name)){
    colorsByGuest.set(name,["blue","berry","iris","teal","indigo","coral"][nextTint++%6]);
  }
  return colorsByGuest.get(name);
}

function switchRoom(next) {
  if (state.activeRoomId) {
    const body = $("humanBody").value;
    if (body) drafts.set(state.activeRoomId, {body, intent:state.activeIntent});
    else drafts.delete(state.activeRoomId);
  }
  state.activeRoomId = next;
  state.activeRoomData = null;
  modalVersion++;
  for (const [button, pending] of writes) button.disabled = pending.has(next);
  renderThinking();
  const draft = drafts.get(next);
  $("humanBody").value = draft?.body || "";
  state.activeIntent = draft?.intent || "proposal";
  $("intentChoice").value=state.activeIntent;
  const picked=document.querySelector('input[name="intentChoice-pick"][value="'+state.activeIntent+'"]');
  if(picked)picked.checked=true;
  updateReply();
}
function showWelcome() {
  roomVersion++;
  $("historyView").hidden=true;
  switchRoom(null);
  $("welcomeStatus").textContent = "";
  globalThis.scrollTo?.(0,0);
  state.selectedGuests.clear();
  renderGuestPicker();
  $("viewWelcome").style.display = "block";
  $("moreActions").open=false;
  fitQuestion();
  $("viewBanquet").style.display = "none";
  renderRail();
}

async function openBanquet(roomId, {background=false}={}) {
  if(!roomId || (background && state.activeRoomId!==roomId))return;
  const version=++roomVersion;
  if(!background && !$("historyView").hidden){
    $("historyView").hidden=true;
    globalThis.scrollTo?.(0,0);
  }
  if (state.activeRoomId !== roomId) {
    switchRoom(roomId);
    // A question addressed to one room must never be sent in the next.
    for (const field of ["invInstruction","invHandle","invModel","pinTarget","pinLines",
      "cruxTitle","cruxProbe","concludeSummary","concludePrecedent","concludeReopen"]) {
      $(field).value = "";
    }
    $("invModelSelect").value = "";
    $("invModel").hidden = true;
    $("viewBanquet").style.display = "none";
    selectPane("discourse");
    $("moreActions").open=false;
    globalThis.scrollTo?.(0,0);
  }
  $("viewWelcome").style.display = "none";
  let data;
  try {
    data = await api("/api/rooms/" + encodeURIComponent(roomId));
  } catch (err) {
    if (state.activeRoomId !== roomId || version!==roomVersion || background) return;
    showWelcome();
    $("welcomeStatus").textContent = err.message;
    return;
  }
  if (roomId !== state.activeRoomId || version!==roomVersion) return;
  if($("historyView").hidden) {
    $("viewBanquet").style.display = "block";
    updateReply();
  }
  state.activeRoomData = data;
  renderBanquet(data);
  renderRail();
}

function renderBanquet(data) {
  const { room, messages, matchingPrecedents } = data;
  const usage = data.usage;
  $("costPanel").hidden = !usage;
  const rows = (usage?.routes || []).map(x => {
    const count = x.metered ? [x.fresh, x.cached, x.output].map(n => n.toLocaleString()).join(" / ") : "Unknown";
    return "<strong>" + esc(x.provider + " · @" + x.handle) + "</strong><br>" + esc(x.model) +
      "<br>" + count + " · " + x.metered + "/" + x.turns + " measured";
  });
  $("routeTotals").innerHTML = rows.join("<hr>") +
    "<p>Fresh / cached / output tokens. Credits unknown.</p>" +
    (usage?.unmeteredPeerPosts || 0) + " unmetered peer posts · " + (usage?.unpublishedCount || 0) +
    " pending or unpublished · " + (usage?.savedBytes || 0) + " prompt bytes saved";
  $("folioGoal").textContent = room.goal;
  $("btnExportMd").href = hosted ? "#" : "/api/rooms/" + encodeURIComponent(room.id) + "/export";

  // Banners
  const paused = Object.values(room.participants || {}).filter((p) => p.quotaState?.status === "paused_quota");
  if (room.status === "paused_quota" || paused.length > 0) {
    $("folioBanner").innerHTML =
      '<div class="banner"><div><strong>Paused on subscription quota</strong> — ' +
      paused.map((p) => "@" + esc(p.handle) + " preserved at #" + esc(p.delivery?.through ?? p.lastSeenSeq) + (p.quotaState?.resetAt ? " (reset " + esc(p.quotaState.resetAt) + ")" : "")).join("; ") +
      '</div><button class="btn btn-sm" id="btnResumeQuota">Resume after reset</button></div>';
    onWrite($("btnResumeQuota"), async () => {
      await api("/api/rooms/" + encodeURIComponent(room.id) + "/resume", { method: "POST", body: JSON.stringify({}) });
      await openBanquet(room.id,{background:true});
    });
  } else {
    $("folioBanner").innerHTML = "";
  }

  // Discourse stream
  if (!messages || messages.length === 0) {
    $("discourseList").innerHTML =
      '<div class="empty-state">Invite a guest or add the first comment below.</div>';
  } else {
    $("discourseList").innerHTML = messages.map((m) => {
      const model = m.provenance?.model && m.provenance.model !== "unknown" ? m.provenance.model : "";
      const revs = (m.revisions || []).map((rv) =>
        '<div class="revision-note"><strong>Changed view:</strong> ' + esc(rv.from) + ' &rarr; ' + esc(rv.to) + ' <em>(' + esc(rv.because) + ')</em></div>'
      ).join("");
      const foot = [];
      if (m.latencyMs) foot.push((m.latencyMs / 1000).toFixed(1) + "s");
      if (m.usage?.inputTokens || m.usage?.outputTokens) {
        const fresh = m.usage.uncachedInputTokens ?? Math.max(0, (m.usage.inputTokens || 0) - (m.usage.cachedInputTokens || 0));
        foot.push(fresh.toLocaleString() + " fresh · " + (m.usage.cachedInputTokens || 0).toLocaleString() + " cached · " + (m.usage.outputTokens || 0).toLocaleString() + " out");
      }
      if (m.provenance?.resumed) foot.push("native thread resumed (" + (m.provenance.deltaCount ?? 0) + " delta)");
      if (m.provenance?.recalledPrecedentIds?.length) foot.push("recalled " + m.provenance.recalledPrecedentIds.join(","));
      if (m.handoffTo) foot.push("floor -> @" + m.handoffTo);

      const facts = ["#" + m.seq, m.intent, m.blindRound ? "Independent" : "", model, ...foot].filter(Boolean).map(esc);
      return '<section class="turn">' +
        '<div class="turn-head"><details class="turn-meta"><summary title="Message details"><span class="turn-handle" data-tone-name="' + personTint(m.from) + '">' + esc(m.from === "human" ? "You" : m.from) + '</span><svg width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></summary>' +
        '<span class="turn-intent">' + facts.join(" · ") + '</span></details></div>' +
        revs +
        '<div class="turn-prose">' + renderMarkdownSafe(m.body) + '</div>' +
      '</section>';
    }).join("");
  }

  renderNotebook(room,messages,matchingPrecedents||[]);
}

function openCruxes(items = []) {
  return items.filter(c => c.status === "open");
}

function renderNotebook(room,messages,related){
  const ledger=room.ledger||{};
  const questions=ledger.cruxes||[];
  const pending=openCruxes(questions);
  const resolved=questions.filter(c=>c.status!=="open");
  const tests=resolved.filter(c=>c.kind!=="value_fork");
  const objections=ledger.objections||[];
  const active=objections.filter(o=>o.status!=="verified");
  const verified=objections.filter(o=>o.status==="verified");
  const guests=Object.values(room.participants||{});
  const pins=room.pins||[];
  const paragraph=(text,cl="note-body")=>text?'<p class="'+cl+'">'+esc(text)+'</p>':"";
  const command=c=>c.probe?'<pre class="note-code">'+esc(c.probe)+'</pre>':"";
  const label=(n,s)=>n+' '+s+(n===1?'':'s');
  if($("openGroup").dataset?.room!==room.id){
    document.querySelectorAll(".notes-index details").forEach(d=>d.open=false);
    $("openGroup").setAttribute("data-room",room.id);
  }

  // A decision may appear in both the ledger and the conversation.
  const decisions=[];
  function decision(text,seq,question){
    text=String(text||"").trim();
    if(!text)return;
    const same=decisions.find(d=>d.text===text&&(!question||!d.question||d.question===question));
    if(same){same.seq=same.seq||seq;same.question=same.question||question;return;}
    decisions.push({text,seq,question});
  }
  // Ledger text can be just the first 140 characters of the actual reply.
  const turns=new Map((messages||[]).map((m,index)=>[m.seq,{message:m,index}]));
  for(const d of ledger.decisions||[]){
    const reply=turns.get(d.seq)?.message;
    if(reply?.intent!=="decision")decision(d.text,d.seq);
  }
  for(const m of messages||[])if(m.intent==="decision")decision(m.body,m.seq);
  for(const c of resolved)if(c.kind==="value_fork")decision(c.resolution?.note||c.title,c.resolution?.seq,c.title);
  $("noteDecisions").hidden=!decisions.length;
  $("decisionHeading").textContent=decisions.length===1?"Decision":"Decisions";
  $("decisionList").innerHTML=decisions.reverse().map(d=>{
    const source=turns.get(d.seq)?.index ?? -1;
    return '<article class="note-entry">'+(d.question!==d.text?paragraph(d.question,"note-meta"):"")+
      paragraph(d.text)+(source>=0?'<button class="note-source" data-turn="'+source+'">View in discussion <span aria-hidden="true">↗</span></button>':"")+'</article>';
  }).join("");
  $("questionHeading").textContent=pending.length===1?"Open question":"Open questions";
  $("marginaliaCruxes").innerHTML=pending.map(c=>{
    const fork=c.kind==="value_fork";
    return '<article class="note-entry">'+paragraph(c.title)+paragraph(c.detail,"note-meta")+command(c)+
      '<button class="note-action" data-resolve-crux="'+esc(c.id)+'">'+(fork?"Record decision":"Record test result")+'</button></article>';
  }).join("")||paragraph(decisions.length?"No open questions.":"Add a question to track a decision or a test.","note-meta");
  $("marginaliaCruxes").querySelectorAll("[data-resolve-crux]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const c=pending.find(x=>x.id===btn.dataset.resolveCrux);
      if(!c)return;
      $("resolveTitle").textContent=btn.textContent;
      $("resolveLabel").textContent=c.title;
      $("resolveAnswer").placeholder=c.kind==="value_fork"?"What did you decide?":"What did the test show?";
      $("resolveAnswer").value="";
      $("resolutionForm").dataset.crux=c.id;
      $("resolutionForm").dataset.room=room.id;
      openModal("modalResolve");
    });
  });

  const objectionRow=o=>{
    const next=({open:"agreed",agreed:"probed",probed:"verified"})[o.status];
    return '<article class="note-entry">'+paragraph(o.text)+paragraph([o.id,o.severity,o.status].filter(Boolean).join(" · "),"note-meta")+
      paragraph(o.resolution?.note,"note-meta")+(next?'<button class="note-action" data-promote-obj="'+esc(o.id)+'" data-next="'+next+'">Mark '+next+'</button>':"")+'</article>';
  };
  $("objectionsGroup").hidden=!active.length;
  $("objCounts").textContent=active.length;
  $("marginaliaObjections").innerHTML=active.map(objectionRow).join("");
  $("marginaliaObjections").querySelectorAll("[data-promote-obj]").forEach(btn=>onWrite(btn,async()=>{
    const next=btn.dataset.next;
    await api("/api/rooms/"+encodeURIComponent(room.id)+"/objections/"+encodeURIComponent(btn.dataset.promoteObj),{
      method:"POST",body:JSON.stringify({status:next,note:"Marked "+next+" by host"})
    });
    await openBanquet(room.id,{background:true});
  }));

  $("testGroup").hidden=!tests.length;
  $("testCount").textContent=tests.length;
  $("testList").innerHTML=tests.map(c=>'<article class="note-entry">'+paragraph(c.title)+paragraph(c.resolution?.note,"note-result")+
    paragraph([c.id,c.detail].filter(Boolean).join(" · "),"note-meta")+command(c)+'</article>').join("");
  $("verifiedGroup").hidden=!verified.length;
  $("verifiedCount").textContent=verified.length;
  $("verifiedList").innerHTML=verified.map(objectionRow).join("");
  $("blockPrecedents").hidden=!related.length;
  $("precedentCount").textContent=related.length;
  $("marginaliaPrecedents").innerHTML=related.map(p=>'<article class="note-entry">'+paragraph(p.decision)+
    paragraph([p.id,p.reopeningCondition?"Revisit if "+p.reopeningCondition:""].filter(Boolean).join(" · "),"note-meta")+'</article>').join("");

  $("guestGroup").hidden=!guests.length;
  $("guestCount").textContent=guests.length;
  $("marginaliaGuests").innerHTML=guests.map(g=>{
    const model=g.model&&g.model!=="unknown"&&g.model!=="human"?g.model:"";
    const seen=g.delivery?.through ?? g.lastSeenSeq;
    return '<div class="note-person"><span data-tone-name="'+personTint(g.handle)+'">'+esc(g.handle==="human"?"You":g.handle)+'</span>'+
      '<span>'+esc([model,label(g.turns||0,"turn"),seen?"Seen #"+seen:""].filter(Boolean).join(" · "))+'</span></div>';
  }).join("");
  const notes=(messages||[]).map((m,i)=>({m,i})).filter(({m})=>m.intent==="fyi"||m.intent==="note");
  $("pinGroup").hidden=!pins.length&&!notes.length;
  $("btnPinModal").hidden=pins.length+notes.length>0;
  $("marginaliaPins").innerHTML=pins.map(p=>'<article class="note-entry">'+paragraph(p.kind==="note" ? p.content||p.label : p.label||p.relPath)+
    paragraph([p.id,p.kind==="file"?p.lines:null,p.sha256?.slice(0,7)].filter(Boolean).join(" · "),"note-meta")+'</article>').join("")+
    notes.map(({m,i})=>'<article class="note-entry">'+paragraph(m.body)+
      '<button class="note-source" data-turn="'+i+'">'+esc(m.from==="human"?"You":m.from)+' · View in discussion <span aria-hidden="true">↗</span></button></article>').join("");
  document.querySelectorAll(".notebook [data-turn]").forEach(btn=>btn.addEventListener("click",()=>{
    const turn=$("discourseList").querySelectorAll(".turn")[Number(btn.dataset.turn)];
    if(!turn)return;
    selectPane("discourse");
    turn.tabIndex=-1;
    turn.focus({preventScroll:true});
    turn.scrollIntoView({block:"center",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
  }));

}
$("btnMorePins").addEventListener("click",()=>openModal("modalPin"));
onWrite($("resolutionForm"),async(roomId,isCurrent)=>{
  const {room,crux}=$("resolutionForm").dataset;
  const c=state.activeRoomData?.room?.ledger?.cruxes?.find(item=>item.id===crux);
  const resolution=$("resolveAnswer").value.trim();
  if(!resolution||room!==roomId||!c||c.status!=="open")return;
  const fork=c.kind==="value_fork";
  await api("/api/rooms/"+encodeURIComponent(room)+"/cruxes/"+encodeURIComponent(crux)+"/resolve",{
    method:"POST",body:JSON.stringify({resolution,status:fork?"decided":"probed"})
  });
  if(isCurrent() && $("resolveAnswer").value.trim()===resolution)closeModal("modalResolve");
  await openBanquet(room,{background:true});
  if(!isCurrent() || $("resolveAnswer").value.trim()!==resolution)return;
  if(!fork)$("testGroup").open=true;
  const target=fork?$("noteDecisions"):$("testGroup");
  target.tabIndex=-1;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:"nearest"});
},"submit");

// Modals
let returnTo, modalVersion=0;
function openModal(id) {
  modalVersion++;
  returnTo=document.activeElement;
  $(id).classList.add("open");
  $(id).querySelector?.('input[type="radio"]:checked,input[type="text"],input[type="checkbox"],textarea,button')?.focus({preventScroll:true});
}
function closeModal(id) {
  $(id).classList.remove("open");
  returnTo?.focus?.();
}
document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => closeModal(btn.dataset.close));
});

// Event Wiring
let historyOffset=0;
function showHistory(){
  if(!$("historyView").hidden)return;
  historyOffset=globalThis.scrollY||0;
  $("historyFilter").value="";
  $("historyView").hidden=false;
  $("viewWelcome").style.display="none";
  $("viewBanquet").style.display="none";
  $("moreActions").open=false;
  renderHistory();
  globalThis.scrollTo?.(0,0);
  $("btnCloseRail").focus({preventScroll:true});
}
function hideHistory(){
  if($("historyView").hidden)return;
  $("historyView").hidden=true;
  $(state.activeRoomId?"viewBanquet":"viewWelcome").style.display="block";
  if(state.activeRoomId)updateReply();
  globalThis.scrollTo?.(0,historyOffset);
  $(state.activeRoomId?"trigger":"btnToggleRail").focus({preventScroll:true});
}
function newDiscussion(){
  showWelcome();
  $("newGoal").focus({preventScroll:true});
}
$("brandHome").addEventListener("click",e=>{e.preventDefault();showWelcome();});
$("btnNewBanquet").addEventListener("click",newDiscussion);
$("btnMobileNew").addEventListener("click",newDiscussion);
$("btnToggleRail").addEventListener("click",showHistory);
$("btnCloseRail").addEventListener("click",hideHistory);
document.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    const scope = document.querySelector(".modal-backdrop.open");
    if(scope){
      const all = [...scope.querySelectorAll('button:not(:disabled),a[href],textarea,input:not([type="radio"]),input[type="radio"]:checked,summary')].filter(el=>el.getClientRects().length);
      const next = e.shiftKey ? all[0] : all[all.length-1];
      if(next && document.activeElement===next){e.preventDefault();(e.shiftKey?all[all.length-1]:all[0]).focus();}
    }
  }
  if (e.key === "Escape") {
    if($("palette").open)return;
    const dialogs=document.querySelectorAll(".modal-backdrop.open");
    if(dialogs.length)dialogs.forEach(m=>closeModal(m.id));
    else hideHistory();
  }
});


function selectPane(name) {
  $("banquetShell").setAttribute("data-pane",name);
  document.querySelectorAll(".mobile-tab").forEach(tab=>{
    const selected=tab.dataset.pane===name;
    tab.classList.toggle("active",selected);
    tab.setAttribute("aria-pressed",String(selected));
  });
}
document.querySelectorAll(".mobile-tab").forEach(tab=>tab.addEventListener("click",()=>selectPane(tab.dataset.pane)));
$("intentChoice").addEventListener("change",()=>{state.activeIntent=$("intentChoice").value;});
function updateReply(){
  const field=$("humanBody");
  if(field.scrollHeight){
    field.style.height="32px";
    field.style.height=Math.min(204,Math.max(32,field.scrollHeight))+"px";
  }
  $("btnPostHuman").classList.toggle("ready",!!field.value.trim());
}
$("humanBody").addEventListener("input",updateReply);
document.addEventListener("click",event=>{
  const more=$("moreActions");
  if(!more.contains(event.target)||event.target.closest(".action-list"))more.open=false;
  document.querySelectorAll(".turn-meta[open]").forEach(el=>{if(!el.contains(event.target))el.open=false;});
});
document.addEventListener("keydown",event=>{
  if(event.key==="Escape") document.querySelectorAll(".turn-meta[open]").forEach(el=>el.open=false);
  if(event.key==="Escape" && $("moreActions").open) {
    $("moreActions").open=false;
    $("moreActions").querySelector("summary").focus();
  }
});
// Take a seat -> Host a banquet (+ optional Pin + optional Blind Round 1)
$("btnTakeSeat").addEventListener("click", async () => {
  const goal = $("newGoal").value.trim();
  if ($("btnTakeSeat").disabled) return;
  if (!goal) { $("newGoal").focus(); return; }
  $("welcomeStatus").textContent = "";
  const pinFile = $("newPinFile").value.trim();
  const requestedGuests = $("optBlindStart").checked ? [...state.selectedGuests] : [];
  const allowG1Credits = requestedGuests.includes("antigravity") && $("startCredits").checked === true;
  const allowClaudeWeb = requestedGuests.includes("claude") && $("startClaudeWeb").checked === true;
  if (!confirmCredits(allowG1Credits) || !confirmClaudeWeb(allowClaudeWeb)) return;
  $("startCredits").checked = false;
  $("startClaudeWeb").checked = false;
  renderCost();
  $("btnTakeSeat").disabled = true;
  const version = roomVersion;
  let created;
  try {
    const { room } = await api("/api/rooms", {
      method: "POST",
      body: JSON.stringify({
        goal,
        mode: $("newMode").value,
        workspace: $("newWorkspace").value.trim() || undefined,
      }),
    });

    if (pinFile) {
      await api("/api/rooms/" + encodeURIComponent(room.id) + "/pin", {
        method: "POST",
        body: JSON.stringify({ kind: "file", target: pinFile }),
      });
    }
    if (version !== roomVersion || !$("historyView").hidden) return;
    if ($("newGoal").value.trim() === goal) $("newGoal").value = "";
    if ($("newPinFile").value.trim() === pinFile) $("newPinFile").value = "";
    fitQuestion();
    created = room.id;
    await openBanquet(room.id);
  } catch (err) {
    if (version === roomVersion) $("welcomeStatus").textContent = err.message;
    return;
  } finally {
    $("btnTakeSeat").disabled = false;
  }
  if (requestedGuests.length && created === state.activeRoomId) {
    await inviteBlind(requestedGuests, allowG1Credits, allowClaudeWeb);
  }
});

// Human speak
onWrite($("btnPostHuman"), async target => {
  const original = $("humanBody").value;
  const body = original.trim();
  if (!body) return;
  const intent = state.activeIntent;
  await api("/api/rooms/" + encodeURIComponent(target) + "/messages", {
    method: "POST",
    body: JSON.stringify({ from: "human", intent, body }),
  });
  const draft = drafts.get(target);
  if (draft?.body === original && draft.intent === intent) drafts.delete(target);
  if (target === state.activeRoomId && $("humanBody").value === original && state.activeIntent === intent) $("humanBody").value = "";
  await openBanquet(target,{background:true});
});

// Invite Guest Modal
let modelRequest = 0;
let modelRuntime = null;
function renderModelChoices(models) {
  const field = $("invModel");
  const picker = $("invModelSelect");
  const previous = field.value;
  const custom = picker.value === "__custom";
  picker.innerHTML = '<option value="">Client default</option>' + models.map(m =>
    '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>').join("") +
    '<option value="__custom">Enter model ID…</option>';
  const known = models.some(m => m.id === previous);
  picker.value = custom || (previous && !known) ? "__custom" : known ? previous : "";
  field.hidden = picker.value !== "__custom";
}
async function loadModelChoices(refresh = false) {
  const runtime = $("invRuntime").value;
  const token = ++modelRequest;
  if (modelRuntime !== runtime) {
    modelRuntime = runtime;
    renderModelChoices([]);
  }
  $("invModelSelect").disabled = isDsh(runtime);
  if (isDsh(runtime)) {
    $("invModel").value = $("invModelSelect").value = "";
    $("invModel").hidden = $("invModelRefresh").disabled = true;
    $("invModelStatus").textContent = "Uses the model in your DSH headless profile.";
    return;
  }
  if (community.includes(runtime)) {
    $("invModelStatus").textContent = "Use the guest default or enter a model ID.";
    $("invModelRefresh").disabled = true;
    return;
  }
  $("invModelStatus").textContent = "Checking client models…";
  $("invModelRefresh").disabled = true;
  try {
    const data = await api("/api/models", { method: "POST", body: JSON.stringify({runtime, refresh}) });
    if (token !== modelRequest || runtime !== $("invRuntime").value) return;
    renderModelChoices(Array.isArray(data.models) ? data.models : []);
    $("invModelStatus").textContent = data.note || "Use client default or enter an ID.";
  } catch {
    if (token !== modelRequest) return;
    $("invModelStatus").textContent = "Could not read the client catalog. Enter a model ID.";
  } finally {
    if (token === modelRequest) $("invModelRefresh").disabled = false;
  }
}
$("invModelSelect").addEventListener("change", () => {
  const value = $("invModelSelect").value;
  $("invModel").hidden = value !== "__custom";
  $("invModel").value = value === "__custom" ? "" : value;
  if (value === "__custom") $("invModel").focus();
});
$("invModelRefresh").addEventListener("click", () => loadModelChoices(true));
function showRoute() {
  const rt = $("invRuntime").value;
  $("invCreditsRow").hidden = rt !== "antigravity";
  if (rt !== "antigravity") $("invCredits").checked = false;
  $("invClaudeWebRow").hidden = rt !== "claude";
  if (rt !== "claude") $("invClaudeWeb").checked = false;
  $("invRoute").textContent = isDsh(rt) ? dshNote : community.includes(rt)
    ? (rt === "echo" ? "Local demo with scripted replies." : "Community CLI. Check your client login and billing before inviting.")
    : rt === "antigravity"
    ? "Uses Google quota, including for Claude."
    : rt === "claude" ? "Uses your Anthropic account."
    : "Uses your Codex account.";
}
$("invRuntime").addEventListener("change", () => {
  $("invHandle").value = $("invModel").value = "";
  $("invModelSelect").value = "";
  showRoute();
  loadModelChoices();
});
$("btnInviteModal").addEventListener("click", () => {
  if (!state.activeRoomId) return;
  $("mcpCopyPrompt").textContent =
    'Use the symposion MCP server to join banquet "' + state.activeRoomId + '":\n' +
    '1) symposion_join(room_id="' + state.activeRoomId + '", handle="claude", vendor="anthropic", runtime="claude", surface="claude-desktop-mcp")\n' +
    '2) For blind Round 1, inspect pinned files with symposion_read_pin BEFORE calling symposion_read.\n' +
    '3) Post with symposion_post(room_id="' + state.activeRoomId + '", from="claude", intent="proposal", blind_round=true, ...)';
  $("invCredits").checked = false;
  $("invClaudeWeb").checked = false;
  showRoute();
  openModal("modalInvite");
  loadModelChoices();
  const body=$("invExtra").closest?.(".invite-body");
  if(body)body.scrollTop=0;
});

$("btnConfirmInvite").addEventListener("click", async () => {
  if (!state.activeRoomId) return;
  const runtime = $("invRuntime").value;
  const handle = $("invHandle").value.trim() || null;
  const model = $("invModel").value.trim() || null;
  const instruction = $("invInstruction").value.trim() || null;
  if (runtime === "claude" && /fable/i.test(model || "") && !confirm("Claude Fable may consume Anthropic usage credits in non-interactive mode. Continue?")) return;
  const blindRound = $("invBlind").checked;
  const noPrecedents = $("invNoPrec").checked;
  const remembered = state.activeRoomData?.room?.participants?.[(handle || runtime).replace(/^@/, "").toLowerCase()]?.model;
  const cross = runtime === "antigravity" && /claude|anthropic|sonnet|haiku|opus/i.test([handle, model, blindRound ? "" : remembered].join(" "));
  if (cross && !confirm("Run Claude through Google Antigravity? This uses Google quota. Cancel to choose Claude Code instead.")) return;
  const allowG1Credits = runtime === "antigravity" && $("invCredits").checked === true;
  const allowClaudeWeb = runtime === "claude" && $("invClaudeWeb").checked === true;
  if (!confirmCredits(allowG1Credits) || !confirmClaudeWeb(allowClaudeWeb)) return;
  $("invCredits").checked = false;
  $("invClaudeWeb").checked = false;
  const compact = $("invCompact").checked;
  closeModal("modalInvite");
  await inviteGuests([handle || runtime], "summon", {
    runtime, handle, model, instruction, blindRound, noPrecedents, compact,
    allowClaudeViaGoogle: cross, allowG1Credits, allowClaudeWeb, effort: model ? null : "low",
  });
});

function inviteBlind(guests, allowG1Credits, allowClaudeWeb) {
  return inviteGuests(guests, "blind", { guests, effort: "low", allowG1Credits, allowClaudeWeb });
}

async function inviteGuests(guests, route, body) {
  const request = startThinking(guests);
  const version = modalVersion;
  try {
    const result = await api("/api/rooms/" + encodeURIComponent(request.roomId) + "/" + route, {
      method: "POST", body: JSON.stringify(body),
    });
    if (request.roomId !== state.activeRoomId) return;
    if (route === "blind") {
      const problems = result.errors.map(x => x.error);
      for (const x of result.results) if (x.mode === "paused_quota") problems.push("@" + x.handle + " quota paused.");
      if (problems.length) alert(problems.join("\n"));
    } else if (result.mode === "paused_quota") alert("Quota paused. No other client was used.");
    else if (version === modalVersion && $("invInstruction").value.trim() === body.instruction) $("invInstruction").value = "";
  } catch (err) {
    if (request.roomId === state.activeRoomId) alert(err.message);
  } finally {
    state.invitations.delete(request);
    if (request.roomId === state.activeRoomId) {
      renderThinking();
      await openBanquet(request.roomId,{background:true});
    }
  }
}
// Run Blind Round button
$("btnRunBlind").addEventListener("click", () => {
  if (!state.activeRoomId) return;
  const clients = [["codex","OpenAI · Codex"],["claude","Anthropic · Claude Code"],
    ["antigravity","Google · Antigravity (Default)"]].filter(([k]) => state.doctor?.runtimes?.[k]?.canSummon);
  for (const id of community) clients.push([id, isDsh(id) ? "DeepSeek · " + dshNote : id === "echo" ? "echo · local demo" : id + " (community)"]);
  $("blindChoices").innerHTML = clients.map(([key, label]) =>
    '<label class="check-inline" style="display:flex;margin-bottom:12px"><input type="checkbox" value="' +
    esc(key) + '" /><span>' + esc(label) + '</span></label>').join("") || "No ready CLIs. Use Invite a guest to join through MCP.";
  $("btnConfirmBlind").disabled = true;
  $("btnConfirmBlind").textContent = "Choose guests";
  $("blindCreditsRow").hidden = true;
  $("blindCredits").checked = false;
  $("blindClaudeWebRow").hidden = true;
  $("blindClaudeWeb").checked = false;
  openModal("modalBlind");
});
function chosenClients() {
  return [...$("blindChoices").querySelectorAll("input:checked")].map(el => el.value);
}
$("blindChoices").addEventListener("change", () => {
  const chosen = chosenClients();
  const count = chosen.length;
  $("blindCreditsRow").hidden = !chosen.includes("antigravity");
  if (!chosen.includes("antigravity")) $("blindCredits").checked = false;
  $("blindClaudeWebRow").hidden = !chosen.includes("claude");
  if (!chosen.includes("claude")) $("blindClaudeWeb").checked = false;
  $("btnConfirmBlind").disabled = count === 0;
  $("btnConfirmBlind").textContent = count ? "Invite " + count + (count === 1 ? " guest" : " guests") : "Choose guests";
});
$("btnConfirmBlind").addEventListener("click", async () => {
  const guests = chosenClients();
  if (!state.activeRoomId || !guests.length || $("btnConfirmBlind").disabled) return;
  const allowG1Credits = guests.includes("antigravity") && $("blindCredits").checked === true;
  const allowClaudeWeb = guests.includes("claude") && $("blindClaudeWeb").checked === true;
  if (!confirmCredits(allowG1Credits) || !confirmClaudeWeb(allowClaudeWeb)) return;
  $("blindCredits").checked = false;
  $("blindClaudeWeb").checked = false;
  $("btnConfirmBlind").disabled = true;
  closeModal("modalBlind");
  await inviteBlind(guests, allowG1Credits, allowClaudeWeb);
});

// Conclude Modal
$("btnConcludeModal").addEventListener("click", () => {
  if (!state.activeRoomData) return;
  const res = state.activeRoomData.room.typedResidue || {};
  $("concludeResidueSummary").innerHTML =
    "<strong>Still open</strong> " +
    openCruxes(res.valueForks).length + " decisions · " +
    openCruxes(res.empiricalProbes).length + " tests · " +
    (res.openObjections?.length || 0) + " Open Objection(s) · " +
    (res.unverifiedAgreements?.length || 0) + " Agreed (unverified)";
  openModal("modalConclude");
});

// A slow response must not dismiss a reopened dialog or erase a new draft.
function saveModal(button, modal, route, fields, payload) {
  onWrite($(button), async (roomId, isCurrent) => {
    const values = fields.map(id => $(id).value);
    const body = payload(...values.map(value => value.trim()));
    if (!body) return;
    await api("/api/rooms/" + encodeURIComponent(roomId) + "/" + route, {
      method: "POST", body: JSON.stringify(body),
    });
    if (isCurrent() && fields.every((id, i) => $(id).value === values[i])) {
      for (const id of fields) $(id).value = "";
      closeModal(modal);
    }
    if (route === "conclude") await loadRoomsAndPrecedents();
    await openBanquet(roomId,{background:true});
  });
}

saveModal("btnConfirmConclude", "modalConclude", "conclude",
  ["concludeSummary","concludePrecedent","concludeReopen"], (summary, decision, reopeningCondition) => ({
    summary, precedent: decision ? { decision, reopeningCondition } : null,
  }));

// Add Crux Modal
$("btnAddCrux").addEventListener("click", () => openModal("modalCrux"));
saveModal("btnSaveCrux", "modalCrux", "cruxes", ["cruxTitle","cruxProbe"], (title, probe) =>
  title && { kind: $("cruxKind").value, title, probe: probe || null });

// Pin Modal
$("btnPinModal").addEventListener("click", () => openModal("modalPin"));
saveModal("btnSavePin", "modalPin", "pin", ["pinTarget","pinLines"], (target, lines) => {
  const kind = $("pinKind").value;
  return target && { kind, target, note: kind === "note" ? target : null, lines: lines || null };
});

// Show the plan before offering to modify desktop settings.
function renderClients(){
  const runtimes=state.doctor?.runtimes||{};
  const names={codex:"Codex",claude:"Claude Code",antigravity:"Antigravity"};
  $("clientStatus").innerHTML=Object.entries(names).map(([id,name])=>{
    const client=runtimes[id];
    const status=client?.canSummon?"Ready":client?.binary?"Check login":"CLI not found";
    return "<div>"+name+"<span>"+status+"</span></div>";
  }).join("");
}
let setupVersion=0;
async function setup(apply){
  const version=++setupVersion;
  const button=$("btnApplySetup");
  button.disabled=true;
  $("setupPreview").textContent=apply?"Applying settings…":"Checking client settings…";
  try{
    const res=await api("/api/setup",{method:"POST",body:JSON.stringify({apply})});
    if(version!==setupVersion)return;
    $("setupPreview").textContent=[
      (apply?"Applied":"Preview")+" · "+res.baseDir,
      ...res.actions.map(a=>a.client+" · "+a.action+"\n"+a.path+(a.backup?"\nBackup saved":"")),
      ...(apply?res.nextSteps:[])
    ].join("\n\n");
    button.disabled=apply;
    button.hidden=apply||!$("setupDetails").open;
    if(res.doctor){state.doctor=res.doctor;renderClients();renderGuestPicker();}
  }catch(err){
    if(version===setupVersion)$("setupPreview").textContent=err.message;
  }
}
$("btnOpenSetup").addEventListener("click",()=>{
  $("setupDetails").open=false;
  $("btnApplySetup").hidden=true;
  renderClients();
  openModal("modalSetup");
  setup(false);
});
$("setupDetails").addEventListener("toggle",()=>{
  $("btnApplySetup").hidden=!$("setupDetails").open||$("btnApplySetup").disabled;
});
$("btnApplySetup").addEventListener("click",()=>{
  if(!$("btnApplySetup").disabled&&$("setupDetails").open)setup(true);
});

const root = document.documentElement;
root.dataset.tone = matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "day";
/* Circular transition adapted from asyuzual.com and antfu.me (credit @hooray).
MIT License

Copyright (c) 2020-2021 Anthony Fu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
let nextTone=root.dataset.tone;
let changingTone;
$("tone").addEventListener("click",event=>{
  const dark=nextTone!=="night";
  nextTone=dark?"night":"day";
  const apply=()=>{root.dataset.tone=nextTone;};
  if(changingTone)changingTone.skipTransition();
  if(!document.startViewTransition || typeof root.animate!=="function" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches || matchMedia("(pointer: coarse)").matches) {
    apply();return;
  }
  const rect=$("tone").getBoundingClientRect();
  const x=event.detail?event.clientX:rect.left+rect.width/2;
  const y=event.detail?event.clientY:rect.top+rect.height/2;
  const radius=Math.hypot(Math.max(x,innerWidth-x), Math.max(y,innerHeight-y));
  const circle=r=>"circle("+r+"px at "+x+"px "+y+"px)";
  const clips=[circle(0),circle(radius)];
  let transition;
  try {changingTone=transition=document.startViewTransition(apply);}
  catch {apply();return;}
  transition.ready.then(()=>{
    if(changingTone!==transition)return;
    root.animate({clipPath:dark?clips.reverse():clips}, {
      duration:395, easing:"ease-out", fill:"forwards",
      pseudoElement:dark?"::view-transition-old(root)":"::view-transition-new(root)"
    });
  }).catch(()=>transition.skipTransition());
  const finish=()=>{if(changingTone===transition){changingTone=null;apply();}};
  transition.finished.then(finish,finish);
});
$("options").addEventListener("click",()=>{
  const fileBox=$("files");
  fileBox.hidden=!fileBox.hidden;
  $("options").setAttribute("aria-expanded",String(!fileBox.hidden));
});
$("backHome").addEventListener("click",showWelcome);
const palette=$("palette"),query=$("query"),picks=$("picks");
const mac=/Mac|iPad|iPhone/.test(globalThis.navigator?.platform || "");
$("keyHint").textContent=mac?"⌘K":"Ctrl K";
$("btnTakeSeat").title=mac?"Start discussion (⌘ Return)":"Start discussion (Ctrl Enter)";
$("trigger").title="Search and commands ("+$("keyHint").textContent+")";
let current=0, choices=[];
function actions(){
  const actions=[
    ["New discussion","Action",()=>$("btnMobileNew").click()],
    ...state.rooms.map(room=>[room.goal,"Discussion",()=>openBanquet(room.id),room.id]),
    ["Switch theme","Action",()=>$("tone").click()],
    ["History","Action",()=>$("btnToggleRail").click()],
    ["Connections","Action",()=>$("btnOpenSetup").click()],
  ];
  if(state.activeRoomId && $("historyView").hidden)actions.push(["Invite a guest","Action",()=>$("btnInviteModal").click()],
    ["Notes and decisions","Action",()=>document.querySelector(".mobile-tab[data-pane=marginalia]").click()],
    ["Conclude discussion","Action",()=>$("btnConcludeModal").click()],
    ["Blind review","Action",()=>$("btnRunBlind").click()],
    ["Export discussion","Action",()=>$("btnExportMd").click()]);
  return actions;
}
function markChoice(position){
  if(!choices.length)return;
  current=(position+choices.length)%choices.length;
  for(const opt of picks.querySelectorAll(".pick-row"))opt.setAttribute("aria-selected",String(Number(opt.dataset.idx)===current));
  query.setAttribute("aria-activedescendant","item-"+current);
  document.getElementById("item-"+current)?.scrollIntoView?.({block:"nearest"});
}
function pick(i){
  const action=choices[i]?.[2];
  if(action){palette.close();action();}
}
function filterChoices(){
  const terms=query.value.trim().toLowerCase().split(/\s+/);
  choices=actions().filter(([title,,,id])=>terms.every(term=>title.toLowerCase().includes(term)) || (id&&searchHit(query,id)));
  picks.innerHTML=choices.map(([title,type],i)=>{
    const isNew=type==="Action"&&title==="New discussion";
    const start=!isNew&&choices[i-1]?.[1]!==type;
    const heading=start?'<div role="presentation" class="pick-group">'+(type==="Discussion"?"Discussions":"Commands")+'</div>':"";
    return heading+'<button role="option" tabindex="-1" id="item-'+i+'" class="pick-row" '+(isNew?'data-new ':'')+'data-idx="'+i+'"><span>'+esc(title)+'</span></button>';
  }).join("")||'<div class="no-result">No matches</div>';
  picks.scrollTop=0;
  picks.querySelectorAll(".pick-row").forEach(el=>{
    el.addEventListener("pointermove",()=>markChoice(Number(el.dataset.idx)));
    el.addEventListener("click",()=>pick(Number(el.dataset.idx)));
  });
  if(choices.length){markChoice(0);picks.scrollTop=0;}
  else query.removeAttribute("aria-activedescendant");
}
function openSearch(){
  if(palette.open){palette.close();return;}
  if(document.querySelector(".modal-backdrop.open"))return;
  query.value="";
  palette.showModal();
  query.setAttribute("aria-expanded","true");
  filterChoices();query.focus();
}
$("trigger").addEventListener("click",openSearch);
$("exitSearch").addEventListener("click",()=>palette.close());
palette.addEventListener("close",()=>query.setAttribute("aria-expanded","false"));
palette.addEventListener("click",e=>{if(e.target===palette)palette.close()});
query.addEventListener("input",filterChoices);
query.addEventListener("keydown",e=>{
  if(e.isComposing)return;
  if(e.key==="Enter"){e.preventDefault();pick(current);}
  if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();markChoice(current+(e.key==="ArrowDown"?1:-1));}
});
document.addEventListener("keydown",e=>{
  if(e.key.toLowerCase()==="k"&&(e.metaKey||e.ctrlKey)&&!e.isComposing){
    e.preventDefault();openSearch();
  }
});
function fitQuestion(){
  const box=$("newGoal");
  if(box.value.trim()) $("welcomeStatus").textContent="";
  $("btnTakeSeat").classList.toggle("ready",Boolean(box.value.trim()));
  box.style.height="auto";
  box.style.height=Math.min(230,Math.max(48,box.scrollHeight+2))+"px";
}
$("newGoal").addEventListener("input", fitQuestion);
for (const [box,button] of [["newGoal","btnTakeSeat"],["humanBody","btnPostHuman"]]){
  $(box).addEventListener("keydown", e=>{
    if(e.key==="Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing){
      e.preventDefault();
      $(button).click();
    }
  });
}

// Keep full transcripts on the server. Only matching ids come back for a typed query.
const matchesByField=new Map();
function searchHit(field,id){
  const hit=matchesByField.get(field);
  return hit?.term===field.value.trim() && hit.ids.has(id);
}
function searchMessages(field,render){
  const previous=matchesByField.get(field);
  clearTimeout(previous?.timer);
  const term=field.value.trim();
  const request={term,ids:new Set()};
  matchesByField.set(field,request);
  if(!term)return;
  request.timer=setTimeout(async()=>{
    try{
      const result=await api("/api/search",{method:"POST",body:JSON.stringify({query:term})});
      if(matchesByField.get(field)!==request || field.value.trim()!==term)return;
      request.ids=new Set(result.ids);
      if(request.ids.size)render();
    }catch(err){
      if(matchesByField.get(field)===request)console.warn("Message search unavailable",err.message);
    }
  },140);
}
$("historyFilter").addEventListener("input",()=>searchMessages($("historyFilter"),renderHistory));
query.addEventListener("input",()=>searchMessages(query,filterChoices));

// HTTP writes and external CLI/MCP changes can arrive together.
let refreshTimer, refreshActive=false;
function scheduleRefresh(active){
  refreshActive = refreshActive || active;
  if(refreshTimer)return;
  refreshTimer=setTimeout(async()=>{
    const refresh=refreshActive;
    refreshTimer=null;
    refreshActive=false;
    const room=state.activeRoomId;
    try{
      await loadRoomsAndPrecedents();
      if(refresh && room && room===state.activeRoomId && state.activeRoomData)await openBanquet(room,{background:true});
      if(!$("historyView").hidden)searchMessages($("historyFilter"),renderHistory);
      if(palette.open){filterChoices();searchMessages(query,filterChoices);}
    } catch(err){console.warn("Could not refresh discussions",err.message);}
  },80);
}
function loadSalon() {
  return Promise.all([loadDoctor(false),loadRoomsAndPrecedents()]).catch(error=>{
    $("welcomeStatus").textContent=error.message;
  });
}
if (!hosted) {
const es=new EventSource("/api/events");
es.addEventListener("hello",()=>scheduleRefresh(true));
es.addEventListener("rooms_updated",event=>{
  const updated=JSON.parse(event.data).rooms.find(r=>r.id===state.activeRoomId);
  const existing=state.activeRoomData?.room;
  scheduleRefresh(Boolean(updated && (updated.updatedAt!==existing?.updatedAt || updated.seq!==existing?.seq)));
});
es.addEventListener("precedents_updated",()=>scheduleRefresh(true));
es.addEventListener("room_updated",event=>{
  scheduleRefresh(JSON.parse(event.data).roomId===state.activeRoomId);
});
loadSalon();
}

else {
  $("hybridGate").hidden=false;
  // EventSource cannot attach a bearer header; keep all hosted traffic authenticated.
  let activePoll = false;
  async function pollCompanion() {
    if (!companionToken || activePoll) return;
    activePoll = true;
    try {
      const room = state.activeRoomId;
      const previous = state.activeRoomData?.room;
      await loadRoomsAndPrecedents();
      const current = state.rooms.find(r => r.id === room);
      if (room && room === state.activeRoomId && current &&
          (current.seq !== previous?.seq || current.updatedAt !== previous?.updatedAt || current.status !== previous?.status))
        await openBanquet(room,{background:true});
      if (!$("historyView").hidden) searchMessages($("historyFilter"),renderHistory);
      if (palette.open) { filterChoices(); searchMessages(query,filterChoices); }
      $("hybridDisconnect").textContent = "Disconnect";
    } catch { $("hybridDisconnect").textContent = "Offline · Disconnect"; }
    finally { activePoll = false; }
  }
  $("hybridConnect").addEventListener("click", async () => {
    const button = $("hybridConnect"), status = $("hybridStatus");
    button.disabled = true;
    try {
      const health = await api("/api/hybrid/health");
      const protocol = Number(document.documentElement.dataset.protocol);
      if (health.protocol !== protocol) throw new Error("Companion " + health.version + " is incompatible. Update both Salon and Companion.");
      const data = await api("/api/hybrid/pair",{method:"POST",body:JSON.stringify({code:$("hybridCode").value.trim(),protocol})});
      if (data.protocol !== protocol || !/^[a-f0-9]{64}$/.test(data.token)) throw new Error("Unexpected pairing response");
      companionToken = data.token;
      $("hybridCode").value = "";
      const adapters = await api("/api/hybrid/adapters");
      const group = document.querySelector('[data-for="invRuntime"]');
      for (const id of adapters.ids) {
        if (!/^[a-z0-9_-]{1,64}$/.test(id) || community.includes(id)) continue;
        const label = document.createElement("label"), input = document.createElement("input"), span = document.createElement("span");
        label.className="choice";input.type="radio";input.name="invRuntime-pick";input.value=id;input.dataset.community=adapters.vendors?.[id] || "";
        span.textContent=input.dataset.community==="deepseek"?"DeepSeek (DSH)":id+" (community)";label.append(input,span);group.append(label);community.push(id);
      }
      document.documentElement.dataset.paired="1";
      $("hybridGate").hidden=true;
      $("hybridDisconnect").hidden=false;
      await loadSalon();
      setInterval(pollCompanion,2500);
    } catch (error) {
      if (companionToken) { try { await api("/api/hybrid/disconnect",{method:"POST",body:"{}"}); } catch {} companionToken=""; }
      status.textContent = error instanceof TypeError
        ? "Cannot reach Companion. Start it, allow local-network access in your browser, or use the local Salon."
        : error.message;
    } finally {button.disabled=false;}
  });
  $("hybridCode").addEventListener("keydown", e=>{if(e.key==="Enter") $("hybridConnect").click();});
  $("hybridDisconnect").addEventListener("click",async()=>{
    try { await api("/api/hybrid/disconnect",{method:"POST",body:"{}"}); }
    catch { /* Browser still forgets the token; local /pair can revoke it. */ }
    finally { companionToken=""; globalThis.location.reload(); }
  });
  $("btnExportMd").addEventListener("click",async event=>{
    event.preventDefault();
    const room = state.activeRoomId;
    if (!room) return;
    try {
      const res=await apiResponse("/api/rooms/"+encodeURIComponent(room)+"/export");
      if(!res.ok) throw new Error("Export failed");
      const url=URL.createObjectURL(await res.blob());
      const link=document.createElement("a");link.href=url;link.download=room+"-BANQUET.md";link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(error){alert(error.message);}
  });
}
