import { API_ORIGIN, get } from "./api";

/**
 * The notification sound, as in hash (services/chime.js): the site admin's (Push → Prompt &
 * settings → soundUrl) when one is set, else this build's /sounds/notify.mp3. A second play
 * inside GAP_MS is dropped (two sockets, a replay).
 */
const GAP_MS = 3000;

let audio = null;
let lastAt = 0;

function chime() {
  if (audio || typeof window === "undefined") return audio;
  audio = new Audio("/sounds/notify.mp3");
  get("/admin/push/prompt", { auth: false })
    .then((p) => {
      const url = p?.soundUrl;
      if (url) audio.src = url.startsWith("/api/") ? API_ORIGIN + url : url;
    })
    .catch(() => {});
  return audio;
}

/** Load the sound ahead of the first notice. Safe to call repeatedly. */
export const primeChime = () => void chime();

/** Play it once. Browsers block sound until the player has clicked the page; that is silent. */
export function playChime() {
  const a = chime();
  const now = Date.now();
  if (!a || now - lastAt < GAP_MS) return;
  lastAt = now;
  try {
    a.currentTime = 0;
    Promise.resolve(a.play()).catch(() => {});
  } catch {
    /* no audio on this device */
  }
}
