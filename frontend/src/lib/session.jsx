import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, setAuthLostHandler, tokens } from "./api";
import {
  auth as authApi,
  affiliate as affiliateApi,
  preferences as preferencesApi,
  rates as ratesApi,
  site as siteApi,
  wallet as walletApi,
} from "./endpoints";
import { markLiveWritten } from "./liveStore";
import { LIVE, onLive, rebindSiteLive, setPlayerCapabilities } from "./siteLive";
import { setCoins } from "./currencies";
import { agentPlayerCaps } from "./agentBase";
import {
  clearStoredReferral,
  normalizeReferralInput,
  readStoredCampaign,
  readStoredReferral,
} from "./referralCapture";
import { primaryBalance } from "./adapters";
import { readStoredPreferences, writeStoredPreferences } from "./playerPreferences";
import { SessionContext } from "./sessionContext";
import { pushLogin, pushLogout } from './onesignal.js';
import { alertWarning } from "./alerts";

/**
 * Who is signed in, and what their wallet says.
 *
 * One provider at the root of the shell. Everything that needs the player —
 * the header, the auth modal, the board's "My Bets" tab — reads it from here
 * rather than lifting state through `AppShell`.
 *
 * ── ON TOKEN STORAGE ─────────────────────────────────────────────────────
 *
 * Both tokens sit in `localStorage`, which means script on this origin can
 * read them. The better arrangement is the refresh token in an httpOnly cookie
 * — but `POST /user/auth/login` returns it in the JSON body today, so that is a
 * backend change and not something to fake here. It is written down in
 * `docs/FRONTEND-BACKEND-INTEGRATION.md` §7 rather than quietly worked around.
 */

/** `status` distinguishes "still checking a stored token" from "definitely signed out". */
const SIGNED_OUT = { user: null, balances: null, status: "anonymous" };

/** Which wallet the header spends from. Per-viewer, so `localStorage` is the right home. */
const CURRENCY_KEY = "shuffle.currency";

/**
 * The fiat currency the header's figure is written in.
 *
 * The live bar shows `₹0.00` beside an ETH mark — the coin names the wallet,
 * the number is its worth in the player's display currency. The backend has no
 * column for that choice (`userconfig` carries theme, language and two
 * notification flags, nothing else), so it lives here. INR is the default
 * because it is what the reference shows and what this platform's own site
 * config is oriented around.
 */
const DISPLAY_KEY = "shuffle.displayCurrency";
const DEFAULT_DISPLAY = "INR";

/** `/auth/me` capabilities, carrying the demo account's own flag for the gates. */
const capabilitiesOf = (user) => (user?.demo === true && user.capabilities ? { ...user.capabilities, demo: true } : user?.capabilities);

const readStored = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** The access token's `mcp` claim (backend: set while the password is one staff chose). */
function tokenMustChange() {
  try {
    const part = tokens.access()?.split(".")[1];
    return part ? JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))).mcp === true : false;
  } catch {
    return false;
  }
}

