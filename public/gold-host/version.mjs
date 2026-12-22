/**
 * GOLD FLOW host on GOLD-SERVER: one version for every file in public/gold-host (host-agent.ps1 $Version and the site's
 * GOLD_HOST_VERSION say the same; scripts/gold-host/host.test.mjs checks). A module exits with 3 when the site's differs, and the
 * agent replaces the whole folder.
 */
export const VERSION = "1.3.1";
