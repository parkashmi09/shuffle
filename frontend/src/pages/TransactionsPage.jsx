import { useMemo, useState } from "react";
import { cx } from "../lib/carousel";
import { navigate, usePath } from "../lib/router";
import { useApi } from "../lib/useResource";
import { useSession } from "../lib/sessionContext";
import { displayFiat, resolveGame } from "../lib/adapters";
import { betHistory, funding, history, sportsBets, tips, wallet } from "../lib/endpoints";
import { useGate } from "../lib/gates";
import { sections } from "../data/catalog";
import WalletSelect, { CoinIcon } from "../components/wallet/CurrencySelect";
import PlayerLink from "../components/profile/PlayerLink";
import TableSkeleton from "../components/ui/TableSkeleton";
import { Pagination } from "./PromotionsPage";

/**
 * `/transactions` — reference `pages/transactions/[tab]`.
 *
 * Rebuilt against the live page. The previous pass invented the whole thing:
 * a `TransactionsReference_*` class family that exists nowhere in the
 * reference, a hand-rolled tab strip and filter popover, and a POST to
 * `/api/v1/transactions/history`, a route no service serves. None of that
 * survives. What the live page actually is:
 *
 *   LayoutContainer_column
 *     Transactions_flexCell            title + the mobile-only filter icon
 *     Transactions_transactionViewTabsWrapper
 *       Tab_root                       the six tabs, the same `Tab_*` the
 *                                      affiliate and wallet pages use
 *       Transactions_selectRowWrapper  the desktop Filter button
 *     TransactionFilterOptions_filterWrapper   coin + page size, when open
 *     Table_root                       the table, one class per tab
 *
 * The tab is the URL, not component state: `/transactions` is Deposits and the
 * other five are `/transactions/<id>`, which is what the reference links.
 *
 * ── WHAT EACH TAB READS ──────────────────────────────────────────────────
 *
 * Each has a real endpoint behind it; Tip / Rain is `GET /user/tip/history` (tips only —
 * there is no rain module) and follows the owner's `tips` plan. A tab whose service is
 * down (sports-bets when `sports-service` is not running) renders the empty state.
 */

const TABS = [
  { id: "deposits", label: "Deposits", gate: "deposit" },
  { id: "withdrawals", label: "Withdrawals", gate: "withdraw" },
  { id: "bets", label: "Casino Bets" },
  { id: "sports-bets", label: "Sports Bets", gate: "sports" },
  { id: "tip-rain", label: "Tip / Rain", gate: "tips" },
  { id: "transfers", label: "Transfers", gate: "deposit" },
  { id: "other", label: "Other" },
];

/** An agent's player has no deposits or withdrawals of their own: one statement of the ledger. */
const AGENT_TABS = [{ id: "other", label: "Statement" }];

/** Deposits is the bare `/transactions`; the rest carry their id. */
const pathFor = (id) => (id === "deposits" ? "/transactions" : `/transactions/${id}`);

const PAGE_SIZES = [
  { value: "10", label: "10 Positions" },
  { value: "25", label: "25 Positions" },
  { value: "50", label: "50 Positions" },
];

const KNOWN_GAMES = sections.flatMap((s) => s.games || []);

/**
 * The six tables.
 *
 * `skeleton` is the loading row's shape, read off the live page: `r` is a bar,
 * `cr` a circle and a bar — the cells that hold a coin mark or an avatar. Ten
 * rows, as the reference renders.
 */
