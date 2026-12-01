import { useState } from "react";
import { SYMBOL } from "../../lib/adapters";
import { contributionHref, contributionView } from "../../lib/bonusContribution";
import { bonusBalance } from "../../lib/endpoints";
import { useGate } from "../../lib/gates";
import { navigate } from "../../lib/router";
import { useSession } from "../../lib/sessionContext";
import { useApi } from "../../lib/useResource";

const SHOWN = 12;

function Row({ label, percent }) {
  return (
    <div className="MiniList_row">
      <span>{label}</span>
      <span>{Number(percent)}%</span>
    </div>
  );
}

function GameLabel({ game }) {
  const href = contributionHref(game);
  const body = (
    <>
      {game.image && <img alt="" className="BonusContribution_image" height="32" loading="lazy" src={game.image} width="32" />}
      <span>{game.name}</span>
      {game.provider && <span className="MiniList_meta">{game.provider}</span>}
    </>
  );
  if (!href) return <span className="BonusContribution_game">{body}</span>;
  return <a className="BonusContribution_game" href={href} onClick={(e) => { e.preventDefault(); navigate(href); }}>{body}</a>;
}

/**
 * How much of a bet on each game, provider and type counts toward unlocking a locked bonus —
 * `GET /user/bonus-balance/contribution` (public). Shown while Bonus is on; nothing on a failed read.
 */
export default function BonusContribution() {
  const on = useGate();
  const { displayCurrency } = useSession();
  const [all, setAll] = useState(false);
  const { data } = useApi("bonus:contribution", () => bonusBalance.contribution(), { enabled: on.ready && on("bonus") });
  if (!data) return null;

  const { types, games, providers, minSportsOdds } = contributionView(data, on);
  const money = (n) => (SYMBOL[displayCurrency] ? `${SYMBOL[displayCurrency]}${n}` : `${n} ${displayCurrency}`);

  return (
    <div className="VipOverviewSectionWrapper_root">
      <div className="VipRewardsCarousel_headingWrapper">
        <img src="/icons/rewards.svg" height="24" width="24" alt="" className="VipRewardsCarousel_headingIcon" />
        <span className="VipSectionTitle_root">Wagering Contribution</span>
      </div>
      <p className="VipPageOverview_description">
        Each bet counts toward unlocking your locked bonus at its game&apos;s ratio. At 10%, a {money(100)} bet counts {money(10)}.
      </p>
      <div className="MiniList_grid BonusContribution_grid">
        {games.length > 0 && (
          <div className="MiniList_root">
            <p className="MiniList_heading">Games with their own ratio</p>
            {(all ? games : games.slice(0, SHOWN)).map((g) => (
              <Row key={g.ref} label={<GameLabel game={g} />} percent={g.percent} />
            ))}
            {games.length > SHOWN && (
              <button type="button" className="MiniList_option" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {all ? "Show less" : `Show all ${games.length}`}
              </button>
            )}
          </div>
        )}
        {types.length > 0 && (
          <div className="MiniList_root">
            <p className="MiniList_heading">{games.length ? "Every other game" : "By game type"}</p>
            {types.map((t) => <Row key={t.key} label={t.label} percent={t.percent} />)}
            {minSportsOdds != null && <span>Sports bets under odds {minSportsOdds} do not count.</span>}
          </div>
        )}
        {providers.length > 0 && (
          <div className="MiniList_root">
            <p className="MiniList_heading">Providers with their own ratio</p>
            {providers.map((p) => <Row key={p.name} label={<span className="BonusContribution_provider">{p.name}</span>} percent={p.percent} />)}
          </div>
        )}
      </div>
    </div>
  );
}
