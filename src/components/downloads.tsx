/**
 * הורדות (הבעלים 2.12.2026: "שים את התוכנה להורדה שתהיה באתר, בכניסה לאתר, במקום שניתן לראות"; "כל ההורדות במקום אחד").
 * DownloadsTile — הכרטיס במסך הבית וב«היום», לבעלים ולאדמיניסטרציה. DownloadsPage — /downloads: GOLD FLOW Server, אפליקציית
 * הנהג ואפליקציית הטאבלט, לכל אחת גרסה, "מה חדש", קישור ו־QR. החיבור עצמו (קוד המשאית, שיוך הטאבלט, קוד השרת) נשאר במסכים
 * שלו בניהול; כאן רק קישור אליהם.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Download, Server, Smartphone, Tablet } from "lucide-react";
import { LaunchTile, useProfile } from "@/components/mes-ui";
import { getDownloads, type Downloads } from "@/lib/mes/api";
import { DRIVER_SITE, WHATS_NEW, newsMatches, type DownloadApp } from "@/lib/mes/rules/downloads";
import { CLASSIC_COMMAND, INSTALLER_CLASSIC, INSTALLER_MSIX, SETUP_COMMAND } from "@/lib/mes/rules/gold-server-release";
import { installLine } from "@/lib/mes/rules/server-install-script";
import { canOpen, canTab } from "@/lib/mes/rules/roles";
import { setupGuideHref } from "@/lib/mes/rules/learn";
import { readRelease, RELEASE_URL, type TabletRelease } from "@/lib/mes/rules/tablet";
import { InstallGuide } from "@/components/install-guide";
import { useT, type MessageKey } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";

export function DownloadsTile() {
  const { t } = useT();
  return <LaunchTile to="/downloads" label={t("dls.tile")} hint={t("dls.tileHint")} icon={<Download className="size-6" />} />;
}

/** QR של כתובת, נבנה בדפדפן (כמו קוד החיבור של המשאית) */
function Qr({ url, label }: { url: string; label: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    void import("qrcode")
      .then((q) => q.default.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }))
      .then((x) => live && setSvg(x))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [url]);
  return <div className="size-40 shrink-0 rounded-lg border border-line bg-white p-2" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}

function WhatsNew({ app, live }: { app: DownloadApp; live: string | null }) {
  const { t } = useT();
  const news = WHATS_NEW[app];
  return (
    <details className="text-sm" data-testid={`news-${app}`}>
      <summary className="cursor-pointer font-semibold">{newsMatches(app, live) ? t("dls.whatsNew") : t("dls.whatsNewOf", { version: news.version })}</summary>
      <ul className="mt-1 grid list-disc gap-1 ps-5">
        {news.keys.map((k) => (
          <li key={k}>{t(k as MessageKey)}</li>
        ))}
      </ul>
    </details>
  );
}

function Entry({ id, icon, title, version, what, children }: { id: DownloadApp; icon: ReactNode; title: string; version: string | null | undefined; what: string; children: ReactNode }) {
  const { t } = useT();
  return (
    <section className="grid min-w-0 gap-3 rounded-lg border border-line bg-card p-3" aria-label={title} data-testid={`download-${id}`}>
      <div className="flex flex-wrap items-center gap-2">
        {icon}
        <h2 className="text-lg font-bold">{title}</h2>
        {/* גובה קבוע: הגרסה מגיעה אחרי הציור ולא מזיזה את השורה */}
        <span className="min-h-6 text-sm font-semibold tabular-nums text-muted" dir="auto">
          {version === undefined ? "" : version ? t("dls.version", { version }) : t("dls.versionUnknown")}
        </span>
      </div>
      <p className="text-sm text-muted">{what}</p>
      {children}
      <WhatsNew app={id} live={version ?? null} />
    </section>
  );
}

const PRIMARY = "inline-flex h-11 items-center rounded-lg border border-action bg-action px-4 font-semibold text-white";
const SECONDARY = "inline-flex h-11 items-center rounded-lg border border-line bg-card px-4 font-semibold text-action-ink";