const VIEWS = {
  deposits: {
    table: "DepositTransactions_table",
    header: "DepositTransactions_header",
    columns: ["Date", "Method", "Amount", "Transaction ID", "Status"],
    skeleton: ["r", "r", "cr", "cr", "r"],
  },
  withdrawals: {
    table: "WithdrawalTransactions_table",
    header: "WithdrawalTransactions_header",
    columns: ["Date", "Method", "Amount", "Transaction ID", "Status", { label: "", className: "WithdrawalTransactions_row" }],
    skeleton: ["r", "r", "cr", "cr", "r", "r"],
  },
  bets: {
    table: "BetTransactions_table",
    header: "BetTransactions_header",
    columns: [
      { label: "Game", className: "BetTransactions_data" },
      { label: "Date", className: "BetTransactions_dateTooltipTrigger" },
      { label: "Amount", className: "BetTransactions_currency" },
      "Multiplier",
      { label: "Bet ID", className: "BetTransactions_row" },
    ],
    skeleton: ["r", "r", "cr", "cr", "r"],
  },
  "sports-bets": {
    table: "SportsBetsTransactions_table",
    header: "SportsBetsTransactions_header",
    columns: ["Status", "Event", "Date Placed", "Odds", "Stake", "Payout", "Bet ID"],
    skeleton: ["r", "cr", "r", "r", "cr", "cr", "r"],
  },
  "tip-rain": {
    table: "TipRainTransactions_table",
    header: "TipRainTransactions_header",
    columns: ["Type", "User", "Date", "Amount"],
    skeleton: ["r", "cr", "r", "cr"],
  },
  transfers: {
    table: "OtherTransactions_table",
    header: "OtherTransactions_header",
    columns: ["Type", "Date", "Amount", { label: "Direction", className: "OtherTransactions_row" }],
    skeleton: ["r", "r", "r", "r"],
  },
  other: {
    table: "OtherTransactions_table",
    header: "OtherTransactions_header",
    columns: ["Type", "Date", "Amount", { label: "Status", className: "OtherTransactions_row" }],
    skeleton: ["r", "r", "cr", "r"],
  },
};

const label = (column) => (typeof column === "string" ? column : column.label);
const columnClass = (column) => (typeof column === "string" ? undefined : column.className);

/** `Sep 12, 2026, 11:04` — the reference's own shortening. */
function shortDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** A coin mark and its amount in the player's display fiat, as on the reference. */
function Money({ amount, coin }) {
  const { displayCurrency, rates } = useSession();
  return (
    <span className="IconValue_root FormattedAmount_root">
      <CoinIcon code={coin} />
      {displayFiat(amount ?? "0", coin, displayCurrency, rates)}
    </span>
  );
}

function shorten(value) {
  const text = String(value ?? "");
  return text.length > 18 ? `${text.slice(0, 8)}…${text.slice(-6)}` : text || "—";
}

/** `Cf36otA...` — the reference's bet-id shortening. */
function shortenBetId(value) {
  const text = String(value ?? "");
  if (!text) return "—";
  if (text.length <= 10) return text;
  return `${text.slice(0, 7)}...`;
}

function BetGameCell({ title, knownGames }) {
  const game = resolveGame(title, knownGames);
  return (
    <span className="ActivityBaseTable_gameTitle BetTransactions_gameTitle">
      <img alt={game.name} className="nimg-contain" height="16" src={game.img} width="16" />
      <span className="GameTitle_root">{game.name}</span>
    </span>
  );
}

function BetMultiplierCell({ row }) {
  const mult = betMultiplier(row);
  const lose = mult < 1;
  return (
    <span className="MultiplierCell_root">
      <img
        alt=""
        className={cx(lose && "MultiplierCell_greyOut")}
        height="16"
        src={`/icons/${lose ? "multi-decrease" : "multi-increase"}.svg`}
        width="16"
      />
      <span className={cx(lose && "MultiplierCell_greyOut")}>{mult.toFixed(2)}x</span>
    </span>
  );
}

function BetIdCell({ id }) {
  const [copied, setCopied] = useState(false);
  const full = String(id ?? "");
  return (
    <button
      type="button"
      className="BetTransactions_betIdLink"
      aria-label="Copy bet id"
      onClick={() => {
        if (!full) return;
        navigator.clipboard?.writeText(full).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => {}
        );
      }}
    >
      <img alt="" height="16" width="16" src={copied ? "/icons/tick-circle-green.svg" : "/icons/copy.svg"} />
      <span>{shortenBetId(full)}</span>
    </button>
  );
}

