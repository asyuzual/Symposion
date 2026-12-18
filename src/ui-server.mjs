import http from "node:http";
import { VERSION, HYBRID_PROTOCOL, WEB_ORIGIN, createPairing, pairPage } from "./hybrid.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SymposionStore, defaultBaseDir } from "./store.mjs";
import { listAdapters } from "./adapters/registry.mjs";
import { createModelCatalog } from "./models.mjs";
import { runDoctor } from "./discovery.mjs";
import { usageSummary } from "./usage.mjs";
import { summonIntoRoom, runBlindRound } from "./adapters/index.mjs";
import { runSetup } from "./setup.mjs";
import { renderSalonHtml } from "./ui-page.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "..", "bin", "symposion.mjs");

const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, "").toLowerCase();
  return ALLOWED_HOSTS.has(host);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export function createUiServer({ baseDir = defaultBaseDir(), port = 4321, hybrid = false, webOrigin = WEB_ORIGIN, pairingOptions } = {}) {
  const pairing = hybrid ? createPairing(webOrigin, pairingOptions) : null;
  const store = new SymposionStore(baseDir);
  const sseClients = new Set();
  const getModels = createModelCatalog();

  const broadcast = (event, payload) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  let watcher = null;
  let lastSnapshotKey = "";
  const emitIfChanged = () => {
    try {
      const rooms = store.listRooms();
      const key = rooms.map((r) => `${r.id}:${r.seq}:${r.status}:${r.updatedAt}`).join("|");
      if (key !== lastSnapshotKey) {
        lastSnapshotKey = key;
        broadcast("rooms_updated", { rooms });
      }
    } catch {
      // ignore transient atomic rename reads
    }
  };

  fs.mkdirSync(store.roomsDir, { recursive: true });
  try {
    watcher = fs.watch(store.roomsDir, { recursive: true }, () => emitIfChanged());
  } catch {
    // fallback polling below
  }
  const pollTimer = setInterval(emitIfChanged, 1500);
  pollTimer.unref();

  const server = http.createServer(async (req, res) => {
    if (!isAllowedHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: "Forbidden host header (loopback only)" });
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    const pathname = url.pathname;
    const origin = req.headers.origin;
    const localOrigin = "http://" + req.headers.host;
    const crossOrigin = Boolean(origin && origin !== localOrigin);
    const external = ["cross-site", "same-site"].includes(req.headers["sec-fetch-site"]);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Vary", "Origin");
    try {
      if (crossOrigin) {
        if (!pairing || origin !== pairing.origin || !pathname.startsWith("/api/")) {
          sendJson(res, 403, { error: "Untrusted origin" }); return;
        }
        res.setHeader("Access-Control-Allow-Origin", origin);
        if (req.method === "OPTIONS") {
          const method = req.headers["access-control-request-method"];
          const headers = String(req.headers["access-control-request-headers"] || "").toLowerCase().split(",").map(v => v.trim()).filter(Boolean);
          if (!["GET", "POST"].includes(method) || headers.some(h => !["authorization", "content-type"].includes(h))) {
            sendJson(res, 403, { error: "Invalid preflight" }); return;
          }
          res.setHeader("Access-Control-Allow-Methods", "GET, POST");
          res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
          if (req.headers["access-control-request-private-network"] === "true") res.setHeader("Access-Control-Allow-Private-Network", "true");
          res.writeHead(204, { "Cache-Control": "no-store" }); res.end(); return;
        }
        if (req.method === "GET" && pathname === "/api/hybrid/health") {
          sendJson(res, 200, { version: VERSION, protocol: HYBRID_PROTOCOL }); return;
        }
        if (req.method === "POST" && pathname === "/api/hybrid/pair") {
          if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
            sendJson(res, 415, { error: "JSON required" }); return;
          }
          const { code, protocol } = await readJsonBody(req, 1024);
          const { status, ...result } = pairing.pair(code, protocol);
          sendJson(res, status, result); return;
        }
        if (!pairing.authorized(req.headers.authorization)) {
          sendJson(res, 401, { error: "Pair the Companion first" }); return;
        }
        if (req.method === "POST" && pathname === "/api/hybrid/disconnect") {
          pairing.revoke(); sendJson(res, 200, { ok: true }); return;
        }
        if (req.method === "GET" && pathname === "/api/hybrid/adapters") {
          sendJson(res, 200, { ids: listAdapters().filter(a => a.kind === "community" && a.enabled).map(a => a.id) }); return;
        }
        if (pathname === "/api/events") {
          sendJson(res, 405, { error: "Use authenticated polling" }); return;
        }
      } else {
        // A cross-site form or image without Origin must never reach the API.
        if ((external && (pathname.startsWith("/api/") || req.method !== "GET")) ||
            (req.method === "POST" && pathname === "/pair/revoke" && origin !== localOrigin)) {
          sendJson(res, 403, { error: "Use the local Salon origin" }); return;
        }
        if (pairing && req.method === "GET" && pathname === "/pair") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
          res.end(pairPage(pairing)); return;
        }
        if (pairing && req.method === "POST" && pathname === "/pair/revoke") {
          pairing.revoke(); res.writeHead(303, { Location: "/pair", "Cache-Control": "no-store" }); res.end(); return;
        }
      }
      if (req.method === "GET" && pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(renderSalonHtml({ baseDir: store.baseDir }));
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (req.method === "GET" && pathname === "/api/doctor") {
        const checkAuth = url.searchParams.get("auth") !== "0";
        const checkQuota = url.searchParams.get("quota") === "1";
        sendJson(res, 200, runDoctor({ checkAuth, checkQuota }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/models") {
        const { runtime, refresh } = await readJsonBody(req, 4096);
        if (typeof runtime !== "string" || !/^[a-z0-9_-]{1,64}$/.test(runtime)) {
          sendJson(res, 400, { error: "Invalid runtime" });
          return;
        }
        sendJson(res, 200, await getModels(runtime, refresh === true));
        return;
      }

      if (req.method === "POST" && pathname === "/api/setup") {
        const body = await readJsonBody(req);
        const result = runSetup({
          binPath: BIN_PATH,
          baseDir: store.baseDir,
          workspace: body.workspace || process.cwd(),
          client: body.client || "all",
          apply: Boolean(body.apply),
          removeLegacyAgora: Boolean(body.removeLegacyAgora),
          checkAuth: body.checkAuth !== false,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "GET" && pathname === "/api/rooms") {
        sendJson(res, 200, { rooms: store.listRooms(), baseDir: store.baseDir });
        return;
      }

      if (req.method === "POST" && pathname === "/api/rooms") {
        const body = await readJsonBody(req);
        const room = store.createRoom({
          id: body.id || null,
          goal: body.goal,
          mode: body.mode || "debate",
          workspace: body.workspace || process.cwd(),
          createdBy: body.createdBy || "human",
        });
        broadcast("rooms_updated", { rooms: store.listRooms() });
        sendJson(res, 201, { room: store.roomSummary(room) });
        return;
      }

      // Search on demand. Do not put messages in room lists or SSE frames.
      if (req.method === "POST" && pathname === "/api/search") {
        const { query } = await readJsonBody(req, 4096);
        if (typeof query !== "string" || query.length > 512) {
          sendJson(res, 400, { error: "Use up to 512 characters." });
          return;
        }
        const terms = query.trim().toLowerCase().split(/\s+/);
        const ids = [];
        if (query.trim()) {
          for (const room of store.listRooms()) {
            const missing = terms.filter(term => !room.goal.toLowerCase().includes(term));
            if (missing.length) {
              const messages = store.readMessages(room.id, { limit: 0 });
              const text = messages.map(m => m.from + " " + m.body).join(" ").toLowerCase();
              if (!missing.every(term => text.includes(term))) continue;
            }
            ids.push(room.id);
          }
        }
        sendJson(res, 200, { ids });
        return;
      }

      // Precedents endpoints
      if (req.method === "GET" && pathname === "/api/precedents") {
        const workspace = url.searchParams.get("workspace") || null;
        const status = url.searchParams.get("status") || null;
        sendJson(res, 200, { precedents: store.listPrecedents({ workspace, status }) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/precedents") {
        const body = await readJsonBody(req);
        const created = store.savePrecedent({
          decision: body.decision,
          reopeningCondition: body.reopeningCondition || null,
          workspace: body.workspace || process.cwd(),
          sourceRoomId: body.sourceRoomId || null,
          tags: body.tags || [],
          decidedBy: body.decidedBy || "human",
        });
        broadcast("precedents_updated", { precedents: store.listPrecedents() });
        sendJson(res, 201, { precedent: created });
        return;
      }

      const precMatch = pathname.match(/^\/api\/precedents\/([Pp]\d+)$/);
      if (req.method === "POST" && precMatch) {
        const body = await readJsonBody(req);
        const updated = store.updatePrecedentStatus(precMatch[1], {
          status: body.status,
          note: body.note || "",
        });
        broadcast("precedents_updated", { precedents: store.listPrecedents() });
        sendJson(res, 200, { precedent: updated });
        return;
      }

      // Room detail & export
      const roomMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)$/);
      if (req.method === "GET" && roomMatch) {
        const roomId = roomMatch[1];
        const room = store.loadRoom(roomId);
        const messages = store.readMessages(roomId, { limit: 0 });
        const mdPath = store.markdownFile(roomId);
        const markdown = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, "utf8") : "";
        const matchingPrecedents = room.seq > 0 ? store.recallPrecedentsForRoom(room, { maxResults: 4 }) : [];
        sendJson(res, 200, {
          room: store.roomSummary(room),
          messages,
          markdown,
          matchingPrecedents,
          usage: usageSummary(store, roomId, messages),
        });
        return;
      }

      const exportMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/export$/);
      if (req.method === "GET" && exportMatch) {
        const roomId = exportMatch[1];
        const mdPath = store.markdownFile(roomId);
        if (!fs.existsSync(mdPath)) {
          sendJson(res, 404, { error: `Banquet "${roomId}" not found.` });
          return;
        }
        const md = fs.readFileSync(mdPath, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": `attachment; filename="${roomId}-BANQUET.md"`,
          "Cache-Control": "no-store",
        });
        res.end(md);
        return;
      }

      const msgMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/messages$/);
      if (req.method === "POST" && msgMatch) {
        const roomId = msgMatch[1];
        const body = await readJsonBody(req);
        const posted = store.postMessage(roomId, {
          from: body.from || "human",
          intent: body.intent || "fyi",
          body: body.body,
          summary: body.summary || null,
          to: body.to || null,
          severity: body.severity || null,
          handoffTo: body.handoffTo || null,
          resolutions: body.resolutions || [],
          cruxes: body.cruxes || [],
          revisions: body.revisions || [],
        });
        broadcast("room_updated", { roomId, seq: posted.seq });
        sendJson(res, 201, { message: posted });
        return;
      }

      const pinMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/pin$/);
      if (req.method === "POST" && pinMatch) {
        const roomId = pinMatch[1];
        const body = await readJsonBody(req);
        const pin = store.pinContext(roomId, {
          kind: body.kind || "file",
          target: body.target,
          note: body.note || null,
          lines: body.lines || null,
          label: body.label || null,
          pinnedBy: body.pinnedBy || "human",
        });
        broadcast("room_updated", { roomId });
        sendJson(res, 201, { pin });
        return;
      }

      const summonMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/summon$/);
      if (req.method === "POST" && summonMatch) {
        const roomId = summonMatch[1];
        const body = await readJsonBody(req);
        const result = await summonIntoRoom(store, roomId, {
          runtime: body.runtime,
          handle: body.handle || null,
          role: body.role || null,
          model: body.model || null,
          effort: body.effort || null,
          access: body.access || "read",
          instruction: body.instruction || null,
          noResume: Boolean(body.noResume),
          noPrecedents: Boolean(body.noPrecedents),
          blindRound: Boolean(body.blindRound),
          pureSubscription: true,
          dryRun: body.dryRun === true, maxPromptBytes: body.maxPromptBytes,
          allowG1Credits: body.allowG1Credits === true,
          allowClaudeWeb: body.allowClaudeWeb === true,
          viaConversationService: Boolean(body.viaConversationService),
          compact: body.compact === true,
          allowClaudeViaGoogle: body.allowClaudeViaGoogle === true,
        });
        broadcast("room_updated", { roomId });
        sendJson(res, 200, result);
        return;
      }

      const blindMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/blind$/);
      if (req.method === "POST" && blindMatch) {
        const roomId = blindMatch[1];
        const body = await readJsonBody(req);
        const result = await runBlindRound(store, roomId, body.guests || [], {
          instruction: body.instruction || null,
          effort: body.effort || null,
          access: body.access || "read",
          pureSubscription: true,
          dryRun: body.dryRun === true, maxPromptBytes: body.maxPromptBytes,
          allowG1Credits: body.allowG1Credits === true,
          allowClaudeWeb: body.allowClaudeWeb === true,
        });
        broadcast("room_updated", { roomId });
        sendJson(res, 200, result);
        return;
      }

      const cruxMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/cruxes$/);
      if (req.method === "POST" && cruxMatch) {
        const roomId = cruxMatch[1];
        const body = await readJsonBody(req);
        const crux = store.recordCrux(roomId, {
          kind: body.kind || "value_fork",
          title: body.title,
          detail: body.detail || "",
          probe: body.probe || null,
          owner: body.owner || "human",
          options: body.options || [],
          raisedBy: body.raisedBy || "human",
        });
        broadcast("room_updated", { roomId });
        sendJson(res, 201, { crux });
        return;
      }

      const cruxResolveMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/cruxes\/([Xx]\d+)\/resolve$/);
      if (req.method === "POST" && cruxResolveMatch) {
        const [, roomId, cruxId] = cruxResolveMatch;
        const body = await readJsonBody(req);
        const crux = store.resolveCrux(roomId, cruxId, {
          status: body.status || null,
          resolution: body.resolution || body.note || "",
          by: body.by || "human",
        });
        broadcast("room_updated", { roomId });
        sendJson(res, 200, { crux });
        return;
      }

      const objMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/objections\/([Oo]\d+)$/);
      if (req.method === "POST" && objMatch) {
        const [, roomId, objId] = objMatch;
        const body = await readJsonBody(req);
        const obj = store.updateObjectionState(roomId, objId, {
          status: body.status,
          note: body.note || "",
          by: body.by || "human",
        });
        broadcast("room_updated", { roomId });
        sendJson(res, 200, { objection: obj });
        return;
      }

      const concludeMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/conclude$/);
      if (req.method === "POST" && concludeMatch) {
        const roomId = concludeMatch[1];
        const body = await readJsonBody(req);
        const result = store.concludeRoom(roomId, {
          summary: body.summary || "",
          decidedBy: body.decidedBy || "human",
          precedent: body.precedent || null,
          cruxes: body.cruxes || [],
        });
        broadcast("room_updated", { roomId });
        broadcast("precedents_updated", { precedents: store.listPrecedents() });
        sendJson(res, 200, result);
        return;
      }

      const resumeMatch = pathname.match(/^\/api\/rooms\/([a-z0-9_-]+)\/resume$/);
      if (req.method === "POST" && resumeMatch) {
        const roomId = resumeMatch[1];
        const body = await readJsonBody(req);
        const result = store.resumeParticipantQuota(roomId, body.handle || null);
        broadcast("room_updated", { roomId });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return {
    server,
    store,
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          const addr = server.address();
          resolve({ host: "127.0.0.1", port: addr.port, url: `http://127.0.0.1:${addr.port}` });
        });
      });
    },
    close() {
      clearInterval(pollTimer);
      if (watcher) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
      }
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
