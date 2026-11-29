/**
 * shuffle's own part of the whitelabel setup script: the one file in scripts/whitelabel that
 * differs per site (lib.mjs, steps.mjs and worker.mjs are the same on every site).
 *
 * The player app is the Vite build in frontend/, served by the web server from frontend/dist.
 */
export const SITE = {
  key: 'shuffle',
  frontend: {
    kind: 'static',
    installDir: 'frontend',
    buildDir: 'frontend',
    dist: 'frontend/dist',
    envFile: 'frontend/.env.local',
    // VITE_API_BASE: the gateway + /api/v1; the sockets take its origin with the gateway's /ws paths.
    env: ({ api }) => ({ VITE_API_BASE: `${api}/api/v1` }),
    // The stream / scorecard vendors are shared: the same hosts as the parent's player site.
    sharedEnv: ['VITE_SPORTS_STREAM_BASE', 'VITE_SCORECARD_BASE', 'VITE_SCORE_SOCKET_URL'],
  },
  /* Shuffle's own words, swapped before the build: the brand as a whole, capitalised word
     (identifiers and class names like Shuffle_root are untouched) and its domain. */
  rebrand: {
    dirs: ['frontend/src', 'frontend/index.html'],
    files: /\.(jsx?|html)$/,
    rules: [
      [/\bshuffle\.com\b/gi, 'domain'],
      [/\bShuffle\b/g, 'name'],
      [/\bSHUFFLE\b/g, 'name'],
    ],
  },
};
