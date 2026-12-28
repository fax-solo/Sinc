/**
 * App-wide configuration.
 *
 * The local build talks directly to third-party providers (iTunes, Deezer,
 * LRCLIB, the on-device yt-dlp binary, Internet Archive...). Music never goes
 * through our own servers; those only keep accounts, shared playlists and installs. Optional provider API keys are left empty by default.
 */
export const config = {
  // Release distribution: Sinc is sideloaded from the public GitHub repo. The
  // app checks the latest GitHub release for a newer APK.
  githubRepo: 'fax-solo/Sinc',
  githubReleasePageUrl: 'https://github.com/fax-solo/Sinc/releases/latest',
  // Optional: unset keys disable those direct download sources.
  jamendoClientId: '',
  fmaApiKey: '',
  // Optional catalog/video keys. Read-only Audius works without a key.
  audiusApiKey: '',
  youtubeApiKey: '',
  // Optional first-party Canvas lookup. Empty = no online Canvas catalog;
  // Canvas then comes only from the authorized local registry.
  canvasLookupUrl: '',
  // Last.fm artist metadata (free API key, read-only public endpoints).
  // The shared secret is deliberately NOT stored: it is only for signed /
  // authenticated flows (e.g. scrobbling) and must never ship in the client.
  lastFmApiKey: 'b44525f3072e366e99ffd2f03e3a3c6f',
  // Zero-cost install diagnostics and blocklist. Empty = feature disabled.
  // Point this at the deployed telemetry Worker, e.g.
  // 'https://sinc-telemetry.<account>.workers.dev'.
  telemetryEndpoint: 'https://sinc-telemetry.faxsolo2214.workers.dev',
  // The dashboard an admin sees in the app. Same Worker as the install data.
  adminEndpoint: 'https://sinc-telemetry.faxsolo2214.workers.dev/admin',
  // Accounts and shared playlists (infra/links). Empty = both are off.
  onlineEndpoint: 'https://sinc.faxsolo2214.workers.dev/api',
} as const;