/** A fiat request still `In Queue` can be withdrawn by the player; the hold returns to the balance. */
function CancelWithdrawal({ id, onDone }) {
  const { refreshBalances } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cancel = async () => {
    setBusy(true);
    setError("");
    try {
      await funding.cancelFiatWithdrawal(id);
      refreshBalances();
      onDone();
    } catch (e) {
      setError(e.message || "Could not cancel.");
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      title={error || undefined}
      disabled={busy}
      onClick={cancel}
      className="ButtonVariants_root ButtonVariants_buttonHeightSmall ButtonVariants_secondary"
    >
      <span className="ButtonVariants_buttonContent">{busy ? "Cancelling…" : error ? "Retry cancel" : "Cancel"}</span>
    </button>
  );
}

/** In-house rounds carry stake and win on one row; separate BET/WIN legs do not. */
function betMultiplier(row) {
  const stake = Number(row.amount) || 0;
  if (stake <= 0) return 0;
  const profit = Number(row.profit) || 0;
  if (row.transaction_type === "ROUND") return (stake + profit) / stake;
  return 0;
}

/** Player-facing labels for `credits_ledger.reason` (and a few module-specific codes). */
const LEDGER_REASON_LABELS = {
  BET_STAKE: "Casino bet",
  BET_PAYOUT: "Casino win",
  BET_REFUND: "Bet refund",
  BET_ROLLBACK: "Bet rollback",
  DEPOSIT: "Deposit",
  WITHDRAWAL: "Withdrawal",
  WITHDRAWAL_REVERSAL: "Withdrawal reversal",
  ADMIN_CREDIT: "Admin credit",
  ADMIN_DEBIT: "Admin debit",
  TRANSFER_IN: "Transfer in",
  TRANSFER_OUT: "Transfer out",
  BONUS: "Bonus",
  BONUS_REVERSAL: "Bonus reversal",
  rakeback_claim: "Rakeback",
  p2p_sell_hold: "P2P sell hold",
  p2p_sell_refund: "P2P refund",
  p2p_buy_release: "P2P buy release",
};

function formatLedgerReasonCode(code) {
  if (!code) return "—";
  return String(code)
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

/** Prefer operator-written descriptions (vault, transfers), then known reason codes. */
function ledgerTypeLabel({ reason, description }) {
  const desc = String(description ?? "").trim();
  if (desc && desc !== reason) return desc;
  const key = String(reason ?? "");
  if (LEDGER_REASON_LABELS[key]) return LEDGER_REASON_LABELS[key];
  if (LEDGER_REASON_LABELS[key.toUpperCase()]) return LEDGER_REASON_LABELS[key.toUpperCase()];
  return formatLedgerReasonCode(key);
}

/** `GET /user/wallet/ledger` returns raw `credits_ledger` columns. */
function mapLedgerRow(row) {
  const amount = Number(row.amount) || 0;
  const reason = row.reason;
  const description = row.description;
  return {
    id: row.id,
    reason,
    description,
    type: ledgerTypeLabel({ reason, description }),
    createdAt: row.created_at,
    amount: Math.abs(amount),
    currency: row.currency,
    direction: amount >= 0 ? "credit" : "debit",
  };
}

/**
 * One tab's rows.
 *
 * Each entry returns the endpoint to read and how to turn a row into cells, so
 * the table below stays one component rather than six near-copies.
 */
const SOURCES = {
  /*
   * Both money tabs come from `transaction-history`, which merges every rail
   * server-side and hands back one row shape. Reading `/user/deposits/fiat`
   * here (as an earlier pass did) showed fiat only, so a crypto deposit was
   * absent from the player's own history — and the Method column printed the
   * currency, because fiat-only rows have no rail to name.
   */
  deposits: {
    fetch: ({ limit, offset, coin }) =>
      history
        .deposits({ limit, offset, ...(coin ? { currency: coin } : {}) })
        .then((rows) => (Array.isArray(rows) ? rows : [])),
    key: (row) => `${row.method}-${row.id}`,
    cells: (row) => [
      shortDate(row.date),
      row.type || row.method || "—",
      <Money amount={row.amount} coin={row.currency} />,
      shorten(row.reference || row.id),
      row.status || "—",
    ],
  },
  withdrawals: {
    fetch: ({ limit, offset, coin }) =>
      history
        .withdrawals({ limit, offset, ...(coin ? { currency: coin } : {}) })
        .then((rows) => (Array.isArray(rows) ? rows : [])),
    key: (row) => `${row.method}-${row.id}`,
    cells: (row, reload) => [
      shortDate(row.date),
      row.type || row.method || "—",
      <Money amount={row.amount} coin={row.currency} />,
      shorten(row.reference || row.id),
      row.status || "—",
      row.method === "manual" && row.status === "in queue" ? <CancelWithdrawal id={row.id} onDone={reload} /> : "",
    ],
  },
  bets: {
    // Player history is `.strict()` on the casino route — `currency` is not a
    // valid query key and would 422. Filtered client-side after the page fetch (`match`).
    fetch: ({ limit, page }) => betHistory.mine({ limit, page }).then((r) => r?.data ?? []),
    match: (row, coin) => String(row.currency_code || "").toUpperCase() === coin,
    key: (row) => row.transaction_id || row.round_id || row.id,
    cells: (row) => [
      <BetGameCell title={row.game_title || row.gameName || row.game} knownGames={KNOWN_GAMES} />,
      shortDate(row.transaction_timestamp || row.createdAt),
      <Money amount={row.amount} coin={row.currency_code || row.currency} />,
      <BetMultiplierCell row={row} />,
      <BetIdCell id={row.transaction_id || row.round_id || row.betId || row.id} />,
    ],
  },
  "sports-bets": {
    fetch: ({ limit, page }) => sportsBets.mine({ limit, page }).then((r) => r?.data ?? []),
    key: (row) => row.id,
    // Raw `sports_bets` columns — see `sportsPayout` for the missing payout column.
    cells: (row) => [
      row.result_status || row.status || "—",
      <span className="SportsBetsTransactions_fixtureName">{row.match_title || row.event_name || "—"}</span>,
      shortDate(row.created_at),
      row.odds ?? "—",
      <Money amount={row.stake_amount} coin={row.original_currency || "INR"} />,
      <Money amount={sportsPayout(row)} coin={row.original_currency || "INR"} />,
      shorten(String(row.id)),
    ],
  },
  "tip-rain": {
    // The route has no currency filter, so the coin narrows the page client-side.
    fetch: ({ limit, offset }) => tips.history({ limit, offset }).then((r) => r?.rows ?? []),
    match: (row, coin) => String(row.currency).toUpperCase() === coin,
    key: (row) => row.id,
    cells: (row) => [
      row.direction === "sent" ? "Tip sent" : "Tip received",
      row.counterparty ? <PlayerLink id={row.counterparty.id} name={row.counterparty.name} /> : "—",
      shortDate(row.createdAt),
      <Money amount={row.amount} coin={row.currency} />,
    ],
  },
  transfers: {
    // Staff transfers are INR rows (`currency: "INR"`); the coin filter applies.
    fetch: ({ limit, offset, coin }) =>
      history.transfers({ limit, offset, ...(coin ? { currency: coin } : {}) }).then((rows) => (Array.isArray(rows) ? rows : [])),
    key: (row) => row.id,
    cells: (row) => [
      row.note || formatLedgerReasonCode(row.transferType) || "Transfer",
      shortDate(row.createdAt),
      <Money amount={row.amount} coin={row.currency || "INR"} />,
      <span className={row.direction === "credit" ? "OtherTransactions_success" : undefined}>
        {row.direction === "credit" ? "Credit" : row.direction === "debit" ? "Debit" : "—"}
      </span>,
    ],
  },
  other: {
    fetch: ({ limit, offset, coin }) =>
      wallet
        .ledger({ limit, offset, ...(coin ? { currency: coin } : {}) })
        .then((r) => (r?.data ?? []).map(mapLedgerRow)),
    key: (row) => row.id,
    cells: (row) => [
      row.type || ledgerTypeLabel(row) || "—",
      shortDate(row.createdAt),
      <Money amount={row.amount} coin={row.currency} />,
      <span className={row.direction === "credit" ? "OtherTransactions_success" : undefined}>
        {row.direction === "credit" ? "Credit" : "Debit"}
      </span>,
    ],
  },
};

/** Per-currency sums over the tab's rails (completed rows only), above the table; other statuses counted beside. */
function TotalsHeader({ kind }) {
  const { data } = useApi(`transactions:totals:${kind}`, () =>
    kind === "deposits"
      ? Promise.all([history.cryptoStats().catch(() => []), history.fiatStats().catch(() => [])]).then(([a, b]) => [...(a ?? []), ...(b ?? [])])
      : history.withdrawalStats()
  );
  const sums = {};
  for (const r of Array.isArray(data) ? data : []) {
    if (!r?.currency) continue;
    const t = (sums[r.currency] ??= { total: 0, count: 0, all: 0 });
    t.total += Number(r.total) || 0;
    t.count += r.count || 0;
    t.all += Object.values(r.byStatus || {}).reduce((n, s) => n + (s?.count || 0), 0) || r.count || 0;
  }
  // Rows with nothing in any status can come back; leave them out.
  const entries = Object.entries(sums).filter(([, t]) => t.all > 0);
  if (!entries.length) return null;
  return (
    <div className="MiniList_root Transactions_totals">
      <h5 className="MiniList_heading">{kind === "deposits" ? "Deposits by currency" : "Fiat withdrawals by currency"}</h5>
      <div className="MiniList_grid">
        {entries.map(([currency, t]) => (
          <div key={currency} className="MiniList_row">
            <Money amount={t.total} coin={currency} />
            <span className="MiniList_meta">
              {t.count} completed{t.all > t.count ? ` · ${t.all - t.count} other` : ""}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Gateway deposits still waiting on the provider (`GET /user/payments/orders`), each with a
 * status re-check. The re-check only reports what the provider says; the callback credits.
 */
function PendingOrders() {
  const { data, reload } = useApi("transactions:pending-orders", () => funding.orders({ flow: "payin", limit: 50 }));
  const [checked, setChecked] = useState({});
  const pending = (Array.isArray(data) ? data : []).filter((o) => o.status === "pending");
  if (!pending.length) return null;
  const check = async (o) => {
    const key = `${o.provider}:${o.reference}`;
    setChecked((c) => ({ ...c, [key]: "Checking…" }));
    try {
      const res = await funding.refreshOrder(o.provider, o.reference);
      const said = res?.providerView?.status ?? res?.providerView?.state ?? res?.status;
      setChecked((c) => ({ ...c, [key]: said ? `Provider says: ${said}` : "No update yet" }));
      reload();
    } catch (e) {
      setChecked((c) => ({ ...c, [key]: e?.message || "Could not check." }));
    }
  };
  return (
    <div className="MiniList_root Transactions_totals">
      <h5 className="MiniList_heading">Pending deposits</h5>
      {pending.map((o) => {
        const key = `${o.provider}:${o.reference}`;
        return (
          <div key={key} className="MiniList_row">
            <span>
              <Money amount={o.amount} coin={o.currency} /> <span className="MiniList_meta">{shortDate(o.createdAt)} · {shorten(o.reference)}</span>
              {checked[key] && (
                <>
                  <br />
                  <span className="MiniList_meta">{checked[key]}</span>
                </>
              )}
            </span>
            <button
              type="button"
              disabled={checked[key] === "Checking…"}
              onClick={() => check(o)}
              className="ButtonVariants_root ButtonVariants_buttonHeightSmall ButtonVariants_secondary"
            >
              <span className="ButtonVariants_buttonContent">Check status</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** No payout column on `sports_bets`: a won back bet returns stake × odds, a won lay its liability + the stake. */
function sportsPayout(row) {
  if (!/^won$/i.test(row.result_status || "")) return 0;
  const stake = Number(row.stake_amount) || 0;
  return /^(lay|no)$/i.test(row.bet_type || "") ? stake + (Number(row.liability) || 0) : stake * (Number(row.odds) || 0);
}

export default function TransactionsPage() {
  const path = usePath();
  const { signedIn, balances } = useSession();
  const on = useGate();
  const tabs = on.agentPlayer ? AGENT_TABS : TABS.filter((t) => !t.gate || on(t.gate));
  const active =
    tabs.find((t) => pathFor(t.id) === path)?.id ||
    (path === "/transactions/deposits" && tabs.some((t) => t.id === "deposits") ? "deposits" : null) ||
    tabs[0].id;
  const view = VIEWS[active];
  const source = SOURCES[active];

  const [filterOpen, setFilterOpen] = useState(false);
  const [coin, setCoin] = useState("ALL");
  const [pageSize, setPageSize] = useState("10");
  // The page belongs to one tab / coin / size: changing any of them starts again at page 1.
  const filterKey = `${active}:${coin}:${pageSize}`;
  const [paging, setPaging] = useState({ key: filterKey, page: 1 });
  const page = paging.key === filterKey ? paging.page : 1;
  const setPage = (next) => setPaging({ key: filterKey, page: next });

  // `ALL Coins` first, then the wallet's own currencies — the same list the
  // live filter offers, built from what this wallet actually holds.
  const coinOptions = useMemo(
    () => [
      { value: "ALL", label: "All Coins", iconSrc: "/icons/coin-outline.svg" },
      ...Object.keys(balances || {}).map((code) => ({ value: code, label: code, icon: code })),
    ],
    [balances]
  );

  const { data, loading, reload } = useApi(
    `transactions:${filterKey}:${page}:${signedIn}`,
    async () => {
      if (!signedIn || !source) return { rows: [], full: false };
      const limit = Number(pageSize);
      const pick = coin === "ALL" ? null : coin;
      // A service that is down must leave the table empty, not break the page.
      const raw = await source.fetch({ limit, offset: (page - 1) * limit, page, coin: pick }).catch(() => []);
      const list = Array.isArray(raw) ? raw : [];
      // shortcut: "a full page means there may be more" — no totals from these routes; an exact multiple shows one empty last page.
      return { rows: pick && source.match ? list.filter((row) => source.match(row, pick)) : list, full: list.length >= limit };
    }
  );

  const rows = data?.rows || [];
  const lastPage = data?.full ? page + 1 : page;

  return (
    <section className="LayoutContainer_root LayoutContainer_mobile-top-lg1 LayoutContainer_mobile-bottom-lg1 LayoutContainer_tablet-top-lg2 LayoutContainer_tablet-bottom-lg2 LayoutContainer_column Transactions_root">
      <div className="Transactions_flexCell">
        <h2 className="Heading_root Heading_h2 TitlePage_root">Transactions</h2>
        {/* Below the desktop breakpoint the Filter button collapses to this
            icon; `Transactions_active` is the reference's own on-state. */}
        <div className="Flex_root Flex_sm4 Transactions_mobileIcons" style={{ justifyContent: "flex-end", alignItems: "center" }}>
          <button
            type="button"
            aria-label="Filter"
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen((open) => !open)}
            className={cx(
              "ButtonVariants_root ButtonVariants_buttonHeightMedium ButtonVariants_icon ButtonVariants_hasIcon Transactions_buttonIcon",
              filterOpen && "Transactions_active"
            )}
          >
            <span className="ButtonVariants_buttonContent">
              <span className="ButtonIcon_root">
                <img alt="filter" src="/icons/filters.svg" />
              </span>
            </span>
          </button>
        </div>
      </div>

      <div className="Flex_root Flex_md2 Transactions_transactionViewTabsWrapper">
        <div className="Tab_root">
          <div className="Tab_tabsContainer" role="tablist">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={tab.id === active}
                className={cx("Tab_tab", tab.id === active && "Tab_active")}
                disabled={tab.id === active}
                value={tab.id}
                onClick={() => navigate(pathFor(tab.id))}
              >
                <p className="Tab_text">{tab.label}</p>
              </button>
            ))}
          </div>
        </div>
        <div className="Transactions_selectRowWrapper">
          <button
            type="button"
            aria-expanded={filterOpen}
            className="ButtonVariants_root ButtonVariants_buttonHeightMedium ButtonVariants_tertiary"
            onClick={() => setFilterOpen((open) => !open)}
          >
            <span className="ButtonVariants_buttonContent">
              Filter
              <img
                alt="collapse-chevron"
                src="/icons/chevron.svg"
                className={cx("Transactions_chevron", filterOpen ? "Transactions_chevronOpen" : "Transactions_chevronClosed")}
              />
            </span>
          </button>
        </div>
      </div>

      {/* Closed, the reference renders no wrapper at all — not a hidden one.
          That matters: the wrapper carries a 16px bottom margin, so leaving it
          mounted pushes the table down by that much with nothing on screen to
          explain it. */}
      {filterOpen && (
      <div className="TransactionFilterOptions_filterWrapper">
        <div className="TransactionFilterOptions_filterContent TransactionFilterOptions_filterContentOpen">
          <div className="Flex_root" style={{ alignItems: "center" }}>
            <h3>Filter by:</h3>
          </div>
          <div className="TransactionFilterOptions_filterTabsWrapper">
            <div className="TransactionFilterOptions_filterOptions">
              <WalletSelect
                options={coinOptions}
                value={coin}
                onChange={setCoin}
              />
            </div>
            <div className="TransactionFilterOptions_filterOptions">
              <WalletSelect variant="plain" options={PAGE_SIZES} value={pageSize} onChange={setPageSize} />
            </div>
          </div>
        </div>
      </div>
      )}

      {signedIn && (active === "deposits" || active === "withdrawals") && <TotalsHeader key={active} kind={active} />}
      {signedIn && active === "deposits" && <PendingOrders />}

      <div className="Table_root">
        <table className={cx("Table_table", view.table)}>
          <thead className={view.header}>
            <tr>
              {view.columns.map((column, i) => (
                <td key={label(column) || i} className={columnClass(column)}>
                  {label(column)}
                </td>
              ))}
            </tr>
          </thead>
          {loading && <TableSkeleton cells={view.skeleton} />}
          {!loading && rows.length > 0 && (
            <tbody className="TableBody_tbody TableBody_even" data-testid="table-body">
              {rows.map((row) => (
                <tr key={source.key(row)}>
                  {source.cells(row, reload).map((cell, i) => (
                    <td key={label(view.columns[i]) || i} className={columnClass(view.columns[i])}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          )}
        </table>
        {!loading && rows.length === 0 && (
          <div className="Table_noResult">
            <p>No transactions to show.</p>
          </div>
        )}
      </div>

      {lastPage > 1 && <Pagination page={page} total={lastPage} onChange={setPage} className="Transactions_pagination" />}
    </section>
  );
}
