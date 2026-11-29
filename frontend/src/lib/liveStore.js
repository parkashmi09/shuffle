/**
 * The live socket's SYNC_STATE, shared — as in hash (services/liveStore.js).
 *
 * `siteLive.js` fills it (on connect, on every push, every 30 s while visible, when the tab comes
 * back, and when a read here or a landed write asks); `api.js` answers plain GETs for the paths
 * below out of it instead of calling the API. Its own module so `api.js` does not import the socket.
 *
 * A key the backend did not send (an older deploy, a read that failed there) is not served from
 * here, and the call goes over HTTP as before.
 */

/** API path (below the base) → the key of the sync state that answers it, and whether it needs the player. */
export const SOCKET_READS = Object.freeze({
  "/admin/branding/public": { key: "branding", player: false },
  "/user/region": { key: "region", player: false },
  "/admin/currencies/public": { key: "currencies", player: false },
  "/admin/avatars/public": { key: "avatars", player: false },
  "/user/auth/me": { key: "me", player: true },
  "/user/profile": { key: "profile", player: true },
  "/user/wallet/balances": { key: "balances", player: true },
  "/user/preferences": { key: "preferences", player: true },
});

/** A state older than this is not answered from: the read asks for a new one and waits briefly. */
const FRESH_MS = 6000;

let last = null;
let lastAt = 0;
/** The access token the socket that produced `last` was opened with (null = a visitor's). */
let lastToken = null;
/* True while the socket is open or opening, so a read may wait briefly for its first state. On from
   the start in a browser: main.jsx opens the socket right after the first reads (branding) go out. */
let active = typeof window !== "undefined";
const waiters = new Set();

export function setLiveActive(on) {
  active = on;
  if (on) return;
  last = null;
  lastAt = 0;
  waiters.forEach((w) => w());
  waiters.clear();
}

/** A write went out: no read is answered from a state built before it. */
let staleBefore = 0;
export function markLiveStale() {
  staleBefore = Date.now();
}

/* How to ask the socket for a state now; siteLive.js registers it. `again` = also when one is in
   flight (a landed write: that reply may predate it). */
let askSync = () => {};
export function onSyncWanted(fn) {
  askSync = fn;
}

/** A write has landed (api.js): stale as above, and a state built after it is asked for at once. */
export function markLiveWritten() {
  markLiveStale();
  askSync(true);
}

export function publishLiveState(state, token, askedAt = Date.now()) {
  // A reply to a sync asked before the last write may already be out of date: drop it for reads.
  if (askedAt < staleBefore) return;
  last = state;
  lastAt = Date.now();
  lastToken = token ?? null;
  waiters.forEach((w) => w());
  waiters.clear();
}

export const liveState = () => last;

/** The fresh value for `path` under `token`, or undefined. Player keys only for the same signed-in state. */
export function freshValue(path, token, now = Date.now()) {
  const read = SOCKET_READS[path];
  if (!read || !last || now - lastAt > FRESH_MS || lastAt <= staleBefore) return undefined;
  // Signed in vs not, not the token itself: a refresh rotates it for the same player, while a
  // sign-in or sign-out reconnects the socket (rebindSiteLive), which clears the store first.
  if (read.player && !(last.signedIn && Boolean(lastToken) === Boolean(token))) return undefined;
  return last[read.key] ?? undefined;
}

/**
 * The value the socket holds for `path`, or `undefined` when it cannot answer. Waits up to
 * `waitMs` for a socket that is still connecting, so a cold load does not fire the HTTP read.
 */
export async function liveRead(path, token, waitMs = 2500) {
  if (!SOCKET_READS[path]) return undefined;
  let value = freshValue(path, token);
  if (value !== undefined || !active) return value;
  askSync(false);
  const deadline = Date.now() + waitMs;
  while (value === undefined && active && Date.now() < deadline) {
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, deadline - Date.now());
      waiters.add(done);
    });
    value = freshValue(path, token);
  }
  return value;
}

/* Dev-only self-check of the freshness rules (no test runner in this app). */
if (import.meta.env?.DEV) {
  const t0 = Date.now();
  publishLiveState({ signedIn: true, me: { id: 1 }, branding: { b: 1 } }, "tok");
  console.assert(freshValue("/user/auth/me", "tok2")?.id === 1, "liveStore: same signed-in state answers");
  console.assert(freshValue("/user/auth/me", null) === undefined, "liveStore: signed-out read gets no player key");
  console.assert(freshValue("/user/profile", "tok") === undefined, "liveStore: missing key goes to HTTP");
  console.assert(freshValue("/admin/branding/public", null, t0 + FRESH_MS + 1) === undefined, "liveStore: stale after 6 s");
  staleBefore = lastAt; // a write in the same ms as that state counts as after it
  console.assert(freshValue("/admin/branding/public", null) === undefined, "liveStore: a write makes the state stale");
  publishLiveState({ signedIn: false, branding: { b: 2 } }, null, lastAt - 1);
  console.assert(last.branding.b === 1, "liveStore: a reply asked before the write is dropped");
  last = null;
  lastAt = 0;
  staleBefore = 0;
}
