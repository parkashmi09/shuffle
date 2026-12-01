const TYPES = [
  ["slots", "Slots", (on) => on("casino") && on("slotsgames")],
  ["originals", "Originals", (on) => on("casino") && on("originals")],
  ["live", "Live casino", (on) => on("casino") && on("livegames")],
  ["sports", "Sports", (on) => on("sports")],
];

/** What of `GET /user/bonus-balance/contribution` to show: rows of a switched-off product are left out. */
export function contributionView(table, on) {
  const casino = on("casino");
  return {
    types: TYPES.filter(([, , open]) => open(on)).map(([key, label]) => ({ key, label, percent: table.types?.[key] ?? 100 })),
    games: casino ? (table.games ?? []).filter((g) => g.provider && (g.provider !== "Originals" || on("originals"))) : [],
    providers: casino ? table.providers ?? [] : [],
    minSportsOdds: on("sports") ? table.minSportsOdds : null,
  };
}

/** The game page opens a catalogue (gis) uuid; an Original or js game's ref is another id, so it stays text. */
export const contributionHref = (game) =>
  game.provider !== "Originals" && /^([0-9a-f]{40}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(game.ref) ? `/casino/games/${game.ref}` : null;

if (import.meta.env?.DEV) {
  const table = { types: { slots: 0 }, games: [{ ref: "mine", provider: "Originals" }, { ref: "x", provider: "A" }], providers: [{ name: "a" }], minSportsOdds: 1.5 };
  const all = contributionView(table, () => true);
  console.assert(all.types.length === 4 && all.types[0].percent === 0 && all.types[3].percent === 100 && all.games.length === 2, "contribution: all on");
  const noOriginals = contributionView(table, (k) => k !== "originals");
  console.assert(noOriginals.games.length === 1 && noOriginals.types.every((t) => t.key !== "originals"), "contribution: originals off");
  const sportsOnly = contributionView(table, (k) => k === "sports");
  console.assert(sportsOnly.types.length === 1 && !sportsOnly.games.length && !sportsOnly.providers.length && sportsOnly.minSportsOdds === 1.5, "contribution: casino off");
  console.assert(contributionView(table, (k) => k !== "sports").minSportsOdds === null, "contribution: sports off");
  console.assert(contributionHref({ ref: "a".repeat(40) }) && !contributionHref({ ref: "mine", provider: "Originals" }) && !contributionHref({ ref: "a".repeat(32) }), "contribution: game links");
}
