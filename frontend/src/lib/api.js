/**
 * The one place this app talks to the gateway.
 *
 * The backend answers in a single envelope for every route
 * (`backend/docs/API-ROUTES.md` §4):
 *
 *   success  { success: true,  data, meta? }
 *   failure  { success: false, error: { code, message, details } }
 *
 * `data` is never absent on a success, so callers get `data` and nothing else.
 * On a failure they get an `ApiError` carrying the *code* — §5 is explicit that
 * `message` is written for a human and may be reworded, so nothing here or
 * upstream may branch on it.
 */

/** Same-origin by default: `vite.config.js` proxies `/api` to the gateway, so dev never meets CORS. */
import { SOCKET_READS, liveRead, markLiveStale, markLiveWritten } from "./liveStore";

const BASE = import.meta.env.VITE_API_BASE || "/api/v1";
/** The API's origin ("" when same-origin), for an upload path like `/api/v1/...` the backend hands back. */
export const API_ORIGIN = BASE.replace(/\/api\/v1\/?$/, "");

/**
 * The access token is memory only (`accessToken` below), out of reach of a script reading storage.
 * A reload starts without it: `SESSION_KEY` is a non-secret hint that a cookie session may exist, and
 * the first authenticated request's 401 refreshes through the cookie. `ACCESS_KEY` is only read once,
 * to move a token stored before this change into memory, and then removed.
 */
const SESSION_KEY = "shuffle.session";
const ACCESS_KEY = "shuffle.accessToken";
/**
 * The refresh token lives in the backend's httpOnly cookie (`X-Refresh-Cookie: 1` on every
 * request; backend `auth/refreshCookie.js`), out of reach of page script. This key only holds a
 * token stored before that change: it is sent once on the next refresh, which moves it into the
 * cookie, and then removed.
 */
const REFRESH_KEY = "shuffle.refreshToken";

/** A failure the backend described. `code` is the stable identifier; `fields` is set on a 422. */
export class ApiError extends Error {
  constructor({ code, message, status, details }) {
    super(message || code || "Request failed");
    this.name = "ApiError";
    this.code = code || "UNKNOWN";
    this.status = status;
    this.details = details || {};
    this.fields = details?.fields || [];
  }

  /** Validation failures name the offending fields; forms want them keyed by name. */
  fieldErrors() {
    return Object.fromEntries(this.fields.map((f) => [f.field, f.message]));
  }
}

/** Thrown when the network never reached the gateway — distinct from a refusal it sent back. */
export class NetworkError extends Error {
  constructor(cause) {
    super("Could not reach the server");
    this.name = "NetworkError";
    this.code = "NETWORK_ERROR";
    this.cause = cause;
  }
}

// ── Token storage ────────────────────────────────────────────────────────
// localStorage throws in a locked-down browser rather than returning null, so
// every access is guarded and an unavailable store simply means "signed out".

const read = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

const write = (k, v) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private mode — the session lives for this page only */
  }
};

/** Never written to storage — see `SESSION_KEY`. */
let accessToken = read(ACCESS_KEY);
if (accessToken) write(SESSION_KEY, "1");
write(ACCESS_KEY, null);

export const tokens = {
  access: () => accessToken,
  refresh: () => read(REFRESH_KEY),
  /** True once there is a session to try (token in memory, or the cookie hint) — not that it still works. */
  has: () => Boolean(accessToken || read(SESSION_KEY) || read(REFRESH_KEY)),
  set({ accessToken: next }) {
    accessToken = next ?? null;
    write(SESSION_KEY, accessToken ? "1" : null);
    write(REFRESH_KEY, null);
  },
  clear() {
    accessToken = null;
    write(SESSION_KEY, null);
    write(REFRESH_KEY, null);
  },
};

// ── Refresh ──────────────────────────────────────────────────────────────

/**
 * One in-flight refresh, shared.
 *
 * A first paint fires several authenticated reads at once. If the access token
 * has expired they all 401 together, and one refresh per request would rotate
 * the refresh token N times — the backend revokes the whole chain when a
 * rotated token is replayed, so the naive version signs the user out. They all
 * await this promise instead.
 */
