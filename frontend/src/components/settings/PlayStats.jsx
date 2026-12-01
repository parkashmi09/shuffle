import { useState } from "react";
import { useApi } from "../../lib/useResource";
import { betHistory, profile as profileApi } from "../../lib/endpoints";
import { formatAmount } from "../../lib/adapters";
import { useGate } from "../../lib/gates";
import { useSession } from "../../lib/sessionContext";
import { cx } from "../../lib/carousel";

const PERIODS = [
  { id: "daily", label: "Today" },
  { id: "weekly", label: "This Week" },
  { id: "monthly", label: "This Month" },
];

const num = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));

function Figure({ title, value }) {
  return (
    <div className="StatisticsPanel_infoItem">
      <div className="StatisticsPanel_betValueWrapper">
        <span className="StatisticsPanel_infoTitle">{title}</span>
        <span className="StatisticsPanel_infoValue">{value}</span>
      </div>
    </div>
  );
}

function Rows({ title, rows }) {
  if (!rows.length) return null;
  return (
    <div className="MiniList_root">
      <p className="MiniList_heading">{title}</p>
      {rows.map(([key, label, value]) => (
        <div key={key} className="MiniList_row">
          <span>{label}</span>
          <span className="MiniList_meta">{value}</span>
        </div>
      ))}
    </div>
  );
}

/** Total wager / deposit and the active bonuses' wagering — `GET /user/profile/turnover`, in the display currency. */
function Turnover() {
  const on = useGate();
  const { displayCurrency } = useSession();
  const { data: t, loading, error } = useApi(`settings:turnover:${displayCurrency}`, () => profileApi.turnover(displayCurrency));
  const money = (v) => (t ? `${formatAmount(v)} ${t.currency}` : loading ? "—" : "Unavailable");
  return (
    <>
      <h3 className="MiniList_heading">Turnover</h3>
      <section className="StatisticsPanel_root" aria-busy={loading}>
        <div className="StatisticsPanel_statisticsInfo">
          <Figure title="Total wager" value={money(t?.totalWager)} />
          <Figure title="Total deposit" value={money(t?.totalDeposit)} />
        </div>
      </section>
      {error && <span className="MiniList_meta" role="alert">{error.message}</span>}
      {t && on("bonus") && t.progress != null && (
        <div className="MiniList_root">
          <div className="MiniList_row">
            <span>Bonus wagering</span>
            <span className="MiniList_meta">{money(t.wagered)} / {money(t.required)}</span>
          </div>
          <div className="MiniList_bar" role="progressbar" aria-label="Bonus wagering" aria-valuenow={t.progress} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${t.progress}%` }} />
          </div>
          <span className="MiniList_meta">{money(t.remaining)} left to wager.</span>
        </div>
      )}
      {t?.unrated?.length > 0 && <span className="MiniList_meta">Not counted, no exchange rate: {t.unrated.join(", ")}</span>}
    </>
  );
}

/**
 * Settings → Account: lifetime play (`GET /user/profile/stats`, read by SettingsAccount), turnover, and
 * the caller's place on the wager board (`GET /casino/bet-history/leaderboard/me?period=` →
 * `{ rank|null, total, bets, wagered, won }`; wagered/won are summed across coins, so no symbol).
 * Never mounted for an agent's player (SettingsAccount returns early for them).
 */
export default function PlayStats({ stats, failed }) {
  const on = useGate();
  const [period, setPeriod] = useState("weekly");
  const { data: me, loading, error } = useApi(`settings:rank:${period}`, () => betHistory.myPosition({ period }));

  const sections = [["casino", "Casino"], ["sports", "Sports"]].filter(([key]) => on(key));
  const rank = loading ? "—" : error ? "Unavailable" : me?.rank ? `#${me.rank} of ${me.total}` : "Not ranked";

  return (
    <div className="Panel_panelWrapper">
      <h2 className="Panel_panelHeading">Your Stats</h2>
      <div className="Flex_root Flex_column Flex_md2">
        <section className="StatisticsPanel_root">
          <div className="StatisticsPanel_statisticsInfo">
            <Figure title="Wins (lifetime)" value={failed ? "Unavailable" : num(stats?.wins)} />
            <Figure title="Win rate" value={failed ? "Unavailable" : stats?.winRate != null ? `${stats.winRate}%` : "—"} />
            <Figure title="Biggest win" value={failed ? "Unavailable" : stats?.biggestWin ? `${formatAmount(stats.biggestWin.amount)} ${stats.biggestWin.currency}` : "—"} />
          </div>
        </section>
        {stats?.unavailable?.length > 0 && <span className="MiniList_meta" role="status">Some figures are unavailable right now.</span>}
        {stats && (
          <div className="MiniList_grid">
            <Rows title="Bets" rows={sections.map(([key, label]) => [key, label, `${num(stats.sections[key].bets)} · $${formatAmount(stats.sections[key].wageredUsd)}`])} />
            <Rows title="Wagered" rows={stats.wagered.byCurrency.map((c) => [c.currency, c.currency, formatAmount(c.amount)])} />
            <Rows title="Favourite games" rows={on("casino") ? stats.favouriteGames.map((g) => [g.key, g.name || g.key, `$${formatAmount(g.wageredUsd)}`]) : []} />
          </div>
        )}
        {/* The backend refuses turnover without the deposit capability. */}
        {on("deposit") && <Turnover />}

        <div className="Tab_root">
          <div className="Tab_tabsContainer" role="tablist">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={period === p.id}
                className={cx("Tab_tab", period === p.id && "Tab_active")}
                disabled={period === p.id}
                onClick={() => setPeriod(p.id)}
              >
                <p className="Tab_text">{p.label}</p>
              </button>
            ))}
          </div>
        </div>

        <section className="StatisticsPanel_root" aria-busy={loading}>
          <div className="StatisticsPanel_statisticsInfo">
            <Figure title="Your rank" value={rank} />
            <Figure title="Bets" value={loading || error ? "—" : num(me?.bets)} />
            <Figure title="Wagered" value={loading || error ? "—" : num(me?.wagered)} />
            <Figure title="Won" value={loading || error ? "—" : num(me?.won)} />
          </div>
        </section>
      </div>
    </div>
  );
}
