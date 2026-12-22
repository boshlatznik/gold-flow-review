/**
 * GOLD FLOW Server releases, the site's side (docs/specs/gold-flow-server.md §7). No DB, no node:crypto: the rules the endpoint and
 * the tests share. The release public key is the only trust anchor: the site records a release only when its manifest is signed by it.
 *
 * RELEASE_PUBLIC_KEYS are the keys of gold-flow-server/release/release-key.pub (a test holds them equal): one, or two while the key is
 * rotated. Empty until the owner creates the key (gold-flow-server/release/KEY.md): until then POST /api/server/releases refuses every release.
 */
export const RELEASE_PUBLIC_KEYS: readonly string[] = ["PaxmP2YGR9GDa2qbjF8CKvovqoarE96eMHuobz95V9Q="];

export const RELEASE_STORE_HOST = /\.public\.blob\.vercel-storage\.com$/i;
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
export const URGENCY_REASONS = ["security", "printing-broken", "sync-broken"] as const;

export type ManifestFields = { version: string; urgency: "normal" | "critical"; urgencyReason: string; keyId: string };

/** the manifest's fields when they are sound (the signature is checked by the caller), else a reason */
export function checkManifestFields(text: string, expectKeyId: string): ManifestFields | { error: string } {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { error: "not json" };
  }
  if (!m || m.format !== 1 || m.product !== "gold-flow-server") return { error: "not a GOLD FLOW Server manifest" };
  const version = String(m.version ?? "");
  const urgency = String(m.urgency ?? "");
  const urgencyReason = String(m.urgencyReason ?? "");
  if (!VERSION_RE.test(version)) return { error: "version" };
  if (urgency !== "normal" && urgency !== "critical") return { error: "urgency" };
  if (urgency === "critical" && !(URGENCY_REASONS as readonly string[]).includes(urgencyReason)) return { error: "urgency reason" };
  if (urgency === "normal" && urgencyReason) return { error: "urgency reason" };
  if (m.keyId !== expectKeyId) return { error: "key id" };
  if (!Array.isArray(m.files) || !m.files.length) return { error: "files" };
  return { version, urgency, urgencyReason, keyId: expectKeyId };
}

/** the manifest's URL must be the release store's server-releases/<version>/manifest.json, over https */
export function checkManifestUrl(url: unknown, version: string): boolean {
  if (typeof url !== "string" || url.length > 500) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && RELEASE_STORE_HOST.test(u.hostname) && !u.search && !u.username && u.pathname === `/server-releases/${version}/manifest.json`;
  } catch {
    return false;
  }
}

/**
 * The installer next to a release (the owner 2.12.2026: "שים את התוכנה להורדה שתהיה באתר, בכניסה לאתר, במקום שניתן לראות"). server-release.yml
 * puts the Windows package and the public half of the certificate that signed it beside the release's manifest, in the same store:
 * server-releases/<version>/GoldFlowServer.msix and .cer. Nothing here is trusted for updates (the manifest's signature is): this is
 * only where the home screen's download card points, and only for a manifest URL the site would record.
 */
/** what the home screen's download card shows; null = nothing to download yet */
export type ServerDownload = {
  version: string;
  msixUrl: string;
  cerUrl: string;
  /** the install without MSIX (Windows Server 2019 / Windows 10 before 2004; the owner 13.12.2026, MAIN SERVER 0x80073CFD); null = this release has none */
  classicUrl: string | null;
} | null;

export const INSTALLER_MSIX = "GoldFlowServer.msix";
export const INSTALLER_CER = "GoldFlowServer.cer";
export const INSTALLER_CLASSIC = "GoldFlowServer-classic.zip";

export function installerUrls(manifestUrl: unknown, version: string): { msix: string; cer: string; classic: string } | null {
  if (!checkManifestUrl(manifestUrl, version)) return null;
  const base = String(manifestUrl).slice(0, -"manifest.json".length);
  return { msix: base + INSTALLER_MSIX, cer: base + INSTALLER_CER, classic: base + INSTALLER_CLASSIC };
}

/** The one line an administrator pastes into PowerShell (run as administrator) to trust the certificate on that computer only. */
export const TRUST_COMMAND = `Import-Certificate -FilePath "$env:USERPROFILE\\Downloads\\${INSTALLER_CER}" -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople`;

/**
 * Installing the package without App Installer (the owner 13.12.2026 on GOLD SERVER: "Windows can't open this type of file (.msix)"; Windows
 * Server and trimmed Windows have no App Installer, so a double click does nothing). The same package, from PowerShell as administrator,
 * after TRUST_COMMAND.
 */
export const INSTALL_COMMAND = `Add-AppxPackage -Path "$env:USERPROFILE\\Downloads\\${INSTALLER_MSIX}"`;

/**
 * The main way to install (the owner 13.12.2026: "הקובץ לא נפתח, אין הוראות"): one block, pasted once into PowerShell as administrator. It
 * trusts the certificate and installs the package, on every Windows, Windows Server included. A double click is not the path.
 */
export const SETUP_COMMAND = `${TRUST_COMMAND}\n${INSTALL_COMMAND}`;

/** How to read the downloaded package's SHA-256 (the install guide, docs/specs/gold-flow-server.md §8): compare it with the value sent with the version. */
export const HASH_COMMAND = `Get-FileHash "$env:USERPROFILE\\Downloads\\${INSTALLER_MSIX}" -Algorithm SHA256`;

/**
 * Windows Server 2019 (and Windows 10 before 2004) can't take the MSIX package: a packaged service needs 19041 (the owner 13.12.2026, MAIN
 * SERVER, 0x80073CFD). The two lines an administrator pastes into PowerShell after downloading GoldFlowServer-classic.zip: unzip, then
 * run its install.ps1 (a classic Windows service, the same files and layout as the package).
 */
export const CLASSIC_COMMAND = `Expand-Archive "$env:USERPROFILE\\Downloads\\${INSTALLER_CLASSIC}" "$env:TEMP\\GoldFlowServer" -Force
powershell -ExecutionPolicy Bypass -File "$env:TEMP\\GoldFlowServer\\install.ps1"`;