function ServerEntry({ data }: { data: Downloads | null | undefined }) {
  const { t } = useT();
  const [copied, setCopied] = useState<string | null>(null);
  // the one line holds this site's own address (a customer's site installs from itself), known only in the browser
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const dl = data === undefined ? undefined : (data?.server ?? null);
  const line = origin ? installLine(origin) : "";
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(null), 2500);
    } catch {
      setCopied(null);
    }
  }
  const Code = ({ text, testId }: { text: string; testId: string }) => (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <code className="block w-full min-w-0 whitespace-pre-wrap break-all rounded border border-line bg-paper px-2 py-1 text-start text-xs" dir="ltr" data-testid={testId}>
        {text}
      </code>
      <button type="button" className="min-h-11 rounded-md border border-line bg-card px-3 text-xs font-semibold" onClick={() => void copy(text)} data-testid={`${testId}-copy`}>
        {copied === text ? t("srvdl.copied") : t("srvdl.copy")}
      </button>
    </div>
  );
  return (
    <Entry id="server" icon={<Server className="size-6 shrink-0 text-action-ink" aria-hidden />} title={t("srvdl.title")} version={dl === undefined ? undefined : (dl?.version ?? null)} what={t("srvdl.what")}>
      <span className="justify-self-start rounded-full border border-line px-2 py-0.5 text-xs font-semibold text-muted">{t("srvdl.store")}</span>
      {dl === null ? (
        <p className="text-sm font-semibold" role="status" data-testid="server-download-none">
          {t("srvdl.none")}
        </p>
      ) : null}
      {/* one line for every Windows (the owner 14.12): it picks the package or the Windows service by itself */}
      <ol className="grid list-decimal gap-2 ps-5 text-sm">
        <li>{t("srvdl.one.step1")}</li>
        <li className="grid gap-1">
          <span>{t("srvdl.one.step2")}</span>
          {line ? <Code text={line} testId="server-install-line" /> : null}
        </li>
        <li>
          {t("srvdl.step3")}{" "}
          <Link to={"/manage" as never} search={{ tab: "servers" } as never} className="font-semibold text-action-ink">
            {t("srvdl.toServers")}
          </Link>
        </li>
      </ol>
      {dl ? (
        <details className="rounded-lg border border-line bg-paper px-3 py-2 text-sm" data-testid="server-manual">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t("srvdl.manual")}</summary>
          <div className="grid gap-2 pb-2">
            <div className="flex flex-wrap items-center gap-2" data-testid="server-download-actions">
              <a className={PRIMARY} href={dl.msixUrl} download={INSTALLER_MSIX} data-testid="server-download-msix">
                {t("srvdl.download")}
              </a>
              <a className={SECONDARY} href={dl.cerUrl} download data-testid="server-download-cer">
                {t("srvdl.cert")}
              </a>
            </div>
            <span>{t("srvdl.step2")}</span>
            <Code text={SETUP_COMMAND} testId="server-setup-command" />
            {dl.classicUrl ? (
              <>
                <b>{t("srvdl.w19.title")}</b>
                <span>{t("srvdl.w19.body")}</span>
                <a className={SECONDARY + " justify-self-start"} href={dl.classicUrl} download={INSTALLER_CLASSIC} data-testid="server-download-classic">
                  {t("srvdl.w19.download")}
                </a>
                <Code text={CLASSIC_COMMAND} testId="server-classic-command" />
              </>
            ) : null}
          </div>
        </details>
      ) : null}
      <InstallGuide app="server" />
      <p className="text-xs text-muted">{t("srvdl.signNote")}</p>
    </Entry>
  );
}

