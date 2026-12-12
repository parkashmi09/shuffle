import { useSyncExternalStore } from "react";
import { io } from "socket.io-client";
import { SOCKET_BASE } from "../exchange/services/realtime";
import { invalidateSharedReads, refreshAccessToken, tokens } from "./api";
import { liveState, onSyncWanted, publishLiveState, setLiveActive } from "./liveStore";
import { playChime, primeChime } from "./chime";
import { alertError, alertSuccess } from "./alerts";
import { agentPlayerCaps, underAgentBase } from "./agentBase";

/**
 * Owner and site-admin saves, live, plus what the signed-in player may use.
 *
 * ── PUSHES ───────────────────────────────────────────────────────────────
 *
 * user-service pushes to every player socket, signed in or not (backend
 * preferences/routes/internal.routes.js), as binary JSON frames:
 *
 *   featuresUpdated   [rows]       ANY owner save — plan, theme AND branding (an owner save sends
 *                                   no contentUpdated), so it re-reads branding too
 *   siteConfigUpdated {flags}      a site-admin flag or owner language change; re-read the public
 *                                   route rather than trusting the pushed row
 *   contentUpdated    {scopes}     an admin save: 'admin:branding', 'admin:site-content', …
 *
 * Each part has a version; `useSiteVersion(part)` goes into a `useApi` key, so a bump re-reads
 * it, and `onBump` lets a loader drop its once-per-page cache first.
 *
 * ── CAPABILITIES ─────────────────────────────────────────────────────────
 *
 * `/user/auth/me` → `capabilities` (backend packages/auth/src/agentPlayers.js): false for an
 * agent's player, whose promotions, vault, swap and deposit the backend refuses. Kept in
 * localStorage so a reload is gated before `/auth/me` answers.
 */

const versions = { features: 0, flags: 0, branding: 0, content: 0, caps: 0, kyc: 0, affiliate: 0, notifications: 0, vip: 0, promotions: 0, games: 0, banners: 0, blogs: 0, vipBranding: 0 };
const listeners = new Set();
const resets = { features: [], flags: [], branding: [], content: [] };

export function bump(...parts) {
  for (const part of parts) {
    resets[part]?.forEach((fn) => fn());
    versions[part] += 1;
  }
  listeners.forEach((fn) => fn());
}

/** A loader's cache reset, run before its part's version moves. */
export const onBump = (part, fn) => resets[part].push(fn);

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const useSiteVersion = (part) => useSyncExternalStore(subscribe, () => versions[part]);

const decode = (frame) => {
  try {
    if (frame instanceof ArrayBuffer || ArrayBuffer.isView(frame)) return JSON.parse(new TextDecoder().decode(frame));
    return typeof frame === "string" ? JSON.parse(frame) : frame;
  } catch {
    return null;
  }
};

/**
 * Player pushes the session listens to, as in hash (services/realtime.js): every balance after a
 * movement (`CREDIT`, hashed name — backend packages/socket/src/events.js), the account itself
 * changed (`accountUpdated`), a coin switched (`currenciesUpdated`, the new list), and each
 * (re)connect, after which a missed push is made up by re-reading.
 */
export const LIVE = Object.freeze({
  CREDIT: "660cb6fe7737d7b70e7a07b706b93f70",
  ACCOUNT_UPDATED: "accountUpdated",
  CURRENCIES_UPDATED: "currenciesUpdated",
  CONNECT: "connect",
});
const relays = new Map(Object.values(LIVE).map((event) => [event, new Set()]));

/** Listen to one of `LIVE`; returns the unsubscribe. The handler gets the decoded frame. */
export function onLive(event, fn) {
  relays.get(event)?.add(fn);
  return () => relays.get(event)?.delete(fn);
}

