import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

import { readFileSync } from "node:fs";
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export const HYBRID_PROTOCOL = 1;
export const WEB_ORIGIN = "https://symposion.asyuzual.com";
export const COMPANION_URL = "http://127.0.0.1:4321";
const digest = value => createHash("sha256").update(value).digest();

export function validateWebOrigin(value) {
  const url = new URL(value);
  if (url.origin !== value || (url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new Error("Use an exact HTTPS origin (HTTP only for loopback development), without a path.");
  }
  return url.origin;
}

export function createPairing(origin, { now = Date.now, codeTTL = 300_000, tokenTTL = 28_800_000 } = {}) {
  origin = validateWebOrigin(origin);
  let pending, session;
  // Bound attempts without allowing the hosted site to rotate or obtain the local code.
  let attempts = [];
  const revoke = () => { pending = undefined; session = undefined; };
  return {
    origin,
    code() {
      if (!pending || pending.until <= now()) {
        pending = { code: randomBytes(12).toString("hex"), until: now() + codeTTL };
      }
      return pending.code;
    },
    pair(code, protocol) {
      if (protocol !== HYBRID_PROTOCOL) return { status: 409, error: "Incompatible Companion protocol" };
      attempts = attempts.filter(t => t > now() - 60_000);
      if (attempts.length >= 10) return { status: 429, error: "Too many attempts. Wait a minute." };
      attempts.push(now());
      if (typeof code !== "string" || code.length !== 24 || !pending || pending.until <= now() ||
          !timingSafeEqual(digest(code), digest(pending.code))) return { status: 401, error: "Invalid or expired pairing code" };
      pending = undefined;
      const token = randomBytes(32).toString("hex");
      session = { hash: digest(token), until: now() + tokenTTL };
      return { status: 200, token, expiresAt: session.until, protocol: HYBRID_PROTOCOL };
    },
    authorized(header) {
      return typeof header === "string" && /^Bearer [a-f0-9]{64}$/.test(header) &&
        Boolean(session && session.until > now() && timingSafeEqual(digest(header.slice(7)), session.hash));
    },
    revoke,
  };
}

export function pairPage(pairing) {
  // Origin canonicalized by URL, but escape anyway before interpolation.
  const origin = pairing.origin.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Pair Symposion</title>
<style>body{font:17px system-ui;max-width:35rem;margin:12vh auto;padding:0 24px;color:#242424;background:#faf9f7}code{display:block;padding:18px;background:#efeeeb;overflow-wrap:anywhere;user-select:all}button{font:inherit;padding:8px 12px}a{color:#a44b32}</style>
<h1>Pair your Companion</h1><p>Allow <strong>${origin}</strong> to access your local discussions and run installed clients. Only pair a site you trust.</p><p>Copy this one-time code into the hosted Salon within five minutes.</p><code>${pairing.code()}</code>
<p><a href="${origin}" rel="noreferrer">Open hosted Salon</a> · <a href="/">Use local Salon</a></p>
<form method="post" action="/pair/revoke"><button>Revoke pairing and rotate code</button></form></html>`;
}
