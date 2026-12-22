/**
 * שיבוץ פקע מאוחדת לפי מקומות בגיליון — לפי היחס בין הכמויות, לא שווה בשווה.
 * מקומות = יחידות על הגיליון × חיתוך. לכל פקע: כמה מקומות, כמה גיליונות, כמה ייצא ועודף.
 * כשהיחס לא נכנס בגיליון אחד — מוצגים הסטים (פריסות, כל אחד הרצה נפרדת) על הכי מעט גיליונות. כמות ההזמנה לא משתנה.
 * כל סט: המקומות שלו (משבצת לכל מקום) והגיליונות שלו — שינוי גיליונות או מקומות בסט אחד לא משנה את האחרים.
 */
import { useMemo, useState } from "react";
import { BarButton, TextInput } from "@/components/mes-ui";
import { applySlotPlan } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { useT } from "@/lib/i18n";
import type { ComboPart } from "@/lib/mes/rules/release-qty";
import { addSlots, planBySlots, planGroups, planOptions, setLayoutSheets, slotStart } from "@/lib/mes/rules/slot-plan";

/**
 * slots / cut — מה שכבר שמור באיחוד (אותו מספר כמו בשורת השחרור: סך המקומות והחיתוך, כולל מה שהועתק מהמקור).
 * המתכנן מתחיל מהם — לא ממספר קבוע.
 */