function DriverEntry({ data }: { data: Downloads | null | undefined }) {
  const { t } = useT();
  const profile = useProfile();
  return (
    <Entry id="driver" icon={<Smartphone className="size-6 shrink-0 text-action-ink" aria-hidden />} title={t("dls.driver.title")} version={data === undefined ? undefined : (data?.driverVersion ?? null)} what={t("dls.driver.what")}>
      <div className="flex flex-wrap items-start gap-4">
        <Qr url={DRIVER_SITE} label={t("dls.scan")} />
        <div className="grid min-w-0 flex-1 gap-2">
          <a className={`${PRIMARY} justify-self-start`} href={DRIVER_SITE} target="_blank" rel="noopener noreferrer" data-testid="driver-link">
            {t("dls.open")}
          </a>
          <bdi className="text-xs text-muted" dir="ltr">
            {DRIVER_SITE}
          </bdi>
          <h3 className="text-sm font-bold">{t("dls.android")}</h3>
          <ol className="grid list-decimal gap-1 ps-5 text-sm">
            <li>{t("dls.driver.a1")}</li>
            <li>{t("dls.driver.a2")}</li>
            <li>
              {t("dls.driver.a3")}{" "}
              {canOpen(profile, "/dispatch") ? (
                <Link to={"/dispatch" as never} search={{ view: "settings" } as never} className="font-semibold text-action-ink">
                  {t("dls.driver.toTrucks")}
                </Link>
              ) : null}
            </li>
          </ol>
          <h3 className="text-sm font-bold">{t("dls.iphone")}</h3>
          <p className="text-sm">{t("dls.driver.noIphone")}</p>
          <InstallGuide app="driver" />
        </div>
      </div>
    </Entry>
  );
}

function TabletEntry() {
  const { t } = useT();
  const profile = useProfile();
  // undefined = נטען; null = אין גרסה חתומה באתר
  const [release, setRelease] = useState<TabletRelease | null | undefined>(undefined);
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    let live = true;
    void fetch(RELEASE_URL, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => live && setRelease(readRelease(v)))
      .catch(() => live && setRelease(null));
    return () => {
      live = false;
    };
  }, []);
  const apk = release && origin ? new URL(release.url, origin).toString() : "";
  return (
    <Entry id="tablet" icon={<Tablet className="size-6 shrink-0 text-action-ink" aria-hidden />} title={t("dls.tablet.title")} version={release === undefined ? undefined : (release?.versionName ?? null)} what={t("dls.tablet.what")}>
      {release === null ? (
        <p className="text-sm font-semibold" role="status">
          {t("dls.tablet.none")}
        </p>
      ) : (
        <div className="flex flex-wrap items-start gap-4">
          {apk ? <Qr url={apk} label={t("dls.scan")} /> : <div className="size-40 shrink-0" />}
          <div className="grid min-w-0 flex-1 gap-2">
            {release ? (
              <a className={`${PRIMARY} justify-self-start`} href={release.url} download={`gold-flow-tablet-${release.versionName}.apk`} data-testid="tablet-link">
                {t("tablet.install")}
              </a>
            ) : null}
            <h3 className="text-sm font-bold">{t("dls.android")}</h3>
            <ol className="grid list-decimal gap-1 ps-5 text-sm">
              <li>{t("tablet.step1")}</li>
              <li>{t("tablet.step2")}</li>
              <li>{t("tablet.step3")}</li>
              <li>
                {t("dls.tablet.pair")}{" "}
                {canTab(profile, "tablets") ? (
                  <Link to={"/manage" as never} search={{ tab: "tablets" } as never} className="font-semibold text-action-ink">
                    {t("dls.tablet.toTablets")}
                  </Link>
                ) : null}
              </li>
            </ol>
            <h3 className="text-sm font-bold">{t("dls.ipad")}</h3>
            <p className="text-sm">{t("dls.tablet.noIpad")}</p>
            <InstallGuide app="tablet" />
          </div>
        </div>
      )}
    </Entry>
  );
}

export function DownloadsPage() {
  const { t, lang } = useT();
  // undefined = נטען; null = השרת לא ענה (כל כרטיס אומר מה לא ידוע)
  const [data, setData] = useState<Downloads | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void safeCall(() => getDownloads(), { label: "getDownloads" }).then((res) => {
      if (live) setData(res.ok ? res.data : null);
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-4xl gap-4 p-3">
      <p className="text-sm text-muted">{t("dls.hint")}</p>
      {/* מדריך הקמת המפעל (הבעלים 16.12.2026): ההתקנה, האפליקציות והשבוע הראשון, בשפת המסך (עברית / אנגלית) */}
      <a href={setupGuideHref(0, lang)} target="_blank" rel="noopener" data-testid="setup-guide" className="w-fit text-sm font-semibold text-action-ink underline">
        {t("dls.guide")}
      </a>
      <ServerEntry data={data} />
      <DriverEntry data={data} />
      <TabletEntry />
      <p className="text-xs text-muted">{t("dls.warnings")}</p>
    </div>
  );
}
