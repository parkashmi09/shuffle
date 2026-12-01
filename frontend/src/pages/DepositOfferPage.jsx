import CasinoHome from "./CasinoHome";
import BonusContribution from "../components/rewards/BonusContribution";
import { formatAmount } from "../lib/adapters";
import { offerState, offerSteps, useDepositOffer } from "../lib/depositOffer";
import { useGate } from "../lib/gates";
import { useSession } from "../lib/sessionContext";

const SECTION = "LayoutContainer_root LayoutContainer_mobile-top-lg1 LayoutContainer_tablet-top-lg2 LayoutContainer_column";

function stateText(state, offer) {
  const used = offer.program.usedThisMonth ?? 0;
  const total = offerSteps(offer).length;
  switch (state) {
    case "guest": return "Sign in to see where you stand.";
    case "claimed": return `You got ${formatAmount(offer.claimed.amount)} ${offer.claimed.currency} on ${new Date(offer.claimed.at).toLocaleDateString()}.`;
    case "cooldown": return `Your next deposit bonus opens on ${new Date(offer.cooldown.until).toLocaleString()}.`;
    case "closed": return "The deposit bonus window on your account has closed.";
    case "used": return `You have used all ${total} deposit bonuses this month. They reset on the 1st at 00:00 UTC.`;
    case "eligible": return offer.program.mode === "monthly" ? `Deposit bonus ${used + 1} of ${total} is next.` : "Your first deposit qualifies for this bonus.";
    default: return "Your account does not qualify for this bonus.";
  }
}

function termsOf(offer) {
  const gradual = offer.program.unlockMode === "gradual";
  const locked = offer.wageringLock && (gradual || Number(offer.wagerMultiplier) > 0);
  return [
    offer.program.mode === "monthly"
      ? "One bonus per deposit, in the order above. The count resets on the 1st of each month at 00:00 UTC."
      : "The bonus is paid once, on your first deposit.",
    "The bonus is added automatically when the deposit is credited.",
    locked && gradual && "The bonus is locked in your bonus balance. Every bet unlocks part of it, and you claim what is unlocked.",
    locked && !gradual && `The bonus is locked in your bonus balance until you wager it ${Number(offer.wagerMultiplier)} times.`,
    locked && Number(offer.expiryDays) > 0 && `A bonus not unlocked within ${Number(offer.expiryDays)} days expires.`,
  ].filter(Boolean);
}

/**
 * `/deposit-offer` — the deposit bonus the admin runs (`GET /user/bonus/first-deposit`): the first deposit's
 * tiers or the month's deposits, the caller's standing and the terms. The lobby while none runs.
 */
export default function DepositOfferPage() {
  const on = useGate();
  const { signedIn } = useSession();
  const { offer, loading, error } = useDepositOffer();

  if (loading || error) {
    return (
      <section className={SECTION}>
        <h1 className="Heading_root Heading_h1 PromotionList_heading">Deposit Bonus</h1>
        {loading
          ? <p className="BlogLists_notFound">Loading…</p>
          : <p className="BlogLists_notFound" role="alert">{error.message || "Could not load the deposit bonus."}</p>}
      </section>
    );
  }
  if (!offer) return <CasinoHome />;

  const monthly = offer.program.mode === "monthly";
  const state = offerState(offer, signedIn);
  const used = offer.program.usedThisMonth ?? 0;
  const money = (v) => `${formatAmount(v)} ${offer.currency}`;

  return (
    <section className={SECTION}>
      <h1 className="Heading_root Heading_h1 PromotionList_heading">Deposit Bonus</h1>
      <div className="RewardStack_root">
        <div className="MiniList_root">
          <div className="MiniList_row">
            <span>{stateText(state, offer)}</span>
            {state === "guest" && (
              <button
                type="button"
                className="ButtonVariants_root ButtonVariants_buttonHeightMedium ButtonVariants_primary"
                onClick={() => window.dispatchEvent(new CustomEvent("shuffle:auth", { detail: "login" }))}
              >
                <span className="ButtonVariants_buttonContent">Sign in</span>
              </button>
            )}
            {state === "eligible" && on("deposit") && (
              <button
                type="button"
                className="ButtonVariants_root ButtonVariants_buttonHeightMedium ButtonVariants_primary"
                onClick={() => window.dispatchEvent(new CustomEvent("shuffle:wallet"))}
              >
                <span className="ButtonVariants_buttonContent">Deposit</span>
              </button>
            )}
          </div>
        </div>

        <div className="MiniList_grid">
          {offerSteps(offer).map((step, i) => (
            <div key={i} className="MiniList_root">
              {monthly && <span className="MiniList_meta">Deposit {i + 1}</span>}
              <p className="Heading_root Heading_h2">{Number(step.percent)}%</p>
              <span>From {money(step.minDeposit)}</span>
              <span>{Number(step.maxBonus) > 0 ? `Up to ${money(step.maxBonus)}` : "No maximum"}</span>
              {monthly && signedIn && i < used && <span className="MiniList_meta">Used</span>}
            </div>
          ))}
        </div>

        <div className="MiniList_root">
          <h2 className="MiniList_heading">Terms</h2>
          {termsOf(offer).map((line) => <span key={line}>{line}</span>)}
        </div>

        <BonusContribution />
      </div>
    </section>
  );
}