let refreshing = null;


// One tab refreshes at a time: two tabs spending the same refresh cookie looks like token reuse to the
// backend, which then revokes the whole session. The next tab sends the cookie the first one rotated.
const withTabLock = (fn) => (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('shuffle-refresh', fn) : fn());

/** Called when refresh fails, so the session layer can drop the user. */
let onAuthLost = () => {};
export const setAuthLostHandler = (fn) => {
  onAuthLost = fn;
};

export async function refreshAccessToken() {
  // No session (token in memory or the cookie hint) means never signed in here: nothing to refresh.
  if (!tokens.has()) return null;
  const legacy = tokens.refresh();

  refreshing =
    refreshing ||
    withTabLock(async () => {
      try {
        const data = await request("/user/auth/refresh", {
          method: "POST",
          body: legacy ? { refreshToken: legacy } : {},
          auth: false,
          retry: false,
        });
        tokens.set(data);
        return data.accessToken;
      } catch {
        // Expired, revoked, or replayed. Either way there is no session left.
        tokens.clear();
        onAuthLost();
        return null;
      } finally {
        refreshing = null;
      }
    });

  return refreshing;
}

// ── Rate limits: one request where the page asked for several, and a 429 that waits ──
// As in hash (services/client.js): identical GETs (URL + token) share one flight, the startup reads
// below are kept a moment, any write clears them, a GET answered 429 is tried again, and the
// socket's SYNC_STATE answers the reads it carries (lib/liveStore.js).

const SHARED_TTL = [
  [/^\/admin\/(?:site-config|features|branding)\/public$/, 30000],
  [/^\/user\/(?:auth\/me|profile|bonus|rakeback|vip)$/, 3000],
];
export const ttlFor = (path) => SHARED_TTL.find(([re]) => re.test(path))?.[1] ?? 0;

const shared = new Map(); // key -> { promise, settledAt: number|null, ttl }

