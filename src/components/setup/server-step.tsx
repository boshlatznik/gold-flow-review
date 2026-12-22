/**
 * שלב 5 באשף /start — התקנת GOLD FLOW Server, מומלץ בחום ומוצג ראשון (הבעלים 9.12: "התקנת התוכנה בשרת מחויבת באחד השלבים"; CTO: לא חוסם לקוח
 * אמיתי — אפשר "להמשיך בלי שרת, בינתיים" והצעד מסומן "חסר" ברשימה של הבעלים). שלחו לאיש ה־IT (מייל + קוד ל־24 שעות), עזרת אנטי־וירוס
 * (SHA-256, Defender / ESET), "אין לי הרשאות מנהל", "אין מחשב Windows", ובדיקה כל 20 שניות עם רשימת בדיקות אחרי 5 דקות. אותם חלקים כמו /downloads וניהול ← שרתים: ההורדה (msix + תעודה), בדיקת ה־SHA-256 והאמון בתעודה (HASH_COMMAND,
 * TRUST_COMMAND), המדריך המצויר (InstallGuide), קוד חיבור למפעל הזה (createPairCode, kind plant), והמצב — ירוק כשהשרת אמר hello.
 * התפקידים מסומנים במחשב עצמו (באשף של התוכנה); כאן ההסבר, ומחבר חשבשבת נדרש לייבוא מחשבשבת בשלב 7.
 * אין עדיין גרסה להורדה, או שחיבור השרתים לא מוגדר באתר — נאמר בפשטות, ו"השלמה מאוחר יותר" (serverLater) מאפשר להמשיך.
 * הבעלים 13.12 ("אשף השרת צריך להיות חלק משלבי ההקמה באשף המפעל. הורדה מלינק הסבר הוראות התקנה, בדיקה שהכל תקין"): השלב בנוי כארבעה
 * חלקים ממוספרים — הורדה, התקנה (המדריך המצויר פתוח כאן, לא בתחתית), חיבור, ובדיקה שהכל תקין (rules/server-checks: חיבור, גרסה,
 * שרת ראשי, מודולים, דיסק, מדפסות — מתוך מה שהשרת דיווח ב־hello). הבדיקה לא חוסמת: hello מספיק כדי להמשיך (serverGate).
 * הבעלים 13.12 ("יכיל את כל הצרכים המותקנים של האתר, גם כל מה שלוקאלי"): חלק 5 — כל צורך מקומי של המפעל ירוק / אדום (localNeeds: הדפסה,
 * חשבשבת, אדכנית, שעון כניסה, מקור זמן, גיבוי, וואטסאפ); חלק 6 (כשמודול הנוכחות דולק) — מסכי הכניסה: לכל מכשיר קישור ברשת המקומית
 * לשרת (kioskLink, http://<מחשב>:8788/start/<מכשיר>) והוראות ממוספרות. שום דבר מקומי לא מוגדר ידנית על מחשב אחד.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Server, XCircle } from "lucide-react";
import { InstallGuide } from "@/components/install-guide";
import { useT, type MessageKey } from "@/lib/i18n";
import { reportSupportEvent, sendServerToIT, startPairCode, startServerState, type StartServerView } from "@/lib/mes/api";
import type { StartServerRow } from "@/lib/mes/api/onboarding";
import { SERVER_POLL_SECONDS, serverWait } from "@/lib/mes/rules/onboarding";
import { CLASSIC_COMMAND, HASH_COMMAND, INSTALLER_CLASSIC, INSTALLER_MSIX, SETUP_COMMAND } from "@/lib/mes/rules/gold-server-release";
import { fmtTime } from "@/lib/mes/rules/dates";
import { installLine } from "@/lib/mes/rules/server-install-script";
import { kioskHost, kioskLink, localNeeds, serverChecks, worstLevel, type CheckLevel } from "@/lib/mes/rules/server-checks";
import { SERVER_MODULES } from "@/lib/mes/rules/gold-server";
import { startPolling } from "@/lib/poll";

const PRIMARY = "inline-flex min-h-11 items-center rounded-lg border border-action bg-action px-4 font-semibold text-title";
const SECONDARY = "inline-flex min-h-11 items-center rounded-lg border border-line bg-card px-4 font-semibold text-action-ink";
/** התפקידים שמסמנים במחשב (rules/gold-server SERVER_ROLES): השרת הראשי, הדפסה, ומחבר חשבשבת */
const ROLES = ["main", "print", "erp"] as const;