export function SessionProvider({ children }) {
  const [state, setState] = useState(() => ({
    user: null,
    balances: null,
    // A stored token means a session may exist; the shell must not flash the
    // signed-out header before `/auth/me` has answered.
    status: tokens.access() ? "restoring" : "anonymous",
  }));

  /**
   * The currency in the header.
   *
   * Remembered per browser, but never trusted blindly — a stored code the
   * wallet no longer returns would render a pill with no balance behind it, so
   * `currency` below falls back to the account's own biggest holding whenever
   * the stored one is not in the response.
   */
  const [preferred, setPreferred] = useState(() => readStored(CURRENCY_KEY));
  const [displayCurrency, setDisplayCurrency] = useState(
    () => readStored(DISPLAY_KEY) || DEFAULT_DISPLAY
  );

  /**
   * Preference-driven display — Settings → Preferences.
   *
   * `fiatView` / `hideZeroBalances` are client-only (no `userconfig` column).
   * `hideBalance` is Streamer Mode, loaded from `GET /user/preferences` once
   * signed in so another browser that toggled it is honoured here too.
   */
  const [fiatView, setFiatViewState] = useState(() => Boolean(readStoredPreferences().fiatView));
  const [hideZeroBalances, setHideZeroBalancesState] = useState(() =>
    Boolean(readStoredPreferences().hideZeroBalances)
  );
  const [hideBalance, setHideBalance] = useState(false);

  /** USD-per-unit for every currency the platform prices. Public, so read once at mount. */
  const [rates, setRates] = useState(null);

  const chooseCurrency = useCallback((code) => {
    setPreferred(code);
    try {
      localStorage.setItem(CURRENCY_KEY, code);
    } catch {
      /* private mode — the choice lasts for this page only */
    }
  }, []);

  const chooseDisplayCurrency = useCallback((code) => {
    setDisplayCurrency(code);
    try {
      localStorage.setItem(DISPLAY_KEY, code);
    } catch {
      /* private mode — the choice lasts for this page only */
    }
  }, []);

  const setFiatView = useCallback((on) => {
    const next = Boolean(on);
    setFiatViewState(next);
    writeStoredPreferences({ fiatView: next });
  }, []);

  const setHideZeroBalances = useCallback((on) => {
    const next = Boolean(on);
    setHideZeroBalancesState(next);
    writeStoredPreferences({ hideZeroBalances: next });
  }, []);

  /** The site admin's default currency: the header's fallback when the wallet holds nothing else. */
  const [defaultCurrency, setDefaultCurrency] = useState(null);
  useEffect(() => {
    siteApi
      .config()
      .then((c) => typeof c?.defaultCurrency === "string" && setDefaultCurrency(c.defaultCurrency.toUpperCase()))
      .catch(() => {});
  }, []);

  // The page opens signed out while a session restores, so only a real sign-out forgets the coin.
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (state.status === "authenticated") wasSignedIn.current = true;
    if (state.status !== "anonymous" || !wasSignedIn.current) return;
    wasSignedIn.current = false;
    setPreferred(null);
    try {
      localStorage.removeItem(CURRENCY_KEY);
    } catch {
      /* private mode — nothing was stored */
    }
  }, [state.status]);

  const signOutLocal = useCallback(() => {
    // Untie this browser from the player, so a shared machine stops receiving their pushes.
    pushLogout();
    tokens.clear();
    rebindSiteLive();
    setPlayerCapabilities(null);
    setState(SIGNED_OUT);
  }, []);

  // A refresh that fails is the end of the session, and it can happen inside
  // any request. The api layer calls this when that happens.
  useEffect(() => {
    setAuthLostHandler(signOutLocal);
    return () => setAuthLostHandler(() => {});
  }, [signOutLocal]);

  const loadBalances = useCallback(async () => {
    try {
      const balances = await walletApi.balances();
      setState((s) => (s.user ? { ...s, balances } : s));
      return balances;
    } catch {
      // A wallet read failing must not sign anybody out — the header just shows
      // nothing where the balance goes.
      return null;
    }
  }, []);

  /**
   * Money that arrives from elsewhere (a tip, an admin credit, a settled round) shows without a
   * reload, as in hash: `CREDIT` carries every balance; `accountUpdated` re-reads the wallet; a
   * (re)connect or the tab coming back into view re-reads it in case a push was missed.
   */
  useEffect(() => {
    if (state.status !== "authenticated") return undefined;
    const refresh = () => {
      if (document.visibilityState === "visible") loadBalances();
    };
    const offs = [
      onLive(LIVE.CREDIT, (data) => {
        if (!data?.credit || typeof data.credit !== "object") return;
        setState((s) => (s.user ? { ...s, balances: { ...(s.balances ?? {}), ...Object.fromEntries(Object.entries(data.credit).map(([code, value]) => [code.toUpperCase(), value])) } } : s));
      }),
      // A lock or capability change: `/auth/me` again, so the gates follow without waiting for a 403.
      onLive(LIVE.ACCOUNT_UPDATED, () => {
        markLiveWritten(); // a state from before the change must not answer `/auth/me`
        loadBalances();
        authApi.me().then((me) => {
          setPlayerCapabilities(capabilitiesOf(me));
          setState((s) => (s.user ? { ...s, user: { ...s.user, ...me } } : s));
        }, () => {});
      }),
      // A coin switched on or off changes what the wallet answers: a state from before it must not.
      onLive(LIVE.CURRENCIES_UPDATED, () => {
        markLiveWritten();
        loadBalances();
      }),
      onLive(LIVE.CONNECT, refresh),
    ];
    document.addEventListener("visibilitychange", refresh);
    return () => {
      offs.forEach((off) => off());
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [state.status, loadBalances]);

  /** The owner or site admin switched a coin or network: the list follows without a reload. */
  useEffect(() => onLive(LIVE.CURRENCIES_UPDATED, setCoins), []);

  /** Restore from a stored token on first paint. */
  useEffect(() => {
    if (state.status !== "restoring") return undefined;
    let cancelled = false;

    (async () => {
      try {
        // `/auth/me` also answers on an agent player's temporary password (everything else is 403
        // PASSWORD_CHANGE_REQUIRED), and carries `mustChangePassword` and `capabilities`.
        const user = await authApi.me();
        if (cancelled) return;
        setPlayerCapabilities(capabilitiesOf(user));
        // A reload restoring the session — tie the push subscription to the player again.
        pushLogin(user?.id);
        setState({ user, balances: null, status: "authenticated" });
      } catch (error) {
        if (cancelled) return;
        // 401 means the stored token is spent and the refresh (already tried by
        // the api layer) did not save it. Anything else — the gateway being
        // down, say — is not proof the session is invalid, but there is no user
        // object to render either way.
        if (!(error instanceof ApiError) || error.status === 401) tokens.clear();
        setPlayerCapabilities(null);
        setState(SIGNED_OUT);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [state.status]);

  /**
   * The price table.
   *
   * A public route, and the same table for everybody, so it is read once when
   * the provider mounts rather than per signed-in session. A failure leaves
   * `rates` null and the header falls back to the coin's own amount.
   */
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const list = await ratesApi.all();
        if (!cancelled) setRates(list);
      } catch {
        /* no price table — `displayFiat` falls back on its own */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // On a temporary password every read but `/auth/me` is refused: wait for ForcePasswordModal.
  // The access token's `mcp` claim says the same, should a reply ever arrive without the field.
  const pendingPassword = Boolean(state.user && (state.user.mustChangePassword || tokenMustChange()));

  /** Pull the wallet once a user is known. Later refreshes go through `refreshBalances`. */
  useEffect(() => {
    if (state.status !== "authenticated" || state.balances || pendingPassword) return undefined;
    let cancelled = false;

    (async () => {
      try {
        const balances = await walletApi.balances();
        if (!cancelled) setState((s) => (s.user ? { ...s, balances } : s));
      } catch {
        // A wallet read failing must not sign anybody out — the header just
        // shows its zero state where the balance goes.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [state.status, state.balances, pendingPassword]);

  /** Streamer Mode (`hideBalance`) follows the account, not just this browser. */
  useEffect(() => {
    if (state.status !== "authenticated" || pendingPassword) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const prefs = await preferencesApi.get();
        if (!cancelled) setHideBalance(Boolean(prefs?.hideBalance));
      } catch {
        /* keep local default — Preferences tab will retry on open */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.status, pendingPassword]);

  /**
   * Idle logout (backend `POST /user/auth/activity` + `/idle-check`, window `idle_logout_minutes`).
   *
   * `/idle-check` doubles as the on/off probe: no `nextCheckAt` and not signed out means the
   * feature is off, so no heartbeat is sent. While on, real input on a visible tab sends at most
   * one heartbeat a minute, and the check re-runs at each `nextCheckAt` the backend names.
   */
  const signedInId = state.status === "authenticated" ? state.user?.id : null;
  useEffect(() => {
    if (!signedInId || pendingPassword) return undefined;
    let stopped = false;
    let on = false;
    let lastBeat = 0;
    let timer = null;

    const check = async () => {
      clearTimeout(timer);
      try {
        const r = await authApi.idleCheck();
        if (stopped) return;
        if (r?.signedOut) {
          signOutLocal();
          alertWarning("You were signed out after a period of inactivity.");
          return;
        }
        on = Boolean(r?.nextCheckAt);
        // +1s so the window has passed on the server's clock too.
        if (on) timer = setTimeout(check, Math.max(new Date(r.nextCheckAt) - Date.now(), 0) + 1000);
      } catch {
        /* a 401 is handled by the api layer; anything else waits for the next activity */
      }
    };

    const beat = () => {
      if (!on || document.visibilityState !== "visible" || Date.now() - lastBeat < 60_000) return;
      lastBeat = Date.now();
      // A session the sweep already ended answers `recorded: false`: check now rather than at the timer.
      authApi.activity().then((r) => !stopped && r?.recorded === false && check(), () => {});
    };

    const events = ["pointerdown", "keydown", "scroll", "wheel", "touchstart"];
    events.forEach((e) => window.addEventListener(e, beat, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", beat);
    check();
    return () => {
      stopped = true;
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, beat, { capture: true }));
      document.removeEventListener("visibilitychange", beat);
    };
  }, [signedInId, pendingPassword, signOutLocal]);

  /** A session obtained elsewhere (Google's `/login/google` exchange) — stored as `login` stores one. */
  const acceptSession = useCallback(async (session) => {
    tokens.set(session);
    rebindSiteLive();
    pushLogin(session.user?.id);
    // The login reply has no capabilities; `/auth/me` does (and answers on a temporary password).
    let user = session.user;
    try {
      const me = await authApi.me();
      user = { ...user, ...me };
    } catch {
      /* keep the login reply: the gates stay open and the routes still refuse */
    }
    setPlayerCapabilities(capabilitiesOf(user));
    setState({ user, balances: null, status: "authenticated" });
    return session;
  }, []);

  const login = useCallback(
    async (identifier, password, extra) => acceptSession(await authApi.login(identifier, password, extra)),
    [acceptSession]
  );

  const demoLogin = useCallback(async () => acceptSession(await authApi.demoLogin()), [acceptSession]);

  /**
   * Register, then sign in.
   *
   * `POST /auth/register` deliberately does not open a session — it answers
   * `{id, name, email}` and no token, and the backend's own comment says the
   * client calls `login` next. That second call is made here so the user is not
   * asked to type the password they just typed.
   */
  const register = useCallback(
    async (body) => {
      const referredBy = normalizeReferralInput(body.referredBy || readStoredReferral());
      const referralCampaign = readStoredCampaign();
      // The register schema is strict and has no campaign field; the campaign goes with `joinTeam` below.
      const payload = referredBy ? { ...body, referredBy } : body;
      const created = await authApi.register(payload);
      await login(body.username, body.password);
      if (referredBy) {
        try {
          await affiliateApi.joinTeam(referredBy, referralCampaign);
        } catch {
          // Registration may already have joined the team server-side.
        }
        clearStoredReferral();
      }
      return created;
    },
    [login]
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout(tokens.refresh());
    } catch {
      // The server-side revoke failing does not keep the user signed in here.
    }
    signOutLocal();
  }, [signOutLocal]);

  /* A demo account ends with its time (backend `demo_expires_at`). */
  const demoEndsAt = state.user?.demo === true ? state.user.demoExpiresAt : null;
  useEffect(() => {
    if (!demoEndsAt) return undefined;
    const timer = setTimeout(() => {
      alertWarning("Your demo session has ended.");
      logout();
    }, Math.max(0, new Date(demoEndsAt).getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [demoEndsAt, logout]);

  const value = useMemo(() => {
    // An agent's player runs on INR alone: the wallet, the coin list and the display all say so.
    const inrOnly = agentPlayerCaps(state.user?.capabilities, false);
    const balances = inrOnly && state.balances ? { INR: state.balances.INR ?? "0" } : state.balances;
    // A stored preference wins only if the wallet still carries that code;
    // otherwise fall back to whatever the account actually holds most of.
    const currency = inrOnly
      ? "INR"
      : preferred && balances && preferred in balances ? preferred : primaryBalance(balances, defaultCurrency || undefined).currency;

    return {
      user: state.user,
      balances,
      status: state.status,
      signedIn: state.status === "authenticated" && Boolean(state.user),
      /** True only while a stored token is still being checked. */
      restoring: state.status === "restoring",
      /** True while the wallet read for a known user is still in flight. */
      loadingBalances: state.status === "authenticated" && !balances,
      currency,
      setCurrency: chooseCurrency,
      displayCurrency: inrOnly ? "INR" : displayCurrency,
      setDisplayCurrency: chooseDisplayCurrency,
      fiatView,
      setFiatView,
      hideZeroBalances,
      setHideZeroBalances,
      /** Streamer Mode — sensitive figures render as a mask when true. Signed out is always off. */
      hideBalance: state.status === "authenticated" && hideBalance,
      setHideBalance,
      rates,
      login,
      demoLogin,
      acceptSession,
      register,
      logout,
      refreshBalances: loadBalances,
      /** Merge fields into the signed-in user (RequirePhone after a save). */
      updateUser: (patch) => setState((s) => (s.user ? { ...s, user: { ...s.user, ...patch } } : s)),
      /** An agent's player on the upline's temporary password (ForcePasswordModal). */
      mustChangePassword: pendingPassword,
    };
  }, [
    state,
    pendingPassword,
    defaultCurrency,
    preferred,
    chooseCurrency,
    displayCurrency,
    chooseDisplayCurrency,
    fiatView,
    setFiatView,
    hideZeroBalances,
    setHideZeroBalances,
    hideBalance,
    rates,
    login,
    demoLogin,
    acceptSession,
    register,
    logout,
    loadBalances,
  ]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
