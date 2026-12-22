/**
 * כפתור "עזרה" וחלונית העזרה (הבעלים 9.12.2026: "אפשרות חיבור לסוכן AI"), רק למפעל לקוח (edition שאינו 'internal') ובאשף /start.
 * בחלונית: (א) עזרה קצרה למסך הזה (rules/support.ts helpKey), (ב) "שאלו את העוזר" — AI דרך לקוח ה־AI הקיים, הקשר מנוקה, תשובה
 * בשפת המסך עם קישורים למסכים מרשימה סגורה; העוזר לא מבצע שום פעולה, (ג) "פתיחת פנייה" — פנייה לצוות GOLD FLOW עם השיחה, ו"הפניות
 * שלי" עם התשובות. openSupportPanel() פותח אותה מכל מקום (תקלה בשלב באשף — components/support-trouble.tsx).
 * SupportHeaderButton — בכותרת של כל מסך (Shell): שואל את השרת פעם אחת בלשונית אם המפעל בתוכנית (מפעל פנימי — לא מוצג, ולא שואל שוב).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { LifeBuoy, X } from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { askSupport, openSupportIssue, supportPanel, supportSeen, supportStatus, type MyIssue } from "@/lib/mes/api";
import { helpKey, type ChatTurn, type SupportLink } from "@/lib/mes/rules/support";
import { safeSession } from "@/lib/safe-storage";

const EVENT = "gf-support-open";
type OpenDetail = { mode?: "diagnose"; prefill?: string; urgent?: boolean; form?: boolean };

/** פותח את חלונית העזרה (אם יש אחת במסך) */
export function openSupportPanel(detail: OpenDetail = {}): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<OpenDetail>(EVENT, { detail }));
}

type Turn = ChatTurn & { links?: SupportLink[] };

const BTN = "inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-semibold";

