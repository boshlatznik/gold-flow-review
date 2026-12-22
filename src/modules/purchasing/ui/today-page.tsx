import { Link, useNavigate } from "@tanstack/react-router";
import { useT } from "@/lib/i18n";
import { FilePlus2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { heNum } from "@/lib/mes/catalog";
import {
  purchaseDismiss,
  purchaseDraft,
  purchaseEvents,
  purchaseLink,
  purchaseSetStatus,
  purchaseSettingsGet,
  purchaseSettingsSave,
  type PurchaseSettingsView,
  purchaseToday,
  purchaseUnlink,
  type PurchaseLineView,
  type PurchaseRequestRow,
  type PurchaseToday,
} from "@/modules/purchasing/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { supplierDateLate } from "@/modules/purchasing/rules/order";
import type { RequestStatus } from "@/modules/purchasing/rules/status";
import { OperationsCatalog } from "@/modules/purchasing/ui/operations-section";
import { ClosuresSection, InvoicesSection, SubcontractPrices } from "@/modules/purchasing/ui/today-extras";
import { HubTabs } from "@/modules/purchasing/ui/hub-tabs";

/**
 * רכש היום (רכש, חלק 1 — בעלים 16.11.2026): בקשות חומר עזר מהתחנות מול הזמנות הרכש בחשבשבת.
 * קורא בלבד מחשבשבת. שיוך — רק באישור כאן. מנהל הייצור רואה את הבקשות ומסמן "הגיע" / "לא צריך", בלי ספק ומחיר.
 */
const RECEIPT_STATE_HE: Record<string, string> = { "": "ממתין לחשבשבת", file: "ירד קובץ לחשבשבת", verified: "נמצא בחשבשבת", mismatch: "בחשבשבת עם פער" };

const TONE: Record<RequestStatus, string> = {
  open: "bg-paper text-muted ring-1 ring-line",
  ordered: "bg-wait text-ink",
  already: "bg-wait text-ink",
  partial: "bg-late text-late-ink",
  short: "bg-late text-late-ink",
  arrived: "bg-run text-run-ink",
  not_needed: "bg-paper text-muted",
};

const qty = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });

