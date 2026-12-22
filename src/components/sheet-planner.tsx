/**
 * תכנון גיליון מאוחד במסך השחרור.
 * 1. השאלה הראשונה: כמה מקומות בגיליון (בלי זה אין הצבה ואין שחרור).
 * 2. מתחלק → הצבה אוטומטית. לא מתחלק → השורות החריגות מסומנות עם היתרה, ובחירה לכל אחת:
 *    מקום נוסף · מקום ריק · להוציא מהגיליון · יתרה מחוץ לגיליון (או לאשר עודף). אחרי כל בחירה — חישוב מחדש.
 * 3. לפני היצירה רואים: מקומות תפוסים/ריקים, גיליונות, כמות לכל סוג, יתרה, ומשבצת לכל מקום.
 * פריט זהה (כל הפקעות אותו מק״ט ופרטים, כמה תאריכים): תג "פריט זהה — איחוד תאריכים", כל מקום באותו פריט, גיליונות לפי סה״כ הכמות,
 *    וכל פקע עם הכמות והתאריך שלה. אין מקומות לפקע ואין החלטות.
 * החישוב (sheet-plan.ts) זהה בדפדפן ובשרת, והשרת בודק שוב גם "תהליך והוראות זהים".
 */
import { AlertTriangle, LayoutGrid, Minus, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { BarButton, TextInput } from "@/components/mes-ui";
import { combineSheet, previewSheet } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { fmtDate } from "@/lib/mes/rules/dates";
import { decide, defaultSheetName, evaluatePlan, startPlan, type PlanInput, type PlanResult } from "@/lib/mes/rules/sheet-plan";
import { useT } from "@/lib/i18n";

/** lot: פרטי השורה (לזיהוי "פריט זהה"); dueDate: תאריך האספקה של הפקע */
export type PlannerJob = { id: string; woNo: string; qty: number; itemCode: string; lot?: string; dueDate?: string };

export function SheetPlanner({ jobs, onClose, onDone }: { jobs: PlannerJob[]; onClose: () => void; onDone: (text: string) => void }) {
  const [slotsText, setSlotsText] = useState("");
  const [plan, setPlan] = useState<PlanInput | null>(null);
  const [server, setServer] = useState<{ result: PlanResult; sameProblem: string } | null>(null);
  const { t } = useT();
  const [name, setName] = useState(defaultSheetName(jobs.map((j) => j.itemCode)));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const result = useMemo(() => (plan ? evaluatePlan(plan) : null), [plan]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  // בדיקה מול השרת (כמויות אמיתיות + תהליך והוראות זהים) בכל שינוי
  useEffect(() => {
    if (!plan) return;
    const t = setTimeout(() => {
      void previewSheet({ data: { plan } }).then((res) => (res.ok ? setServer(res.data) : setError(res.error)));
    }, 250);
    return () => clearTimeout(t);
  }, [plan]);

  function begin() {
    const slots = Math.floor(Number(slotsText));
    if (!slots || slots < 2) {
      setError("כמה מקומות יש בגיליון? מספר שלם, לפחות 2");
      return;
    }
    setError("");
    setPlan(startPlan(slots, jobs.map((j) => ({ id: j.id, label: j.woNo, qty: j.qty, item: j.itemCode, role: j.lot ?? "", due: j.dueDate ?? "" }))));
  }

  function setSlots(id: string, delta: number) {
    setPlan((p) => p && { ...p, types: p.types.map((t) => (t.id === id ? { ...t, slots: Math.max(1, t.slots + delta), decision: "" } : t)) });
  }

  async function create() {
    if (!plan) return;
    setBusy(true);
    setError("");
    const res = await combineSheet({ data: { name, plan } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDone(`נוצרה פקע מאוחדת ${res.data.woNo} (${res.data.code}). התת־פקעות ממתינות לפיצול אחרי השטאנץ. עכשיו משחררים אותה כרגיל.`);
  }

  const view = server?.result ?? result;
  const ready = Boolean(result?.ready && server?.result.ready && !server.sameProblem);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="sheet-title" className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="sheet-title" className="flex items-center gap-2 text-lg font-bold">
            <LayoutGrid className="size-5" aria-hidden />
            תכנון גיליון מאוחד · {jobs.length} פקעות
          </h2>
          <button type="button" aria-label="סגירה" className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>

        <div className="grid gap-3 overflow-y-auto px-4 py-3 text-sm">
          {/* השאלה הראשונה */}
          <form
            className="flex flex-wrap items-end gap-2 rounded-lg bg-paper p-3"
            onSubmit={(e) => {
              e.preventDefault();
              begin();
            }}
          >
            <label className="grid gap-1 font-semibold">
              כמה מקומות יש בגיליון?
              <input
                autoFocus
                inputMode="numeric"
                value={slotsText}
                onChange={(e) => setSlotsText(e.target.value.replace(/\D/g, ""))}
                className="h-12 w-28 rounded-lg border border-line bg-card px-3 text-lg font-bold outline-none focus:border-action"
                aria-describedby="slots-hint"
              />
            </label>
            {[4, 8, 12].map((n) => (
              <button key={n} type="button" className="h-12 rounded-lg border border-line bg-card px-3 hover:bg-wait" onClick={() => setSlotsText(String(n))}>
                {n}
              </button>
            ))}
            <BarButton type="submit">{plan ? "חישוב מחדש" : "הצבה"}</BarButton>
            <p id="slots-hint" className="w-full text-xs text-muted">
              בלי מספר מקומות אין הצבה ואין שחרור. מתחלק → מוצב אוטומטית; לא מתחלק → השורה מסומנת ושואלים מה לעשות.
            </p>
          </form>

          {plan && view ? (
            <>
              {view.sameItem ? (
                <div className="grid gap-1 rounded-lg border border-action/40 bg-run/30 px-3 py-2" data-testid="same-item">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-action px-2.5 py-0.5 text-xs font-bold text-action-on">{t("sheet.sameItem")}</span>
                    <span className="font-semibold" dir="ltr">{view.item}</span>
                  </p>
                  <p className="text-xs">
                    {t("sheet.sameItemHint", {
                      total: heNum(view.rows.filter((r) => !r.excluded).reduce((n, r) => n + r.qty, 0)),
                      slots: heNum(view.slots),
                      sheets: heNum(view.sheets),
                    })}
                  </p>
                  {view.due ? <p className="text-xs font-semibold">{t("sheet.comboDue", { due: fmtDate(view.due) })}</p> : null}
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <Stat label="מקומות" value={view.slots} />
                <Stat label="תפוסים" value={view.occupied - view.empty} tone={view.occupied > view.slots ? "bad" : undefined} />
                <Stat label="ריקים" value={view.empty + view.unassigned} />
                <Stat label="גיליונות" value={view.sheets} />
                <Stat label="יתרה" value={view.rows.reduce((n, r) => n + r.leftover, 0)} tone={view.rows.some((r) => r.leftover) ? "warn" : undefined} />
              </div>
              <label className="flex flex-wrap items-center gap-2 text-xs text-muted">
                גיליונות (אפשר לתקן):
                <input
                  inputMode="numeric"
                  value={plan.sheets || ""}
                  onChange={(e) => setPlan({ ...plan, sheets: Number(e.target.value.replace(/\D/g, "")) || 0 })}
                  className="h-9 w-28 rounded-md border border-line bg-card px-2 text-sm text-ink"
                />
              </label>

              <ul className="grid gap-2">
                {view.rows.map((r) => (
                  <li
                    key={r.id}
                    className={`rounded-lg border px-3 py-2 ${r.excluded ? "border-line bg-paper text-muted" : r.needsDecision ? "border-[#b42318] bg-hold/40 ring-2 ring-[#b42318]/30" : "border-line"}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{r.label}</span>
                      <span className="text-xs text-muted">הוזמן {heNum(r.qty)}</span>
                      {view.sameItem && r.due ? <span className="text-xs text-muted">{t("sheet.jobDue", { due: fmtDate(r.due) })}</span> : null}
                      {view.sameItem && !r.excluded ? (
                        <>
                          <span className="ms-auto font-semibold">ייוצרו {heNum(r.produced)}</span>
                          {r.excess ? <span className="rounded bg-setup px-1.5 text-xs font-semibold">{t("sheet.roundUp", { n: heNum(r.excess) })}</span> : null}
                        </>
                      ) : r.excluded ? (
                        <>
                          <span className="rounded bg-wait px-1.5 text-xs">מחוץ לגיליון</span>
                          <button type="button" className="ms-auto text-xs font-semibold text-action-ink" onClick={() => setPlan({ ...plan, types: plan.types.map((t) => (t.id === r.id ? { ...t, excluded: false, decision: "" } : t)) })}>
                            להחזיר לגיליון
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-1">
                            <button type="button" aria-label={`פחות מקומות ל${r.label}`} disabled={r.slots <= 1} onClick={() => setSlots(r.id, -1)} className="grid size-8 place-items-center rounded border border-line disabled:opacity-30">
                              <Minus className="size-3" />
                            </button>
                            <span className="w-16 text-center font-semibold">{r.slots} מקומות</span>
                            <button type="button" aria-label={`עוד מקום ל${r.label}`} onClick={() => setSlots(r.id, 1)} className="grid size-8 place-items-center rounded border border-line">
                              <Plus className="size-3" />
                            </button>
                          </span>
                          <span className="ms-auto font-semibold">ייוצרו {heNum(r.produced)}</span>
                          {r.leftover ? <span className="rounded bg-setup px-1.5 text-xs font-semibold">יתרה {heNum(r.leftover)}</span> : null}
                          {r.excess ? <span className="rounded bg-setup px-1.5 text-xs font-semibold">עודף {heNum(r.excess)}</span> : null}
                        </>
                      )}
                    </div>
                    {r.needsDecision ? (
                      <div className="mt-2 grid gap-1">
                        <p className="flex items-center gap-1 text-xs font-semibold">
                          <AlertTriangle className="size-3.5" />
                          {r.leftover ? `לא מתחלק: ${heNum(r.qty)} מול ${heNum(view.sheets)} גיליונות × ${r.slots}. מה לעשות?` : `ייוצר יותר מהמוזמן. מה לעשות?`}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          <Choice onClick={() => setPlan(decide(plan, r.id, "extra"))}>לתת מקום נוסף</Choice>
                          <Choice onClick={() => setPlan(decide(plan, r.id, "empty"))}>להשאיר מקום ריק</Choice>
                          <Choice onClick={() => setPlan(decide(plan, r.id, "exclude"))}>להוציא מהגיליון</Choice>
                          {r.leftover ? (
                            <Choice onClick={() => setPlan(decide(plan, r.id, "leftover"))}>להשאיר יתרה מחוץ לגיליון</Choice>
                          ) : (
                            <Choice onClick={() => setPlan(decide(plan, r.id, "excess"))}>לאשר את העודף</Choice>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>

              {view.unassigned ? (
                <button type="button" onClick={() => setPlan({ ...plan, empty: plan.empty + view.unassigned })} className="h-10 justify-self-start rounded-lg border border-dashed border-line px-3 hover:bg-paper">
                  לסמן {view.unassigned} מקומות פנויים כריקים
                </button>
              ) : null}
              {plan.empty ? (
                <button type="button" onClick={() => setPlan({ ...plan, empty: Math.max(0, plan.empty - 1) })} className="justify-self-start text-xs font-semibold text-action-ink hover:underline">
                  להוריד מקום ריק אחד
                </button>
              ) : null}

              {/* הפריסה: משבצת לכל מקום */}
              <div>
                <p className="mb-1 text-xs font-semibold text-muted">פריסת הגיליון</p>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {view.layout.map((c) => (
                    <div key={c.slot} className={`rounded-lg border px-2 py-1.5 text-center ${c.typeId ? "border-action/40 bg-run/30" : "border-dashed border-line bg-paper text-muted"}`}>
                      <p className="text-[11px] text-muted">מקום {c.slot}</p>
                      <p className="font-semibold">{c.label}</p>
                      <p className="text-xs">{c.typeId ? heNum(c.qty) : "—"}</p>
                    </div>
                  ))}
                  {Array.from({ length: view.unassigned }, (_, i) => (
                    <div key={`u${i}`} className="rounded-lg border border-dashed border-[#b42318]/50 px-2 py-1.5 text-center text-xs text-muted">
                      לא מוקצה
                    </div>
                  ))}
                </div>
              </div>

              {server?.sameProblem ? <p className="rounded-lg bg-hold px-3 py-2" role="alert">{server.sameProblem}</p> : null}
              {view.blocks.length ? (
                <ul className="grid list-disc gap-1 rounded-lg bg-hold/60 px-3 py-2 ps-6">
                  {view.blocks.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              ) : null}

              <label className="grid gap-1">
                שם לגיליון
                <TextInput value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            </>
          ) : null}
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <footer className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          <BarButton disabled={busy || !ready} onClick={() => void create()}>
            {busy ? "יוצר…" : "יצירת פקע מאוחדת"}
          </BarButton>
          <BarButton tone="ghost" onClick={onClose} disabled={busy}>
            ביטול
          </BarButton>
          {!ready && plan ? <span className="self-center text-xs text-muted">היצירה נפתחת כשאין חסימות</span> : null}
        </footer>
      </section>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "bad" | "warn" }) {
  return (
    <div className={`rounded-lg px-2 py-1.5 ${tone === "bad" ? "bg-hold" : tone === "warn" ? "bg-setup/60" : "bg-paper"}`}>
      <p className="text-xs text-muted">{label}</p>
      <p className="text-base font-bold">{heNum(value)}</p>
    </div>
  );
}

function Choice({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} className="rounded-full border border-[#b42318]/40 bg-card px-3 py-1 text-xs font-semibold hover:bg-hold">
      {children}
    </button>
  );
}