export function SupportHelp({ screen, step, guest = false, unread = 0, onSeen }: { screen: string; step?: number | string; guest?: boolean; unread?: number; onSeen?: () => void }) {
  // השפה שהמשתמש בחר (העוזר עונה בה), גם כשהמסך עצמו מוצג בעברית
  const { t, chosen: lang, dir } = useT();
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [issues, setIssues] = useState<MyIssue[]>([]);
  const [form, setForm] = useState({ show: false, text: "", urgent: false, sent: false });
  const panelRef = useRef<HTMLDivElement>(null);
  const stepText = step === undefined || step === null ? "" : String(step);

  const loadIssues = useCallback(async () => {
    if (guest) return;
    const res = await supportPanel().catch(() => null);
    if (res?.ok) setIssues(res.data.issues);
    if (res?.ok && res.data.issues.some((i) => i.unread)) {
      await supportSeen().catch(() => null);
      onSeen?.();
    }
  }, [guest, onSeen]);

  const ask = useCallback(
    async (text: string, mode: "chat" | "diagnose") => {
      const q = text.trim();
      if (!q || busy || guest) return;
      setNotice("");
      setBusy(true);
      const history = turns.map(({ role, text: tx }) => ({ role, text: tx }));
      setTurns((cur) => [...cur, { role: "user", text: q }]);
      setQuestion("");
      try {
        const res = await askSupport({ data: { question: q, history, screen, step: stepText, lang, mode } });
        if (!res.ok) setNotice(res.error.startsWith("support.err.") ? t(res.error as MessageKey) : t("support.failed"));
        else if (res.data.kind === "answer") {
          const { answer, links } = res.data;
          setTurns((cur) => [...cur, { role: "assistant", text: answer, links }]);
        }
        else setNotice(t(res.data.reason === "budget" ? "support.budget" : res.data.reason === "off" ? "support.offline" : "support.failed"));
      } catch {
        setNotice(t("support.failed"));
      } finally {
        setBusy(false);
      }
    },
    [busy, guest, turns, screen, stepText, lang, t],
  );

  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<OpenDetail>).detail ?? {};
      setOpen(true);
      if (d.form || d.prefill) setForm((f) => ({ ...f, show: true, sent: false, text: d.prefill ?? f.text, urgent: Boolean(d.urgent) }));
      if (d.mode === "diagnose") void ask(t("support.diagnoseAsk"), "diagnose");
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, [ask, t]);

  useEffect(() => {
    if (!open) return;
    void loadIssues();
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, loadIssues]);

  async function sendIssue(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice("");
    setBusy(true);
    try {
      const res = await openSupportIssue({ data: { what: form.text, history: turns.map(({ role, text }) => ({ role, text })), screen, step: stepText, lang, urgent: form.urgent } });
      if (!res.ok) setNotice(res.error.startsWith("support.err.") ? t(res.error as MessageKey) : t("support.err.failed"));
      else {
        setForm({ show: false, text: "", urgent: false, sent: true });
        void loadIssues();
      }
    } catch {
      setNotice(t("support.err.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={unread ? t("support.newAnswers", { n: unread }) : t("support.help")}
        data-testid="support-help"
        className="relative inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-muted hover:bg-paper hover:text-title"
      >
        <LifeBuoy className="size-5" aria-hidden />
        <span className="max-sm:sr-only">{t("support.help")}</span>
        {unread ? <span className="absolute top-1 end-1 size-2.5 rounded-full bg-late-ink" aria-hidden /> : null}
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={() => setOpen(false)} dir={dir}>
          <div
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={t("support.title")}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col overflow-y-auto bg-card text-ink shadow-xl outline-none"
          >
            <div className="sticky top-0 flex items-center justify-between gap-2 border-b border-line bg-card px-4 py-3">
              <h2 className="text-lg font-bold text-title">{t("support.title")}</h2>
              <button type="button" onClick={() => setOpen(false)} aria-label={t("support.close")} className="grid size-11 place-items-center rounded-lg hover:bg-paper">
                <X className="size-5" aria-hidden />
              </button>
            </div>
            <div className="grid gap-4 p-4">
              <section className="grid gap-1" aria-label={t("support.helpTitle")}>
                <h3 className="text-sm font-bold text-title">{t("support.helpTitle")}</h3>
                <p className="text-sm leading-relaxed">{t(helpKey(screen, stepText) as MessageKey)}</p>
              </section>

              <section className="grid gap-2 rounded-xl border border-line p-3" aria-label={t("support.ask")}>
                <h3 className="text-sm font-bold text-title">{t("support.ask")}</h3>
                {guest ? (
                  <p className="text-sm text-muted">{t("support.loginFirst")}</p>
                ) : (
                  <>
                    <ol className="grid gap-2" aria-live="polite">
                      {turns.map((m, i) => (
                        <li key={i} className={`grid gap-1 rounded-lg px-3 py-2 text-sm ${m.role === "user" ? "bg-paper" : "border border-line"}`}>
                          <b className="text-xs text-muted">{m.role === "user" ? t("support.you") : t("support.assistant")}</b>
                          <span className="whitespace-pre-wrap break-words">{m.text}</span>
                          {m.links?.length ? (
                            <span className="flex flex-wrap gap-2">
                              {m.links.map((l) => (
                                <a key={l.path} href={l.path} className="inline-flex min-h-11 items-center rounded-md border border-line px-3 text-xs font-semibold text-action-ink">
                                  {l.label}
                                </a>
                              ))}
                            </span>
                          ) : null}
                        </li>
                      ))}
                      {busy ? <li className="text-sm text-muted">{t("support.thinking")}</li> : null}
                    </ol>
                    <form
                      className="grid gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void ask(question, "chat");
                      }}
                    >
                      <textarea
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                        placeholder={t("support.askPlaceholder")}
                        aria-label={t("support.askPlaceholder")}
                        rows={2}
                        maxLength={1200}
                        className="w-full rounded-lg border border-line bg-card px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-action-tint"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button type="submit" disabled={busy || !question.trim()} className={`${BTN} border-action bg-action text-title disabled:opacity-50`}>
                          {t("support.send")}
                        </button>
                        <button type="button" disabled={busy} onClick={() => void ask(t("support.diagnoseAsk"), "diagnose")} className={`${BTN} border-line bg-card text-action-ink`}>
                          {t("support.diagnose")}
                        </button>
                      </div>
                    </form>
                    {notice ? (
                      <p className="text-sm font-semibold text-late-ink" role="status">
                        {notice}
                      </p>
                    ) : null}
                    <p className="text-xs text-muted">{t("support.aiNote")}</p>
                  </>
                )}
              </section>

              {guest ? null : (
                <section className="grid gap-2 rounded-xl border border-line p-3" aria-label={t("support.open")}>
                  <h3 className="text-sm font-bold text-title">{t("support.open")}</h3>
                  {form.sent ? (
                    <p className="text-sm font-semibold text-run-ink" role="status">
                      {t("support.opened")}
                    </p>
                  ) : null}
                  {form.show ? (
                    <form className="grid gap-2" onSubmit={(e) => void sendIssue(e)}>
                      <p className="text-sm text-muted">{t("support.openHint")}</p>
                      <textarea
                        value={form.text}
                        onChange={(e) => setForm((f) => ({ ...f, text: e.target.value }))}
                        placeholder={t("support.openPlaceholder")}
                        aria-label={t("support.openPlaceholder")}
                        rows={3}
                        maxLength={1200}
                        className="w-full rounded-lg border border-line bg-card px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-action-tint"
                      />
                      <button type="submit" disabled={busy || (!form.text.trim() && !turns.length)} className={`${BTN} border-action bg-action text-title disabled:opacity-50`}>
                        {t("support.openSend")}
                      </button>
                    </form>
                  ) : (
                    <button type="button" onClick={() => setForm((f) => ({ ...f, show: true, sent: false }))} className={`${BTN} border-line bg-card text-action-ink`}>
                      {t("support.open")}
                    </button>
                  )}
                  <h3 className="mt-2 text-sm font-bold text-title">{t("support.mine")}</h3>
                  {issues.length ? (
                    <ul className="grid gap-2">
                      {issues.map((i) => (
                        <li key={i.id} className="grid gap-1 rounded-lg border border-line px-3 py-2 text-sm">
                          <span className="flex flex-wrap items-center gap-2">
                            <b>{t(`support.kind.${i.kind}` as MessageKey)}</b>
                            <span className="rounded bg-paper px-1.5 text-xs">{t(`support.status.${i.status}` as MessageKey)}</span>
                            {i.unread ? <span className="rounded bg-late-ink px-1.5 text-xs font-bold text-card">{t("support.newAnswer")}</span> : null}
                          </span>
                          <span className="break-words text-muted">{i.what}</span>
                          {i.answer ? (
                            <span className="grid gap-0.5 rounded-md bg-sand-soft px-2 py-1">
                              <b className="text-xs">{t("support.team")}</b>
                              <span className="whitespace-pre-wrap break-words">{i.answer}</span>
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">{t("support.none")}</p>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** כמה זמן שומרים בלשונית את התשובה "המפעל בתוכנית / לא" (כל קריאה לשרת נספרת) */
const STATUS_TTL = 5 * 60_000;

/** הכפתור בכותרת של המסכים: רק למפעל לקוח. מפעל פנימי — שואל פעם אחת בלשונית, ואז כלום */
export function SupportHeaderButton({ userId, screen }: { userId: string; screen: string }) {
  const key = `gf-support:${userId}`;
  const [state, setState] = useState<{ on: boolean; unread: number } | null>(() => {
    try {
      const raw = safeSession.getItem(key);
      const v = raw ? (JSON.parse(raw) as { on: boolean; unread: number; at: number }) : null;
      return v && (!v.on || Date.now() - v.at < STATUS_TTL) ? { on: v.on, unread: v.unread } : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (state || !userId) return;
    let live = true;
    void supportStatus()
      .then((res) => {
        if (!live || !res.ok) return;
        setState(res.data);
        safeSession.setItem(key, JSON.stringify({ ...res.data, at: Date.now() }));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [state, userId, key]);
  const onSeen = useCallback(() => {
    setState((s) => (s ? { ...s, unread: 0 } : s));
    safeSession.setItem(key, JSON.stringify({ on: true, unread: 0, at: Date.now() }));
  }, [key]);
  if (!state?.on) return null;
  return <SupportHelp screen={screen} unread={state.unread} onSeen={onSeen} />;
}