/* ── SYNC_STATE (as in hash services/realtime.js) ─────────────────────────
 * The client's state in one scrambled reply ({ me, profile, balances, preferences } signed in;
 * { flags, features, currencies, branding, avatars, region } for everyone — backend
 * modules/sync/sockets.js), kept in lib/liveStore.js, which answers those GETs in api.js. Asked on
 * connect, on every push below, every 30 s while visible, when the tab comes back, and when
 * liveStore asks. `d` = base64(JSON XOR sha256(`${socket.id}:${SALT}`)): scrambled, not secret. */
const SYNC_STATE = "3b84d3951808e13e1b8c65a67d6b7235";
const SALT = "p567.sync.v1";
const TICK_MS = 30000;
let inFlight = false;
/** A sync was wanted while one was in flight: that reply may predate what wanted it, so ask again. */
let again = false;
let keyFor = { id: null, key: null };
/** The token this connection's handshake carried (null = a visitor's). */
let openedWith = null;
/** When the last CREDIT landed: a sync asked before it carries the balances from before it. */
let pushedAt = 0;

async function unscramble(d, id) {
  if (keyFor.id !== id) keyFor = { id, key: new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${id}:${SALT}`))) };
  const bytes = Uint8Array.from(atob(d), (c) => c.charCodeAt(0));
  for (let i = 0; i < bytes.length; i += 1) bytes[i] ^= keyFor.key[i % keyFor.key.length];
  return JSON.parse(new TextDecoder().decode(bytes));
}

function sync() {
  if (!socket?.connected || inFlight) return;
  inFlight = true;
  const { id } = socket;
  const token = openedWith;
  const askedAt = Date.now();
  socket.timeout(8000).emit(SYNC_STATE, null, (err, reply) => {
    inFlight = false;
    if (again) {
      again = false;
      sync();
    }
    const body = err ? null : decode(reply);
    if (!body?.status || typeof body.d !== "string" || socket?.id !== id) return;
    unscramble(body.d, id).then((state) => {
      // Asked before a balance push: keep the pushed balances, not this older read's.
      const pushed = askedAt < pushedAt ? liveState()?.balances : null;
      publishLiveState(pushed ? { ...state, balances: pushed } : state, token, askedAt);
    }, () => {});
  });
}

const syncIfVisible = () => {
  if (!document.hidden) sync();
};

/* CREDIT carries every balance (`{ status, credit: { inr, usdt, … } }`): into the store at once, so
   a read answered from it before the next sync does not show the old figure. */
function applyCredit(body) {
  const last = liveState();
  if (!last?.signedIn || !last.balances || !body?.status || !body.credit || typeof body.credit !== "object") return;
  const balances = { ...last.balances };
  for (const [code, value] of Object.entries(body.credit)) balances[code.toUpperCase()] = value;
  pushedAt = Date.now();
  publishLiveState({ ...last, balances }, openedWith);
}

/* `{ status, unread, notification: { id, kind, title, link } }` (backend notifyPlayer): a frame that
   carries a `notification` is a new notice — chime and toast, once per notice. */
const BAD_NEWS = /_(rejected|failed)$/;
const toasted = new Set();
function applyNotice(body) {
  const notice = body?.status ? body.notification : null;
  if (!notice?.title) return;
  const id = String(notice.id ?? `${notice.kind}:${notice.title}`);
  if (toasted.has(id)) return;
  toasted.add(id);
  if (toasted.size > 200) toasted.delete(toasted.values().next().value);
  playChime();
  (BAD_NEWS.test(String(notice.kind)) ? alertError : alertSuccess)(notice.title);
}

/** The access token's `exp` has passed (30 s early); false when signed out or unreadable. */
function tokenExpired() {
  try {
    const part = tokens.access()?.split(".")[1];
    const exp = part ? JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))).exp : null;
    return typeof exp === "number" && exp * 1000 < Date.now() + 30_000;
  } catch {
    return false;
  }
}

/** contentUpdated scope → the part it re-reads (backend packages/common/src/contentPush.js; branding is handled apart). */
const SCOPE_PARTS = {
  "admin:site-content": "content",
  "admin:promotions": "promotions",
  "user:race": "promotions",
  "user:raffle": "promotions",
  "user:reload-rewards": "promotions",
  "user:bonus": "promotions",
  "user:spin-wheel": "promotions",
  "casino:challenges": "promotions",
  "casino:games": "games",
  "casino:catalogue": "games",
  "casino:gis": "games",
  "casino:original-games": "games",
  "admin:original-games": "games",
  "admin:banners": "banners",
  "admin:blogs": "blogs",
  "admin:vip-branding": "vipBranding",
};

let socket = null;
/** Called once from main.jsx. A socket that cannot open only loses the live part. */
export function startSiteLive() {
  if (socket || typeof window === "undefined") return;
  try {
    // The token (re-read on every connect) puts a signed-in socket in the player's room, so their own pushes arrive.
    // An expired token (a reconnect after sleep) is refreshed first, as in hash realtime.js, or the socket opens as a guest.
    socket = io(SOCKET_BASE || undefined, { path: "/ws/user/socket.io", transports: ["websocket"], reconnection: true, auth: (cb) => {
      const send = () => {
        openedWith = tokens.access() || null;
        cb({ token: openedWith || undefined });
      };
      // No token in memory but a session hint (a reload): refresh first too, or a signed-in player opens as a guest.
      if (tokenExpired() || (!tokens.access() && tokens.has())) refreshAccessToken().finally(send);
      else send();
    } });
  } catch {
    setLiveActive(false);
    return;
  }
  onSyncWanted((force) => (force && inFlight ? (again = true) : sync()));
  socket.on("connect", () => {
    setLiveActive(true);
    if (openedWith) primeChime();
    sync();
  });
  // Down: reads go over HTTP until it is back (a rebind's own disconnect is handled there).
  socket.on("connect_error", () => setLiveActive(false));
  socket.on("disconnect", (reason) => reason !== "io client disconnect" && setLiveActive(false));
  socket.on(LIVE.CREDIT, (frame) => applyCredit(decode(frame)));
  for (const name of [LIVE.CREDIT, "accountUpdated", "featuresUpdated", "siteConfigUpdated", "currenciesUpdated"]) socket.on(name, sync);
  setInterval(syncIfVisible, TICK_MS);
  document.addEventListener("visibilitychange", syncIfVisible);
  for (const event of Object.values(LIVE)) socket.on(event, (frame) => relays.get(event).forEach((fn) => fn(decode(frame))));
  // An owner / admin save: the kept public reads (api.js) are stale too.
  socket.on("featuresUpdated", () => (invalidateSharedReads(), bump("features", "branding")));
  socket.on("siteConfigUpdated", () => (invalidateSharedReads(), bump("flags")));
  socket.on("currenciesUpdated", invalidateSharedReads);
  socket.on("contentUpdated", (frame) => {
    const scopes = decode(frame)?.scopes;
    if (!Array.isArray(scopes)) return;
    if (scopes.includes("admin:branding")) (invalidateSharedReads(), bump("branding"));
    const parts = new Set(scopes.map((scope) => SCOPE_PARTS[scope]).filter(Boolean));
    if (parts.size) bump(...parts);
  });
  // An admin's KYC review (`{ notification: { kind: "kyc_approved" | "kyc_rejected" } }`) re-reads every KYC gate.
  // `affiliate_reward` / `affiliate_commission` re-read the affiliate dashboard; `vip_rank_up` claims the reward (useVipRankUps).
  // Every push also re-reads an open notifications panel.
  socket.on("notificationsUnread", (frame) => {
    bump("notifications");
    applyNotice(decode(frame));
    const kind = String(decode(frame)?.notification?.kind ?? "");
    if (kind.startsWith("kyc_")) bump("kyc");
    if (kind.startsWith("affiliate_")) bump("affiliate");
    if (kind === "vip_rank_up") bump("vip");
  });
}

/** Sign-in / sign-out: reconnect so the socket joins (or leaves) the player's room. */
export function rebindSiteLive() {
  if (!socket) return;
  // The store held the previous session's state: cleared, then reads wait for the new socket's.
  setLiveActive(false);
  inFlight = false;
  again = false;
  socket.disconnect().connect();
  setLiveActive(true);
}

/* ── signed-in socket events ──────────────────────────────────────────── */

/** user-service legacy events (hashed names are the protocol — backend packages/socket/src/events.js). */
export const USER_EVENTS = Object.freeze({
  GET_ADDRESS: "396bbdcf7c16c3f3795d932b698ef78f",
  SUBMIT_NEW_WITHDRAWL: "7c0b37955cf21c7f2f3773c1268edc08",
});

/**
 * One player event over `/ws/user` and its ack: on the push socket above when it is up and signed in,
 * else on a short-lived socket that carries the token. Resolves the reply; rejects `{ message, code, details }`
 * on a refusal (`{ status: "<msg>", error: { code } }` or `{ error: { code, message } }`).
 */
export function userRequest(event, payload, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const shared = Boolean(socket?.connected && openedWith);
    const s = shared ? socket : io(SOCKET_BASE || undefined, { path: "/ws/user/socket.io", transports: ["websocket"], auth: { token: tokens.access() || undefined }, forceNew: true, reconnection: false });
    const fail = (message, code, details = null) => reject(Object.assign(new Error(message), { code, details }));
    if (!shared) s.on("connect_error", () => {
      s.close();
      fail("Could not reach the server. Please try again.", "SOCKET_UNREACHABLE");
    });
    s.timeout(timeoutMs).emit(event, new TextEncoder().encode(JSON.stringify(payload ?? {})), (timedOut, frame) => {
      if (!shared) s.close();
      if (timedOut) return fail("The server did not answer in time. Please try again.", "SOCKET_TIMEOUT");
      const data = decode(frame);
      if (!data) return fail("The server sent an unreadable reply.", "SOCKET_BAD_FRAME");
      if (data.error || data.status === false) {
        const message = (typeof data.status === "string" ? data.status : null) || data.error?.message || "Something went wrong. Please try again.";
        return fail(message, data.error?.code, data.error?.details ?? null);
      }
      resolve(data);
    });
  });
}

/* ── capabilities ─────────────────────────────────────────────────────── */

const CAPS_KEY = "shuffle.playerCapabilities";
// Cleared on sign-out (session.jsx), so what is stored is the current player's.
let caps = (() => {
  if (!tokens.has()) return null;
  try {
    return JSON.parse(localStorage.getItem(CAPS_KEY) ?? "null");
  } catch {
    return null;
  }
})();

/** The signed-in player's capabilities (null when signed out); re-renders every gate. */
export function setPlayerCapabilities(next) {
  const value = next && typeof next === "object" ? next : null;
  if (JSON.stringify(value) === JSON.stringify(caps)) return;
  caps = value;
  try {
    if (value) localStorage.setItem(CAPS_KEY, JSON.stringify(value));
    else localStorage.removeItem(CAPS_KEY);
  } catch {
    /* no storage: the next reload waits for /auth/me */
  }
  bump("caps");
}

/* /agent is only for an agent's players, so even signed out it shows what they get. */
const AGENT_SITE_OFF = new Set(["deposit", "withdraw", "swap", "vault", "promotions", "tips"]);

/** `false` when the player's capability says so or /agent closes it; signed out / unknown is on elsewhere. */
export const capOk = (name) => !(underAgentBase() && AGENT_SITE_OFF.has(name)) && caps?.[name] !== false;

/** An agent's player: signed in with their own capabilities, or anyone signed out on /agent. */
export const isAgentPlayer = () => agentPlayerCaps(caps);

/** The Demo Login's throwaway account (`/auth/me` `demo`). */
export const isDemoPlayer = () => caps?.demo === true;