function Command({ text }: { text: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <code className="block w-full min-w-0 whitespace-pre-wrap break-all rounded border border-line bg-paper px-2 py-1 text-start text-xs" dir="ltr">
        {text}
      </code>
      <button
        type="button"
        className="min-h-11 rounded-md border border-line bg-card px-3 text-xs font-semibold"
        onClick={() =>
          void navigator.clipboard
            .writeText(text)
            .then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2500);
            })
            .catch(() => undefined)
        }
      >
        {copied ? t("srvdl.copied") : t("srvdl.copy")}
      </button>
    </div>
  );
}

/** כותרת של חלק בשלב: מספר עגול ושם */
function Part({ n, title, done, children, testId }: { n: number; title: string; done?: boolean; children: React.ReactNode; testId: string }) {
  return (
    <section className="grid min-w-0 gap-2 rounded-lg border border-line bg-card px-3 py-3" data-testid={testId}>
      <h3 className="flex items-center gap-2 font-bold text-title">
        <span className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full text-sm ${done ? "bg-run text-run-ink" : "border border-action text-action-ink"}`} aria-hidden>
          {done ? <CheckCircle2 className="size-4" /> : n}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

const LEVEL_STYLE: Record<CheckLevel, string> = { ok: "text-run-ink", warn: "text-risk-ink", bad: "text-late-ink", wait: "text-muted" };
function LevelIcon({ level }: { level: CheckLevel }) {
  const cls = `size-5 shrink-0 ${LEVEL_STYLE[level]}`;
  if (level === "ok") return <CheckCircle2 className={cls} aria-hidden />;
  if (level === "warn") return <AlertTriangle className={cls} aria-hidden />;
  if (level === "bad") return <XCircle className={cls} aria-hidden />;
  return <Clock className={cls} aria-hidden />;
}

/** "בדיקה שהכל תקין" של שרת אחד: שורה לכל בדיקה (rules/server-checks) */
function ServerHealth({ server, latest, hasMain, now }: { server: StartServerRow; latest: string; hasMain: boolean; now: Date }) {
  const { t } = useT();
  const checks = serverChecks(server, { now, latest, hasMain });
  const worst = worstLevel(checks);
  return (
    <div className="grid gap-1" data-testid="start-server-health" data-level={worst}>
      <p className="flex items-center gap-2 font-semibold">
        <LevelIcon level={worst} />
        {server.computer || server.name} — {t(`start.chk.sum.${worst}` as MessageKey)}
      </p>
      <ul className="grid gap-1">
        {checks.map((c) => (
          <li key={c.id} className="flex min-h-9 items-start gap-2 rounded-md border border-line bg-paper px-2 py-1 text-sm" data-check={c.id} data-level={c.level}>
            <LevelIcon level={c.level} />
            <span>{t(c.key as MessageKey, c.names ? { ...c.vars, list: c.names.map((k) => t(k as MessageKey)).join(", ") } : c.vars)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** חלק 5: כל צורך מקומי — שורה ירוקה / אדומה מתוך מה שהשרתים דיווחו */
function LocalNeeds({ view, now }: { view: StartServerView | null; now: Date }) {
  const { t } = useT();
  const needs = localNeeds(view?.servers ?? [], { now, known: SERVER_MODULES });
  return (
    <ul className="grid gap-1">
      {needs.map((n) => {
        const vars = n.vars && typeof n.vars.role === "string" ? { ...n.vars, role: t(n.vars.role as MessageKey) } : n.vars;
        return (
          <li key={n.id} className="flex min-h-9 items-start gap-2 rounded-md border border-line bg-paper px-2 py-1 text-sm" data-need={n.id} data-level={n.level}>
            <LevelIcon level={n.level} />
            <span>
              <b>{t(`start.need.name.${n.id}` as MessageKey)}</b> — {t(n.key as MessageKey, vars)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** חלק 6: מסכי הכניסה — לכל מכשיר הקישור ברשת המקומית לשרת, והוראות */
function Entrances({ view, now }: { view: StartServerView; now: Date }) {
  const { t } = useT();
  const host = kioskHost(view.servers, now);
  return (
    <>
      <ul className="grid gap-2">
        {view.entrances.map((d) => {
          const link = kioskLink(host, d.id);
          return (
            <li key={d.id} className="grid gap-1 rounded-md border border-line bg-paper px-2 py-2 text-sm" data-entrance={d.id}>
              <b>{d.name}</b>
              {link ? <Command text={link} /> : <span className="text-muted">{t("start.entr.noHost")}</span>}
            </li>
          );
        })}
      </ul>
      <ol className="list-decimal grid gap-1 ps-5 text-sm">
        {(["s1", "s2", "s3", "s4", "s5"] as const).map((k) => (
          <li key={k}>{t(`start.entr.${k}` as MessageKey)}</li>
        ))}
      </ol>
    </>
  );
}

/**
 * ready — שרת של המפעל אמר hello; installable — יש מה להוריד והחיבור מוגדר.
 * setSkip(later, noPc): "להמשיך בלי שרת, בינתיים" / "אין לי מחשב Windows" — ממשיכים, והצעד מסומן "חסר" במסך הבית.
 */
export function ServerStep({ later, noPc, setSkip, onState, lang }: { later: boolean; noPc: boolean; setSkip: (later: boolean, noPc: boolean) => void; onState: (s: { ready: boolean; installable: boolean }) => void; lang: string }) {
  const { t } = useT();
  const [waited, setWaited] = useState(0);
  const [itTo, setItTo] = useState("");
  const [itSent, setItSent] = useState<{ to: string; expiresAt: string } | null>(null);
  const [itBusy, setItBusy] = useState(false);
  const [view, setView] = useState<StartServerView | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    void startServerState()
      .then((res) => {
        if (!res.ok) return setError(res.error.startsWith("start.err.") ? t(res.error as MessageKey) : res.error);
        setView(res.data);
        onState({ ready: res.data.helloed, installable: Boolean(res.data.download && res.data.configured) });
      })
      .catch(() => setError(t("start.err.failed")));
  }, [t, onState]);
  // עד שהשרת אומר hello — שואלים שוב כל 20 שניות (startPolling: רק כשהלשונית גלויה); אחרי 5 דקות — רשימת בדיקות
  useEffect(() => startPolling(load, SERVER_POLL_SECONDS * 1000), [load]);
  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => setWaited(Math.floor((Date.now() - started) / 1000)), 5_000);
    return () => window.clearInterval(id);
  }, []);
  async function sendIt(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setItBusy(true);
    try {
      const res = await sendServerToIT({ data: { to: itTo.trim(), lang } });
      if (!res.ok) setError(res.error.startsWith("start.err.") ? t(res.error as MessageKey) : res.error);
      else setItSent({ to: itTo.trim(), expiresAt: res.data.expiresAt });
    } catch {
      setError(t("start.err.failed"));
    } finally {
      setItBusy(false);
    }
  }
  async function pair() {
    setError("");
    const res = await startPairCode();
    if (!res.ok) {
      const msg = res.error.startsWith("start.err.") ? t(res.error as MessageKey) : res.error;
      setError(msg);
      // חיבור שנכשל → פנייה לתמיכה (חמורה — מייל מיד לבעל הפלטפורמה; components/support-help.tsx)
      void reportSupportEvent({ data: { kind: "pairing_failed", screen: "/start", step: "5", what: msg } }).catch(() => undefined);
    }
    else setCode(res.data);
  }
  const dl = view?.download ?? null;
  // the one install line holds this site's own address, known only in the browser
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const canInstall = Boolean(view && dl && view.configured);
  const live = view?.servers.find((s) => s.lastHelloAt);
  const wait = serverWait({ helloed: Boolean(live), waitedSeconds: waited });
  const hasMain = Boolean(view?.servers.some((s) => s.lastHelloAt && s.roles.includes("main")));
  const now = view ? new Date(view.now) : new Date();
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex items-center gap-2">
        <Server className="size-6 shrink-0 text-action-ink" aria-hidden />
        <h2 className="font-bold text-title">{t("start.step5")}</h2>
        <span className="rounded-full border border-action px-2 text-xs font-semibold text-action-ink">{t("start.srv.recommended")}</span>
      </div>
      {/* הסבר: מה זה, ומה יקרה בשלב הזה */}
      <div className="grid gap-1 text-sm" data-testid="start-server-about">
        <p className="text-muted">{t("start.srv.why")}</p>
        <p className="font-semibold">{t("start.srv.plan")}</p>
        <p className="text-muted">{t("start.srv.needs")}</p>
      </div>
      {/* המצב: ירוק כשהשרת אמר hello */}
      <div role="status" aria-live="polite" className={`flex min-h-11 flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold ${live ? "border-run bg-sand-soft text-run-ink" : "border-line bg-paper text-muted"}`} data-testid="start-server-status">
        {live ? <CheckCircle2 className="size-5 shrink-0" aria-hidden /> : <span className="size-3 shrink-0 animate-pulse rounded-full bg-muted" aria-hidden />}
        {live ? t("start.srv.connected", { computer: live.computer || live.name }) : view ? t("start.srv.waiting") : t("start.wait")}
        {!live && view ? (
          <button type="button" className="min-h-11 rounded-md border border-line bg-card px-3 text-xs" onClick={load}>
            {t("start.srv.check")}
          </button>
        ) : null}
        {!live && view ? <span className="text-xs font-normal">{t("start.srv.pollNote")}</span> : null}
      </div>
      {view && !canInstall ? <p className="rounded-lg border border-line border-s-4 border-s-setup bg-card px-3 py-2 text-sm font-semibold" data-testid="start-server-none">{!dl ? t("srvdl.none") : t("start.srv.notConfigured")}</p> : null}

      {/* 1. הורדה והתקנה: שורה אחת לכל Windows (הבעלים 14.12), וההורדה הידנית למחשב בלי אינטרנט */}
      <Part n={1} title={t("start.srv.part.download")} done={Boolean(live)} testId="start-server-download">
        <span className="text-sm">{t("srvdl.one.step1")}</span>
        <span className="text-sm">{t("srvdl.one.step2")}</span>
        {origin ? <Command text={installLine(origin)} /> : null}
        {dl ? (
          <details className="rounded-lg border border-line bg-paper px-3 py-2 text-sm" data-testid="start-server-manual">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t("srvdl.manual")}</summary>
            <div className="grid gap-2 pb-2">
              <div className="flex flex-wrap gap-2">
                <a className={PRIMARY} href={dl.msixUrl} download={INSTALLER_MSIX}>
                  {t("srvdl.download")} <span className="ms-1 text-xs font-normal" dir="ltr">{dl.version}</span>
                </a>
                <a className={SECONDARY} href={dl.cerUrl} download>
                  {t("srvdl.cert")}
                </a>
              </div>
              <span>{t("start.srv.sha")}</span>
              <Command text={HASH_COMMAND} />
              <span>{t("srvdl.step2")}</span>
              <Command text={SETUP_COMMAND} />
              {dl.classicUrl ? (
                <div className="grid gap-2" data-testid="start-server-classic">
                  <b>{t("srvdl.w19.title")}</b>
                  <span>{t("srvdl.w19.body")}</span>
                  <a className={SECONDARY + " justify-self-start"} href={dl.classicUrl} download={INSTALLER_CLASSIC}>
                    {t("srvdl.w19.download")}
                  </a>
                  <Command text={CLASSIC_COMMAND} />
                </div>
              ) : null}
            </div>
          </details>
        ) : null}
      </Part>

      {/* 2. אחרי ההתקנה: המדריך המצויר, והתפקידים */}
      <Part n={2} title={t("start.srv.part.install")} done={Boolean(live)} testId="start-server-install">
        <InstallGuide app="server" />
        <span className="text-sm">{t("start.srv.s4")}</span>
        <ul className="grid gap-1 text-sm">
          {ROLES.map((r) => (
            <li key={r} className="rounded-md border border-line bg-paper px-2 py-1">
              <b>{t(`srv.role.${r}` as MessageKey)}</b> — {t(`start.srv.role.${r}` as MessageKey)}
            </li>
          ))}
        </ul>
        <details className="rounded-lg border border-line bg-paper px-3 py-2 text-sm" data-testid="start-av-help">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t("start.srv.av.title")}</summary>
          <div className="grid gap-2 pb-2">
            <p>{t("start.srv.av.sha")}</p>
            <Command text={HASH_COMMAND} />
            <p>{t("start.srv.av.defender")}</p>
            <p>{t("start.srv.av.eset")}</p>
            <p className="text-muted">{t("start.srv.av.other")}</p>
          </div>
        </details>
        <details className="rounded-lg border border-line bg-paper px-3 py-2 text-sm" data-testid="start-admin-help">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">{t("start.srv.admin.title")}</summary>
          <p className="pb-2">{t("start.srv.admin.body")}</p>
        </details>
      </Part>

      {/* 3. חיבור: קוד חיבור למפעל הזה */}
      <Part n={3} title={t("start.srv.part.connect")} done={Boolean(live)} testId="start-server-connect">
        <span className="text-sm">{t("start.srv.s5")}</span>
        {code ? (
          <p className="flex flex-wrap items-center gap-2">
            <bdi dir="ltr" className="rounded-lg border-2 border-dashed border-action px-3 py-2 font-mono text-xl font-bold tracking-widest" data-testid="start-pair-code">
              {code.code}
            </bdi>
            <span className="text-xs text-muted">{t("start.srv.codeValid", { time: fmtTime(code.expiresAt) })}</span>
          </p>
        ) : null}
        <button type="button" className={`${SECONDARY} justify-self-start`} disabled={Boolean(view && !view.configured)} onClick={() => void pair()}>
          {code ? t("start.srv.newCode") : t("start.srv.code")}
        </button>
      </Part>

      {/* 4. בדיקה שהכל תקין: מה שהשרת דיווח */}
      <Part n={4} title={t("start.srv.part.check")} done={Boolean(live)} testId="start-server-checks">
        {live ? (
          <>
            {view!.servers
              .filter((s) => s.lastHelloAt)
              .map((s) => (
                <ServerHealth key={s.id} server={s} latest={dl?.version ?? ""} hasMain={hasMain} now={now} />
              ))}
            <p className="text-xs text-muted">{t("start.chk.note")}</p>
          </>
        ) : (
          <p className="text-sm text-muted">{t("start.chk.before")}</p>
        )}
        {wait === "trouble" ? (
          <div className="grid gap-1 rounded-lg border border-line border-s-4 border-s-late bg-card px-3 py-2 text-sm" data-testid="start-server-trouble">
            <p className="font-semibold">{t("start.srv.trouble.title")}</p>
            <ul className="list-disc ps-5">
              {(["t1", "t2", "t3", "t4", "t5"] as const).map((k) => (
                <li key={k}>{t(`start.srv.trouble.${k}` as MessageKey)}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </Part>

      {/* 5. כל הצרכים המקומיים של המפעל: ירוק / אדום */}
      <Part n={5} title={t("start.need.title")} done={Boolean(live) && localNeeds(view?.servers ?? [], { now, known: SERVER_MODULES }).every((n) => n.level === "ok")} testId="start-local-needs">
        <p className="text-sm text-muted">{t("start.need.hint")}</p>
        <LocalNeeds view={view} now={now} />
      </Part>

      {/* 6. מסכי הכניסה (שעון נוכחות): קישור ברשת המקומית לכל מכשיר */}
      {view?.entrances.length ? (
        <Part n={6} title={t("start.entr.title")} testId="start-entrances">
          <Entrances view={view} now={now} />
        </Part>
      ) : null}
      {error ? <p className="text-sm text-late-ink" role="alert">{error}</p> : null}

      {/* שלחו לאיש ה־IT: מייל עם ההוראות וקוד חיבור בתוקף 24 שעות */}
      {!live ? (
        <form onSubmit={(e) => void sendIt(e)} className="grid gap-2 rounded-lg border border-line bg-card px-3 py-2 text-sm" data-testid="start-it-form">
          <b>{t("start.srv.it.title")}</b>
          <span className="text-muted">{t("start.srv.it.hint")}</span>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1 font-semibold">
              {t("start.srv.it.email")}
              <input type="email" dir="ltr" className="min-h-11 rounded-lg border border-line bg-paper px-3" value={itTo} onChange={(e) => setItTo(e.target.value)} maxLength={120} autoComplete="off" />
            </label>
            <button type="submit" className={SECONDARY} disabled={itBusy || !itTo.trim() || Boolean(view && (!view.configured || !view.download))}>
              {itBusy ? t("start.wait") : t("start.srv.it.send")}
            </button>
          </div>
          {itSent ? <p role="status" className="font-semibold text-run-ink">{t("start.srv.it.sent", { email: itSent.to, time: fmtTime(itSent.expiresAt) })}</p> : null}
        </form>
      ) : null}
      {/* בלי שרת, בינתיים: לא חוסם — הצעד מסומן "חסר" במסך הבית */}
      {!live ? (
        <div className="grid gap-2 rounded-lg border border-line border-s-4 border-s-setup bg-card px-3 py-2 text-sm" data-testid="start-server-skip">
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-5" checked={later && !noPc} onChange={(e) => setSkip(e.target.checked, false)} />
            <span className="font-semibold">{t("start.srv.later")}</span>
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-5" checked={noPc} onChange={(e) => setSkip(e.target.checked, e.target.checked)} />
            <span className="font-semibold">{t("start.srv.noPc.label")}</span>
          </label>
          {noPc ? <p className="text-muted">{t("start.srv.noPc.body")}</p> : null}
          {later ? <p className="text-muted">{t("start.srv.skip.body")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