export function SlotPlanPanel({ woId, code, parts, slots: savedSlots, cut: savedCut, onDone, onError }: { woId: string; code: string; parts: ComboPart[]; slots: number; cut: number; onDone: (text: string) => void; onError: (text: string) => void }) {
  // מקומות שלא מתחלקים בחיתוך: החיתוך לא נכנס למקומות (CTO + הבעלים 2.12, COMB/0066: 3 מקומות וחיתוך 13 נפתחו כ־1 × 13)
  const { t } = useT();
  /** תיאור ופרטים של כל פקע בטבלאות הסטים (הבעלים 15.12: "צריך לראות פרטים של הפקע בעמודות מסודרות") */
  const partOf = useMemo(() => new Map(parts.map((p) => [p.label, p])), [parts]);
  const start = slotStart(savedSlots, savedCut);
  const [units, setUnits] = useState(String(start.units));
  const [cut, setCut] = useState(String(start.cut));
  const [busy, setBusy] = useState(false);
  /** פריסה אחת (לוחות אחד) גם אם יוצאים יותר גיליונות */
  const [oneLayout, setOneLayout] = useState(false);
  const slots = Math.max(0, Math.floor(Number(units) || 0)) * Math.max(1, Math.floor(Number(cut) || 1));
  /** כל האפשרויות לסטים (גם פקעות לא סמוכות בכמות), הכי מעט גיליונות קודם */
  const options = useMemo(() => (slots >= 2 ? planOptions(parts.map((p) => ({ label: p.label, qty: p.ordered })), slots) : []), [parts, slots]);
  /** האפשרות שנבחרה (0 — הכי מעט גיליונות) */
  const [pick, setPick] = useState(0);
  const best = options[pick] ?? options[0] ?? null;
  const single = useMemo(() => (slots >= 2 ? planBySlots(parts.map((p) => ({ label: p.label, qty: p.ordered })), slots, 1) : null), [parts, slots]);
  /** מקומות ריקים שניתנו לפקע מסוימת (39 מתוך 40 → 40) */
  const [extra, setExtra] = useState<Record<string, number>>({});
  /** גיליונות שנקבעו לסט (פריסה) מסוים: { מספר סט: גיליונות } — רק הוא משתנה */
  const [setSheets, setSetSheets] = useState<Record<string, number>>({});
  const basePlan = oneLayout && single ? single : best;
  const added = basePlan ? addSlots(basePlan, extra) : null;
  const slotted = added && typeof added !== "string" ? added : basePlan;
  const sized = slotted ? setLayoutSheets(slotted, setSheets) : null;
  const plan = sized && typeof sized !== "string" ? sized : slotted;
  /** תיקון שלא נכנס בגיליון — מוצג, ואי אפשר להחיל */
  const extraError = typeof added === "string" ? added : typeof sized === "string" ? sized : "";
  /** כל שינוי ביחידות / חיתוך / בחירת פריסה מתחיל מחדש מהכי מעט גיליונות */
  const reset = () => {
    setExtra({});
    setSetSheets({});
    setPick(0);
  };
  const cutNo = Math.max(1, Math.floor(Number(cut) || 1));
  /** לחיצה על + או −: מתקבלת רק אם התוכנית אחריה נכנסת בגיליון (לא יותר ממקומות הגיליון, לפחות מקום לכל פקע) */
  const bump = (label: string, by: number) => {
    if (!basePlan) return;
    const next = (extra[label] ?? 0) + by;
    const { [label]: _, ...rest } = extra;
    const candidate = next ? { ...rest, [label]: next } : rest;
    const check = addSlots(basePlan, candidate);
    if (typeof check === "string") {
      onError(check);
      return;
    }
    setExtra(candidate);
  };

  async function apply() {
    if (!plan) return;
    const short = plan.rows.filter((r) => r.excess < 0);
    const shortText = short.length ? ` חסר מול ההזמנה: ${short.map((r) => `${r.label} ${heNum(-r.excess)}`).join(", ")}.` : "";
    const split = plan.layouts.length > 1 ? ` האיחוד יפוצל ל־${plan.layouts.length} סטים — כל סט הרצה נפרדת עם לוחות משלה.` : "";
    if (!window.confirm(`לשבץ את ${code} לפי ${slots} מקומות (${units} יח׳ × חיתוך ${cutNo}): ${heNum(plan.totalSheets)} גיליונות.${split}${shortText}`)) return;
    setBusy(true);
    const res = await applySlotPlan({ data: { woId, slots, oneLayout: oneLayout && Boolean(single), cut: cutNo, extra, sheets: setSheets, groups: basePlan && !(oneLayout && single) ? planGroups(basePlan) : undefined } });
    setBusy(false);
    if (!res.ok) {
      onError(res.error);
      return;
    }
    onDone(`שובץ לפי ${slots} מקומות: ${heNum(res.data.plan.totalSheets)} גיליונות${res.data.combos.length > 1 ? ` · ${res.data.combos.join(" · ")}` : ""}`);
  }

  return (
    <section className="grid gap-3 rounded-xl border-2 border-action/40 bg-card p-3" aria-label="שיבוץ לפי מקומות">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-bold">שיבוץ לפי מקומות · {code}</h2>
          <p className="text-sm text-muted">מקומות לכל פקע לפי היחס בין הכמויות, על הכי מעט גיליונות. כמות ההזמנה לא משתנה.</p>
        </div>
        <label className="grid gap-1 text-sm font-semibold">
          יחידות על הגיליון
          <TextInput
            inputMode="numeric"
            className="w-24"
            value={units}
            onChange={(e) => {
              setUnits(e.target.value);
              reset();
            }}
          />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          חיתוך
          <TextInput
            inputMode="numeric"
            className="w-20"
            value={cut}
            aria-label="חיתוך: לכמה חלקים חותכים את הגיליון (1 = בלי)"
            onChange={(e) => {
              setCut(e.target.value);
              reset();
            }}
          />
        </label>
        <p className="pb-2 text-sm font-semibold">= {heNum(slots)} מקומות</p>
      </div>

      {!plan ? (
        <p className="text-sm text-hold-ink">{slots < 2 ? "הזינו יחידות על הגיליון" : `אי אפשר לשבץ ${parts.length} פקעות ב־${slots} מקומות`}</p>
      ) : (
        <>
          <p className="text-sm">
            <b>{heNum(plan.totalSheets)} גיליונות</b>
            {plan.totalSheets === plan.lowerBound ? " — המינימום האפשרי" : ` (המינימום התיאורטי ${heNum(plan.lowerBound)})`}
            {plan.layouts.length > 1 ? ` · היחס לא נכנס בגיליון אחד: ${plan.layouts.length} סטים` : " · סט אחד"}
            {plan.excess ? ` · עודף ${heNum(plan.excess)} יח׳` : " · בלי עודף"}
          </p>
          {options.length > 1 || (single && options[0] && options[0].layouts.length > 1) ? (
            <div className="grid gap-1.5 text-sm" role="radiogroup" aria-label="אפשרויות לסטים">
              {/* כל האפשרויות שנמצאו לסטים — הכי מעט גיליונות קודם; בוחרים, ואז אפשר לתקן סט אחד בלי לשבור את האחרים */}
              {options.map((o, oi) => (
                <label key={oi} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-1.5 ${!oneLayout && pick === oi ? "border-action bg-action/5" : "border-line"}`}>
                  <input
                    type="radio"
                    className="mt-1"
                    checked={!oneLayout && pick === oi}
                    onChange={() => {
                      setOneLayout(false);
                      setExtra({});
                      setSetSheets({});
                      setPick(oi);
                    }}
                  />
                  <span>
                    <span className="font-semibold">
                      אפשרות {oi + 1}: {heNum(o.totalSheets)} גיליונות ב־{o.layouts.length} {o.layouts.length === 1 ? "סט" : "סטים"}
                      {o.excess ? ` · עודף ${heNum(o.excess)}` : " · בלי עודף"}
                      {o.totalSheets === o.lowerBound ? " · המינימום" : ""}
                    </span>
                    <span className="block text-xs text-muted">
                      {o.layouts
                        .map((l, li) => `סט ${li + 1}: ${o.rows.filter((r) => r.layout === li + 1).map((r) => `${r.label}×${r.slots}`).join(" + ")} (${heNum(l.sheets)})`)
                        .join(" · ")}
                    </span>
                  </span>
                </label>
              ))}
              {/* פריסה אחת (לוחות אחד), כשהסטים הם יותר מאחד */}
              {single && options[0] && options[0].layouts.length > 1 ? (
              <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 ${oneLayout ? "border-action bg-action/5 font-semibold" : "border-line"}`}>
                <input type="radio" checked={oneLayout} onChange={() => {
                    setOneLayout(true);
                    reset();
                  }} />
                פריסה אחת (לוחות אחד): {heNum(single.totalSheets)} גיליונות{single.excess ? ` · עודף ${heNum(single.excess)}` : ""}
              </label>
              ) : null}
            </div>
          ) : null}
          {plan.layouts.map((lay, li) => (
            <div key={li} className="overflow-x-auto rounded-lg border border-line">
              <div className="flex flex-wrap items-center gap-2 bg-paper px-3 py-1.5 text-sm font-semibold" aria-label={`סט ${li + 1}`}>
                <span>{plan.layouts.length > 1 ? `סט ${li + 1}: ` : ""}</span>
                {/* גיליונות של הסט — שינוי כאן לא נוגע בסטים האחרים */}
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    className="h-8 w-8 rounded-md border border-line bg-card font-bold disabled:opacity-30"
                    disabled={lay.sheets <= 1}
                    aria-label={`גיליון אחד פחות בסט ${li + 1}`}
                    onClick={() => setSetSheets((cur) => ({ ...cur, [String(li + 1)]: lay.sheets - 1 }))}
                  >
                    −
                  </button>
                  <input
                    inputMode="numeric"
                    aria-label={`גיליונות בסט ${li + 1}`}
                    value={lay.sheets}
                    onChange={(e) => {
                      const v = Math.trunc(Number(e.target.value.replace(/\D/g, "")) || 0);
                      if (v > 0) setSetSheets((cur) => ({ ...cur, [String(li + 1)]: v }));
                    }}
                    className="h-8 w-20 rounded-md border border-line bg-card px-2 text-center"
                  />
                  <button
                    type="button"
                    className="h-8 w-8 rounded-md border border-line bg-card font-bold"
                    aria-label={`עוד גיליון בסט ${li + 1}`}
                    onClick={() => setSetSheets((cur) => ({ ...cur, [String(li + 1)]: lay.sheets + 1 }))}
                  >
                    +
                  </button>
                  גיליונות
                </span>
                <span className="font-normal">· {heNum(lay.used)} מקומות תפוסים{lay.empty ? ` · ${heNum(lay.empty)} ריקים` : ""}</span>
                {setSheets[String(li + 1)] && slotted && slotted.layouts[li] && slotted.layouts[li]!.sheets !== lay.sheets ? (
                  <button
                    type="button"
                    className="text-xs font-semibold text-action-ink underline"
                    onClick={() =>
                      setSetSheets((cur) => {
                        const { [String(li + 1)]: _, ...rest } = cur;
                        return rest;
                      })
                    }
                  >
                    חזרה ל־{heNum(slotted.layouts[li]!.sheets)}
                  </button>
                ) : null}
              </div>
              {/* המקומות של הסט: משבצת לכל מקום, לפי פקע */}
              <div className="flex flex-wrap gap-0.5 px-3 py-1.5" aria-label={`מקומות בסט ${li + 1}`}>
                {plan.rows
                  .map((r, ri) => ({ r, ri }))
                  .filter(({ r }) => r.layout === li + 1)
                  .flatMap(({ r, ri }) => Array.from({ length: r.slots }, (_, k) => ({ key: `${r.label}-${k}`, label: r.label, tone: ri % TONES.length })))
                  .concat(Array.from({ length: lay.empty }, (_, k) => ({ key: `empty-${k}`, label: "", tone: -1 })))
                  .map((cell) => (
                    <span
                      key={cell.key}
                      title={cell.label || "ריק"}
                      className={`grid h-7 min-w-12 place-items-center rounded px-1 text-[10px] font-semibold ${cell.tone < 0 ? "border border-dashed border-line text-muted" : TONES[cell.tone]}`}
                    >
                      {cell.label ? cell.label.slice(-6) : "ריק"}
                    </span>
                  ))}
              </div>
              {/* רוחב עמודות קבוע: כל הסטים מיושרים אחד מתחת לשני */}
              <table className="w-full min-w-[860px] table-fixed text-right text-sm">
                <colgroup>
                  <col className="w-24" />
                  <col className="w-[24%]" />
                  <col className="w-[20%]" />
                  <col className="w-20" />
                  <col className="w-36" />
                  <col className="w-20" />
                  <col className="w-20" />
                  <col className="w-24" />
                </colgroup>
                <thead className="text-muted">
                  <tr>
                    <th className="px-3 py-1">פקע</th>
                    <th className="px-3 py-1">{t("rel.slot.desc")}</th>
                    <th className="px-3 py-1">{t("rel.slot.details")}</th>
                    <th className="px-3 py-1">הוזמן</th>
                    <th className="px-3 py-1">מקומות</th>
                    <th className="px-3 py-1">גיליונות</th>
                    <th className="px-3 py-1">ייצא</th>
                    <th className="px-3 py-1">עודף / חסר</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.rows
                    .filter((r) => r.layout === li + 1)
                    .map((r) => (
                      <tr key={r.label} className="border-t border-line">
                        <td className="px-3 py-1 font-semibold">{r.label}</td>
                        {/* טקסט ארוך יורד לשורה הבאה, לא נחתך */}
                        <td className="whitespace-normal break-words px-3 py-1 font-semibold">
                          <bdi>{partOf.get(r.label)?.description ?? ""}</bdi>
                        </td>
                        <td className="whitespace-normal break-words px-3 py-1 text-muted">
                          <bdi>{partOf.get(r.label)?.details ?? ""}</bdi>
                        </td>
                        <td className="px-3 py-1">{heNum(r.qty)}</td>
                        <td className="px-3 py-1">
                          {/* מקומות: "+" לוקח מקום ריק, "−" מפנה מקום (יכול ליצור חסר) */}
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              className="h-8 w-8 rounded-md border border-line font-bold disabled:opacity-30"
                              disabled={r.slots <= 1}
                              aria-label={`מקום אחד פחות ל־${r.label}`}
                              onClick={() => bump(r.label, -1)}
                            >
                              −
                            </button>
                            <span className="w-8 text-center font-semibold">{heNum(r.slots)}</span>
                            <button
                              type="button"
                              className="h-8 w-8 rounded-md border border-line font-bold disabled:opacity-30"
                              disabled={!lay.empty}
                              aria-label={`עוד מקום ל־${r.label}`}
                              onClick={() => bump(r.label, 1)}
                            >
                              +
                            </button>
                            {extra[r.label] ? <span className="text-xs text-action-ink">({extra[r.label]! > 0 ? "+" : "−"}{heNum(Math.abs(extra[r.label]!))})</span> : null}
                          </div>
                        </td>
                        <td className="px-3 py-1">{heNum(r.sheets)}</td>
                        <td className="px-3 py-1 font-semibold">{heNum(r.produced)}</td>
                        <td className={`px-3 py-1 ${r.excess < 0 ? "font-bold text-late-ink" : r.excess ? "text-hold-ink" : "text-muted"}`}>
                          {r.excess < 0 ? `חסר ${heNum(-r.excess)}` : r.excess ? `+${heNum(r.excess)}` : "—"}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ))}
          <div>
            {extraError ? <p className="mb-2 text-sm font-semibold text-late-ink">{extraError}</p> : null}
            <BarButton tone="deep" disabled={busy || Boolean(extraError)} onClick={() => void apply()}>
              {busy ? "משבץ…" : plan.layouts.length > 1 ? `החל שיבוץ (${plan.layouts.length} סטים)` : "החל שיבוץ"}
            </BarButton>
          </div>
        </>
      )}
    </section>
  );
}

/** אותה פלטה כמו SHEET_TONES בכרטיס הפקע (rules/job-card.ts): הועתקה ולא יובאה כי ייבוא של rules/job-card כאן מפצל chunk חדש; בדיקה (sheet-legend.test.ts) מוודאת שהן זהות */
const TONES = ["bg-action/25 text-title", "bg-run text-run-ink", "bg-wait text-title", "bg-setup text-title", "bg-hold text-hold-ink", "bg-action-tint text-action-ink"];
