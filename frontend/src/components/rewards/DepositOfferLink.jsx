import { formatAmount } from "../../lib/adapters";
import { offerState, offerSteps, useDepositOffer } from "../../lib/depositOffer";
import { navigate } from "../../lib/router";
import { useSession } from "../../lib/sessionContext";

/**
 * One line naming the running deposit bonus, linked to `/deposit-offer`; nothing while none runs.
 * `eligibleOnly` (the deposit tab) also hides it from a player who cannot get it now.
 */
export default function DepositOfferLink({ eligibleOnly = false, onOpen }) {
  const { signedIn } = useSession();
  const { offer } = useDepositOffer();
  if (!offer) return null;
  const state = offerState(offer, signedIn);
  if (eligibleOnly && state !== "eligible") return null;

  const steps = offerSteps(offer);
  const monthly = offer.program.mode === "monthly";
  const next = steps[offer.program.usedThisMonth ?? 0];
  const best = Math.max(...steps.map((s) => Number(s.percent)));
  const text = monthly && state === "eligible"
    ? `${Number(next.percent)}% bonus on your next deposit from ${formatAmount(next.minDeposit)} ${offer.currency}`
    : monthly
      ? `Up to ${best}% bonus on your deposits every month`
      : `Up to ${best}% bonus on your first deposit`;

  return (
    <div className="MiniList_root">
      <div className="MiniList_row">
        <span>{text}</span>
        <button
          type="button"
          className="ButtonVariants_root ButtonVariants_buttonHeightSmall ButtonVariants_secondary"
          onClick={onOpen ?? (() => navigate("/deposit-offer"))}
        >
          <span className="ButtonVariants_buttonContent">View Offer</span>
        </button>
      </div>
    </div>
  );
}