function Pill({ status, text }: { status: RequestStatus; text: string }) {
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${TONE[status]}`}>{text}</span>;
}

/** שורה בהזמנה, כמו שהיא בחשבשבת */
function LineText({ l }: { l: PurchaseLineView }) {
  const price = l.price ? ` · ${qty(l.price)} ${l.currency}` : "";
  return (
    <span className="text-xs text-muted">
      הזמנה {l.number}
      {l.date ? ` · ${fmtDate(l.date)}` : ""}
      {l.supplier ? ` · ${l.supplier}` : ""} · {l.itemKey} {l.itemName} · {qty(l.qty)}
      {price}
      {l.received ? ` · נקלטו ${qty(l.received)}` : ""}
      {l.due ? ` · צפי ${fmtDate(l.due)}` : ""}
    </span>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-card">
      <h2 className="border-b border-line px-3 py-2 text-sm font-bold text-title">
        {title} <span className="text-muted">· {heNum(count)}</span>
      </h2>
      {count ? <ul className="divide-y divide-line">{children}</ul> : <p className="px-3 py-3 text-sm text-muted">אין.</p>}
    </section>
  );
}

export function PurchasingPage() {
  const { t } = useT();
  const [view, setView] = useState<PurchaseToday | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [log, setLog] = useState<{ id: string; rows: { at: string; by: string; text: string }[] } | null>(null);
  const [pick, setPick] = useState<Record<number, string>>({});
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  // הגדרות הרכש: רק לבעלים (השרת מסרב לאחרים — אז פשוט לא מוצג)
  const [settings, setSettings] = useState<PurchaseSettingsView | null>(null);
  // מה שנשמר: אישור רק כשמדליקים את השידור לחשבשבת, לא בכל שמירה
  const [savedAuto, setSavedAuto] = useState(false);
  useEffect(() => {
    void purchaseSettingsGet().then((r) => {
      if (!r.ok) return;
      setSettings(r.data);
      setSavedAuto(r.data.hashAuto);
    });
  }, []);
  async function saveSettings() {
    if (!settings) return;
    if (settings.mailOn && !window.confirm("להדליק שליחת מיילים לספקים? מייל יוצא רק לספקים שברשימה, ורק להזמנה שנמצאה בחשבשבת וזהה.")) return;
    if (
      settings.hashAuto &&
      !savedAuto &&
      !window.confirm(
        "להדליק שידור הזמנות לחשבשבת? מעכשיו כל הזמנה שמאושרת נכתבת לתיקיית הקליטה, והמחשב של איש ה־IT לשעבר קולט אותה כמסמך אמיתי (הזמנת רכש) — בלי קליטה ביד.",
      )
    )
      return;
    setBusy(true);
    const res = await purchaseSettingsSave({ data: settings });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSettings(res.data);
    setSavedAuto(res.data.hashAuto);
    setInfo("הגדרות הרכש נשמרו");
  }
  const navigate = useNavigate();

  async function draft(ids: string[]) {
    setBusy(true);
    const res = await purchaseDraft({ data: { requestIds: ids } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setChosen(new Set());
    void navigate({ to: "/purchasing/$id", params: { id: res.data.id } });
  }

  const load = useCallback(async (read: boolean) => {
    if (read) setReading(true);
    const res = await purchaseToday({ data: { read } });
    if (read) setReading(false);
    if (!res.ok) setError(res.error);
    else {
      setError("");
      setView(res.data);
    }
  }, []);

  useEffect(() => {
    // קודם מהקריאה האחרונה (מיד), ואז מחשבשבת
    void load(false).then(() => load(true));
  }, [load]);

  async function act(run: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setBusy(true);
    setInfo("");
    const res = await run();
    setBusy(false);
    if (!res.ok) setError(res.error ?? "לא הצלחתי");
    else {
      setError("");
      setInfo(done);
      void load(false);
    }
  }

  async function showLog(id: string) {
    if (log?.id === id) return setLog(null);
    const res = await purchaseEvents({ data: id });
    if (res.ok) setLog({ id, rows: res.data });
    else setError(res.error);
  }

  const hash = view?.hash;
  const hashLine =
    hash?.state === "offline"
      ? `חשבשבת לא מחובר. מוצג מהקריאה האחרונה${hash.at ? ` (${fmtDateTime(hash.at)})` : ""} — זה לא אומר שלא הוזמן.`
      : hash?.state === "error"
        ? `${hash.error}. מוצג מהקריאה האחרונה${hash.at ? ` (${fmtDateTime(hash.at)})` : ""}.`
        : hash?.at
          ? `נקרא מחשבשבת ${fmtDateTime(hash.at)}`
          : "עוד לא נקרא מחשבשבת";

  const manual = (r: PurchaseRequestRow) => (
    <span className="flex flex-wrap gap-1.5">
      {r.status !== "arrived" ? (
        <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void act(() => purchaseSetStatus({ data: { requestId: r.id, status: "arrived", note: "" } }), `${r.material}: סומן הגיע`)}>
          הגיע
        </BarButton>
      ) : null}
      {r.status === "open" ? (
        <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void act(() => purchaseSetStatus({ data: { requestId: r.id, status: "not_needed", note: "" } }), `${r.material}: לא צריך`)}>
          לא צריך
        </BarButton>
      ) : null}
      {(r.status === "not_needed" || r.status === "arrived") && !r.po ? (
        <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void act(() => purchaseSetStatus({ data: { requestId: r.id, status: "open", note: "" } }), `${r.material}: נפתחה מחדש`)}>
          פתיחה מחדש
        </BarButton>
      ) : null}
      {view?.canLink && r.po ? (
        <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void act(() => purchaseUnlink({ data: { requestId: r.id } }), `${r.material}: השיוך בוטל`)}>
          ביטול שיוך
        </BarButton>
      ) : null}
      {view?.canLink ? (
        <button type="button" className="text-xs font-semibold text-action-ink underline" onClick={() => void showLog(r.id)}>
          יומן
        </button>
      ) : null}
    </span>
  );

  const head = (r: PurchaseRequestRow) => (
    <span className="flex flex-wrap items-center gap-2">
      {view?.canLink && r.status === "open" && !r.gfOrder ? (
        <input
          type="checkbox"
          className="size-5"
          checked={chosen.has(r.id)}
          aria-label={`לסמן להזמנה: ${r.material}`}
          onChange={(e) =>
            setChosen((c) => {
              const next = new Set(c);
              if (e.target.checked) next.add(r.id);
              else next.delete(r.id);
              return next;
            })
          }
        />
      ) : null}
      <Pill status={r.status} text={r.statusText} />
      {r.gfOrder ? (
        <Link to="/purchasing/$id" params={{ id: r.gfOrder.id }} className="rounded-full bg-paper px-2 py-0.5 text-xs font-semibold text-action-ink underline">
          {r.gfOrder.status === "draft" ? `בטיוטה${r.gfOrder.number ? ` ${r.gfOrder.number}` : ""}` : `הזמנה ${r.gfOrder.number}`}
        </Link>
      ) : null}
      {r.late ? <b className="text-xs text-late-ink">באיחור</b> : null}
      {/* האיחור נמדד מול התאריך שהספק אישר; המבוקש נשאר מוצג לידו, ואדום כשהספק אישר מאוחר ממנו */}
      {r.supplierDate ? (
        <span className={`text-xs font-semibold ${supplierDateLate(r.supplierDate, r.po?.due ?? null) ? "text-late-ink" : "text-run-ink"}`} data-testid="req-supplier-date">
          {r.po?.due ? `מבוקש ${fmtDate(r.po.due)} · ` : ""}הספק אישר {fmtDate(r.supplierDate)}
        </span>
      ) : null}
      <b className="text-title">{r.material}</b>
      <span className="text-sm text-muted">
        × {qty(r.qty)} · {r.center} · {r.by || "—"} · {fmtDateTime(r.createdAt)}
      </span>
    </span>
  );

  const logRows = (r: PurchaseRequestRow) =>
    log?.id === r.id ? (
      <ol className="mt-1 list-inside list-decimal text-xs text-muted">
        {log.rows.map((e, i) => (
          <li key={i}>
            {fmtDateTime(e.at)} · {e.by || "—"} · {e.text}
          </li>
        ))}
      </ol>
    ) : null;

  return (
    <Shell
      title="רכש היום"
      backTo="/floor"
      hint="בקשות חומר עזר מהתחנות מול הזמנות הרכש בחשבשבת. קריאה בלבד: לא נכתב כלום לחשבשבת ולא יוצא מייל לספק."
      actions={
        <BarButton disabled={reading || busy} onClick={() => void load(true)}>
          <RefreshCw className={`size-4 ${reading ? "animate-spin" : ""}`} aria-hidden /> {reading ? "קורא מחשבשבת…" : "רענון מחשבשבת"}
        </BarButton>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <HubTabs />
        <Link to="/purchasing/paper" id="paper-needs-link" className="self-start rounded-lg border border-line bg-card px-3 py-2 text-sm font-bold text-action-ink hover:bg-paper">
          {t("pneed.title")} · {t("pneed.linkHint")}
        </Link>
        <p className={`text-xs ${hash?.state === "offline" || hash?.state === "error" ? "font-bold text-late-ink" : "text-muted"}`}>{hashLine}</p>
        <Note text={error || info} />
        {!view && !error ? <p className="text-sm text-muted">טוען…</p> : null}
        {view ? (
          <>
            {view.canLink ? (
              <div className="flex flex-wrap items-center gap-2">
                <BarButton disabled={busy || chosen.size === 0} onClick={() => void draft([...chosen])}>
                  <FilePlus2 className="size-4" aria-hidden /> טיוטת הזמנה מהמסומנות{chosen.size ? ` · ${heNum(chosen.size)}` : ""}
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => void draft([])}>
                  הזמנה ריקה
                </BarButton>
                <span className="text-xs text-muted">בקשות של ספק אחד לכל טיוטה. הטיוטה לא יוצאת לשום מקום עד האישור והשלבים הבאים.</span>
              </div>
            ) : null}

            {view.canLink ? (
              <Section title="הזמנות רכש ב־GOLD FLOW" count={view.orders.length}>
                {view.orders.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${o.status === "approved" ? "bg-run text-run-ink" : o.status === "cancelled" ? "bg-paper text-muted" : "bg-wait text-ink"}`}>{o.statusText}</span>
                    <Link to="/purchasing/$id" params={{ id: o.id }} className="font-semibold text-action-ink underline">
                      {o.numberText || "טיוטה"}
                    </Link>
                    {o.urgency === "urgent" ? (
                      <span className="rounded-full bg-[#b42318] px-2 py-0.5 text-xs font-bold text-white" data-testid="po-urgent-badge">
                        דחוף
                      </span>
                    ) : null}
                    <span className="text-sm text-muted">
                      {o.supplier || "בלי ספק"} · {heNum(o.lines)} שורות · {fmtDateTime(o.approvedAt || o.createdAt)}
                    </span>
                    {o.supplierDate ? (
                      <span className={`text-xs font-semibold ${supplierDateLate(o.supplierDate, o.dueDate) ? "text-late-ink" : "text-run-ink"}`} data-testid="po-supplier-date-badge">
                        {o.dueDate ? `מבוקש ${fmtDate(o.dueDate)} · ` : ""}הספק אישר {fmtDate(o.supplierDate)}
                      </span>
                    ) : o.dueDate && o.status === "approved" ? (
                      <span className="text-xs text-muted">מבוקש {fmtDate(o.dueDate)}</span>
                    ) : null}
                  </li>
                ))}
              </Section>
            ) : null}

            {/* חלקים 6–7: חשבוניות ספק, סגירת יתרה, מחירון קבלני משנה */}
            <ClosuresSection view={view} onError={setError} onDone={(msg) => { setError(""); setInfo(msg); void load(false); }} />
            {view.canLink ? <InvoicesSection view={view} onError={setError} /> : null}
            {view.canLink ? <SubcontractPrices onError={setError} onDone={(msg) => { setError(""); setInfo(msg); }} /> : null}
            {view.canLink ? <OperationsCatalog onError={setError} onDone={(msg) => { setError(""); setInfo(msg); }} /> : null}

            {/* קבלות סחורה מהמחסן (חלק 5): מה הגיע מול ההזמנה, ולבעלים ולאדמיניסטרציה — הקובץ לחשבשבת בפרטי הקבלה */}
            {view.receipts.length ? (
              <Section title="קבלות סחורה מהמחסן" count={view.receipts.length}>
                {view.receipts.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${r.hashState === "verified" ? "bg-run text-run-ink" : r.hashState === "mismatch" ? "bg-late text-late-ink" : "bg-wait text-ink"}`}>
                      {RECEIPT_STATE_HE[r.hashState] ?? r.hashState}
                    </span>
                    <Link to="/receive/$id" params={{ id: r.id }} className="font-semibold text-action-ink underline">
                      {r.numberText}
                    </Link>
                    <span className="text-sm text-muted">
                      {r.supplierName || r.supplierKey} · הזמנה {r.poNumber ?? "—"}
                      {r.noteNumber ? ` · תעודת ספק ${r.noteNumber}` : ""} · {fmtDateTime(r.at)} · {r.by}
                    </span>
                  </li>
                ))}
              </Section>
            ) : null}

            <Section title="בקשות פתוחות" count={view.open.length}>
              {view.open.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 px-3 py-2">
                  {head(r)}
                  {r.item ? (
                    <span className="text-xs text-muted">
                      מק"ט: {r.item.key} {r.item.name}
                      {r.item.unsure ? " · לבדיקה" : ""}
                    </span>
                  ) : (
                    <span className="text-xs text-muted">לא נמצא מק"ט לבקשה (איתור החומר במסך התחנה)</span>
                  )}
                  {r.suggestion ? (
                    <span className="flex flex-wrap items-center gap-2 rounded-lg bg-paper px-2 py-1">
                      <span className="text-sm text-title">נראה שהוזמן:</span>
                      <LineText l={r.suggestion} />
                      <BarButton size="sm" disabled={busy} onClick={() => void act(() => purchaseLink({ data: { requestId: r.id, lineId: r.suggestion!.lineId } }), `${r.material}: שויכה להזמנה ${r.suggestion!.number}`)}>
                        שייך
                      </BarButton>
                      <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void act(() => purchaseDismiss({ data: { requestId: r.id, lineId: r.suggestion!.lineId } }), "סומן לא קשור")}>
                        לא קשור
                      </BarButton>
                    </span>
                  ) : null}
                  {manual(r)}
                  {logRows(r)}
                </li>
              ))}
            </Section>

            <Section title="הוזמן, מחכים לסחורה" count={view.waiting.length}>
              {view.waiting.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 px-3 py-2">
                  {head(r)}
                  {r.po ? (
                    r.po.found ? (
                      <LineText l={r.po} />
                    ) : (
                      <span className="text-xs text-muted">
                        הזמנה {r.po.number} · לא חזרה בקריאה האחרונה מחשבשבת
                      </span>
                    )
                  ) : r.gfOrder ? (
                    <span className="text-xs text-muted">הזמנה של GOLD FLOW · עוד לא בחשבשבת (שלב הבא)</span>
                  ) : null}
                  {manual(r)}
                  {logRows(r)}
                </li>
              ))}
            </Section>

            {view.canLink ? (
              <Section title="נמצא בחשבשבת בלי בקשה (14 הימים האחרונים)" count={view.unlinked.length}>
                {view.unlinked.map((l) => (
                  <li key={l.lineId} className="flex flex-col gap-1 px-3 py-2">
                    <LineText l={l} />
                    {l.hint ? <span className="text-xs font-semibold text-action-ink">{l.hint}</span> : null}
                    <span className="flex flex-wrap items-center gap-1.5">
                      {view.openChoices.length ? (
                        <>
                          <select
                            className="h-9 rounded-lg border border-line bg-card px-2 text-sm"
                            value={pick[l.lineId] ?? ""}
                            onChange={(e) => setPick((p) => ({ ...p, [l.lineId]: e.target.value }))}
                            aria-label="בקשה לשיוך"
                          >
                            <option value="">בקשה לשיוך…</option>
                            {view.openChoices.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                          <BarButton
                            size="sm"
                            disabled={busy || !pick[l.lineId]}
                            onClick={() => void act(() => purchaseLink({ data: { requestId: pick[l.lineId]!, lineId: l.lineId } }), `שויכה להזמנה ${l.number}`)}
                          >
                            שייך לבקשה
                          </BarButton>
                        </>
                      ) : null}
                      <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void act(() => purchaseDismiss({ data: { requestId: "", lineId: l.lineId } }), "ירדה מהרשימה")}>
                        לא קשור
                      </BarButton>
                    </span>
                  </li>
                ))}
              </Section>
            ) : null}

            {settings ? (
              <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-sm">
                <h2 className="font-bold text-title">הגדרות רכש (בעלים)</h2>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="size-5" checked={settings.mailOn} onChange={(e) => setSettings({ ...settings, mailOn: e.target.checked })} />
                  שליחת הזמנות לספקים במייל {settings.mailOn ? "דולקת" : "כבויה"}
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="size-5" checked={settings.hashAuto} onChange={(e) => setSettings({ ...settings, hashAuto: e.target.checked })} />
                  שידור הזמנות שאושרו לחשבשבת דרך הסוכן {settings.hashAuto ? "דולק" : "כבוי"}
                </label>
                <p className="text-xs text-muted">
                  דולק: הזמנה שמאושרת נכנסת לתור, הסוכן בשרת חשבשבת כותב אותה לתיקיית הקליטה (אחרי תעודות המשלוח שמחכות), המחשב של איש ה־IT לשעבר קולט, והסוכן בודק
                  מה נוצר — "נמצאה וזהה" או "לא נקלטה" עם הסיבה. הזמנה שכבר אושרה — כפתור "שידור לחשבשבת" בהזמנה. כבוי: "קובץ לחשבשבת" וקליטה ביד, כמו עד היום.
                </p>
                <label className="flex flex-col gap-1">
                  ספקים שמקבלים מייל — מפתחות בחשבשבת, מופרדים בפסיק (הראשון: ג.ר)
                  <input className="h-10 rounded-lg border border-line bg-card px-2" dir="ltr" value={settings.mailSuppliers} onChange={(e) => setSettings({ ...settings, mailSuppliers: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1">
                  ראש ההזמנה (שורה ראשונה = שם החברה, מודפס גם מתחת לחתימה)
                  <textarea className="min-h-20 rounded-lg border border-line bg-card p-2" value={settings.letterhead} onChange={(e) => setSettings({ ...settings, letterhead: e.target.value })} />
                </label>
                <label className="flex flex-col gap-1">
                  הטקסט בתיבה האדומה
                  <input className="h-10 rounded-lg border border-line bg-card px-2" value={settings.confirmText} onChange={(e) => setSettings({ ...settings, confirmText: e.target.value })} />
                </label>
                <div>
                  <BarButton disabled={busy} onClick={() => void saveSettings()}>
                    שמירת ההגדרות
                  </BarButton>
                </div>
                {settings.updatedAt ? <p className="text-xs text-muted">עודכן {fmtDateTime(settings.updatedAt)} · {settings.updatedBy}</p> : null}
              </section>
            ) : null}

            <Section title="נסגרו לאחרונה" count={view.done.length}>
              {view.done.map((r) => (
                <li key={r.id} className="flex flex-col gap-1 px-3 py-2">
                  {head(r)}
                  {r.po ? <LineText l={r.po} /> : null}
                  {r.note ? <span className="text-xs text-muted">{r.note}</span> : null}
                  {manual(r)}
                  {logRows(r)}
                </li>
              ))}
            </Section>
          </>
        ) : null}
      </div>
    </Shell>
  );
}