/** Each sharer gets its own copy, so one that mutates what it got cannot corrupt another's. */
const copyOf = (value) => {
  if (!value || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
};

/** Drop every shared GET: on any write, and when a push says the site config changed. */
export function invalidateSharedReads() {
  shared.clear();
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function retryDelay(res, n) {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 10000);
  return 1000 * 2 ** n + Math.floor(Math.random() * 250);
}

// ── The request ──────────────────────────────────────────────────────────

/**
 * @param {string} path      Route below the API base, e.g. `/user/wallet/balances`.
 * @param {object} [opts]
 * @param {string} [opts.method]  Defaults to GET.
 * @param {any}    [opts.body]    Serialised as JSON unless it is FormData.
 * @param {object} [opts.query]   Appended as a query string; null/undefined dropped.
 * @param {boolean}[opts.auth]    Send the bearer token (default true when one is held).
 * @param {boolean}[opts.retry]   Refresh once and replay on a 401 (default true).
 * @param {boolean}[opts.withMeta] Resolve `{data, meta}` instead of `data` alone.
 * @param {boolean}[opts.blob]     Resolve the raw body as a Blob (an image behind the token).
 * @param {AbortSignal} [opts.signal]
 */
export async function request(path, opts = {}) {
  const { method = "GET", body, query, auth = true, withMeta = false, signal } = opts;
  // A reload starts with no access token in memory: the cookie session buys one first, not after a 401.
  if (auth && !tokens.access() && tokens.has()) await refreshAccessToken();
  if (String(method).toUpperCase() !== "GET") {
    // A write: never shared or retried; every kept read is stale, the socket's state too, and a
    // state built after it is asked for once it has landed.
    shared.clear();
    markLiveStale();
    return send(path, opts).finally(markLiveWritten);
  }
  const token = auth ? tokens.access() : null;
  const plain = body === undefined && !Object.values(query || {}).some((v) => v !== undefined && v !== null && v !== "");
  if (plain && SOCKET_READS[path]) {
    const value = await liveRead(path, token);
    if (value !== undefined) return withMeta ? { data: copyOf(value), meta: null } : copyOf(value);
  }
  if (signal) return send(path, opts); // a caller that may abort must not abort someone else's read
  const key = `${path}?${new URLSearchParams(query || {})} ${token ?? ""} ${withMeta}`;
  const hit = shared.get(key);
  if (hit && (hit.settledAt === null || Date.now() - hit.settledAt < hit.ttl)) return copyOf(await hit.promise);
  const entry = { promise: null, settledAt: null, ttl: ttlFor(path) };
  entry.promise = send(path, opts).then(
    (out) => {
      if (entry.ttl > 0) entry.settledAt = Date.now();
      else if (shared.get(key) === entry) shared.delete(key);
      return out;
    },
    (error) => {
      // A failure is shared with whoever waited on it, then forgotten so the next caller asks again.
      if (shared.get(key) === entry) shared.delete(key);
      throw error;
    },
  );
  shared.set(key, entry);
  return copyOf(await entry.promise);
}

async function send(path, { method = "GET", body, query, auth = true, retry = true, withMeta = false, blob = false, signal } = {}) {
  const url = new URL(`${BASE}${path}`, window.location.origin);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
  }

  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const headers = { "X-Refresh-Cookie": "1" };
  if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";

  const token = auth ? tokens.access() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  for (let n = 0; ; n += 1) {
    try {
      res = await fetch(url, {
        method,
        headers,
        signal,
        // The refresh cookie must travel when VITE_API_BASE is another origin too.
        credentials: "include",
        body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      });
    } catch (cause) {
      if (cause?.name === "AbortError") throw cause;
      throw new NetworkError(cause);
    }
    // A GET answered 429 is tried again, up to 3 times; writes never are.
    if (res.status !== 429 || String(method).toUpperCase() !== "GET" || n >= 3 || signal?.aborted) break;
    await wait(retryDelay(res, n));
  }

  // A 401 on an authenticated call is the expected end of an access token's
  // life. Refresh once and replay; a second 401 is a real refusal.
  if (res.status === 401 && retry && auth && tokens.has()) {
    // Another request already renewed the token this one was sent without (e.g. on reload): replay, don't rotate again.
    const current = tokens.access();
    const fresh = current && current !== token ? current : await refreshAccessToken();
    if (fresh) return send(path, { method, body, query, auth, retry: false, withMeta, blob, signal });
  }

  if (blob && res.ok) return res.blob();

  // 204 carries zero bytes — `JSON.parse('')` throws, so branch on the status
  // before touching the body (API-ROUTES §4).
  if (res.status === 204) return withMeta ? { data: null, meta: null } : null;

  let payload = null;
  try {
    payload = await res.json();
  } catch {
    /* an empty or non-JSON body; handled by the checks below */
  }

  if (!res.ok || payload?.success === false) {
    const error = payload?.error || {};
    throw new ApiError({
      code: error.code,
      message: error.message,
      status: res.status,
      details: error.details,
    });
  }

  // `meta` is present only when the handler passed one, and a paginated list is
  // where it matters — `meta.pagination.total` is the only source for a "6,488
  // games" count. Callers that want it ask; everyone else gets `data` alone.
  return withMeta ? { data: payload?.data ?? null, meta: payload?.meta ?? null } : (payload?.data ?? null);
}

export const get = (path, opts) => request(path, { ...opts, method: "GET" });
export const post = (path, body, opts) => request(path, { ...opts, method: "POST", body });
export const put = (path, body, opts) => request(path, { ...opts, method: "PUT", body });
export const patch = (path, body, opts) => request(path, { ...opts, method: "PATCH", body });
export const del = (path, opts) => request(path, { ...opts, method: "DELETE" });

/* Dev-only self-check of which reads are kept (no test runner in this app). */
if (import.meta.env?.DEV) {
  console.assert(ttlFor("/admin/features/public") === 30000 && ttlFor("/admin/branding/public") === 30000, "api: site config kept 30 s");
  console.assert(ttlFor("/user/auth/me") === 3000 && ttlFor("/user/vip") === 3000, "api: account summaries kept 3 s");
  console.assert(ttlFor("/user/vip/levels") === 0 && ttlFor("/user/wallet/balances") === 0, "api: other reads only shared in flight");
}
