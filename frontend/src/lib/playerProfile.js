/** The race boards mask a player who hides their name as `****` or `Hidden`; such a player is never opened from a list. */
export const isHiddenName = (name) => !name || name === "****" || name === "Hidden";

/** Opens another player's public profile (the dialog lives in AppShell). */
export const openProfile = (userId) => window.dispatchEvent(new CustomEvent("shuffle:profile", { detail: String(userId) }));

if (import.meta.env?.DEV) {
  console.assert(isHiddenName(null) && isHiddenName("****") && isHiddenName("Hidden") && !isHiddenName("player1"), "hidden player names");
}
