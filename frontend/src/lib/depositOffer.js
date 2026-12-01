import { bonus } from "./endpoints";
import { useGate } from "./gates";
import { useSession } from "./sessionContext";
import { useApi } from "./useResource";

/** The running deposit bonus's steps: the month's schedule, or the first deposit's tiers. */
export const offerSteps = (offer) => (offer?.program?.mode === "monthly" ? offer.program.schedule : offer?.tiers) ?? [];

/** Where this player stands: guest | claimed | used | cooldown | closed | eligible | ineligible. */
export function offerState(offer, signedIn) {
  if (!signedIn) return "guest";
  if (offer.claimed) return "claimed";
  if (offer.program.mode === "monthly" && (offer.program.usedThisMonth ?? 0) >= offerSteps(offer).length) return "used";
  if (offer.cooldown) return offer.cooldown.reason === "WINDOW_CLOSED" ? "closed" : "cooldown";
  return offer.eligible ? "eligible" : "ineligible";
}

/** `GET /user/bonus/first-deposit`, asked for only while Bonus is on. `offer` is null when no deposit bonus runs. */
export function useDepositOffer() {
  const on = useGate();
  const { user, restoring } = useSession();
  const { data, error } = useApi(`deposit-offer:${user?.id ?? ""}`, () => bonus.depositOffer(), { enabled: !restoring && on.ready && on("bonus") });
  return { offer: data?.enabled && offerSteps(data).length ? data : null, loading: !data && !error, error };
}

if (import.meta.env?.DEV) {
  const first = { program: { mode: "first", schedule: [] }, tiers: [{ percent: 100 }], claimed: null, cooldown: null, eligible: true };
  const monthly = { ...first, program: { mode: "monthly", schedule: [{ percent: 50 }], usedThisMonth: 1 }, eligible: false };
  console.assert(offerState(first, false) === "guest" && offerState(first, true) === "eligible", "deposit offer: open");
  console.assert(offerState({ ...first, claimed: {}, eligible: false }, true) === "claimed" && offerState(monthly, true) === "used", "deposit offer: spent");
  console.assert(offerState({ ...first, cooldown: { reason: "COOLDOWN" } }, true) === "cooldown" && offerState({ ...first, cooldown: { reason: "WINDOW_CLOSED" } }, true) === "closed", "deposit offer: paused");
}
