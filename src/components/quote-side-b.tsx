/**
 * צד B בהצעת מחיר (משתמש, 19.10.2026): בהצמדה דו־צדדית (דו״צ עם ח״צ E / גב אל גב) הצד השני הוא גיליון משלו —
 * נייר, הדפסה (צבעים, פרוצס, סוג צבע) וגימורים משלו, עם רמה ומחיר לכל תחנה. השורות בתמחור: "… · צד B" (מזהה b:…).
 */
import { SuggestInput } from "@/components/mes-ui";
import { DecimalInput } from "@/components/decimal-input";
import { DIFFICULTIES, grade, INKS, MOUNT_TYPES, mountType, paperOf, papersOf, SIDE_B_STEPS, STEPS, tonFor, type DifficultyId, type InkId, type QuoteCalc, type QuoteInput, type SideB, type SideBStep } from "@/lib/mes/quote";
import type { QuoteRuleView } from "@/lib/mes/quote-rules";
import { asOptions, GSMS } from "@/lib/mes/suggest";

const INPUT = "h-9 w-full rounded-md border border-line bg-card px-2 text-sm text-ink outline-none focus:border-action";
const SELECT = "h-9 w-full rounded-md border border-line bg-card px-1 text-sm";

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-0.5 text-xs text-muted">
      {label}
      {children}
    </label>
  );
}

export function SideBPanel({ form, side, priced, book, onChange }: { form: QuoteInput; side: SideB; priced: QuoteCalc; book: QuoteRuleView; onChange: (next: SideB) => void }) {
  const set = (partial: Partial<SideB>) => onChange({ ...side, ...partial });
  const type = MOUNT_TYPES.find((row) => row.id === mountType(form));
  const ton = side.tonManual ? side.ton : tonFor(book, side.paperId, side.gsm);
  return (
    <section className="grid gap-2 rounded-lg border border-action/50 bg-action-tint/40 p-3" aria-label="צד B">
      <p className="text-sm font-bold text-title">
        צד B · {type?.name ?? "הצמדה"}
        <span className="ms-2 text-xs font-normal text-muted">גיליון משלו: נייר, הדפסה וגימורים. אחרי ההצמדה — תחנות צד A בלבד</span>
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <Cell label="נייר צד B">
          <select className={SELECT} value={side.paperId} onChange={(e) => set({ paperId: paperOf(e.target.value, book).id, tonManual: false })}>
            {papersOf(book).map((paper) => (
              <option key={paper.id} value={paper.id}>
                {paper.name}
              </option>
            ))}
          </select>
        </Cell>
        <Cell label="משקל צד B (גר׳)">
          <SuggestInput inputMode="numeric" value={String(side.gsm || "")} options={asOptions(GSMS, "משקלים נפוצים", 0)} onChange={(v) => set({ gsm: Number(v) })} inputClassName={INPUT} />
        </Cell>
        <Cell label={side.tonManual ? "מחיר לטון · ידני" : "מחיר לטון · מהמחירון"}>
          <DecimalInput className={`${INPUT} ${side.tonManual ? "border-action" : ""}`} value={ton} blankZero onValue={(n) => set({ ton: n, tonManual: true })} />
        </Cell>
        <Cell label="צבעים צד B">
          <SuggestInput inputMode="numeric" value={String(side.colors || "")} options={asOptions(["1", "2", "4", "5", "6"], "צבעים", 0)} onChange={(v) => set({ colors: Number(v) })} inputClassName={INPUT} />
        </Cell>
        <Cell label="פנטונים צד B">
          <input className={INPUT} inputMode="numeric" aria-label="מספר צבעי פנטון צד B" value={side.pantones || ""} onChange={(e) => set({ pantones: Math.min(12, Math.max(0, Math.round(Number(e.target.value) || 0))) })} />
        </Cell>
        <label className="flex h-9 items-center gap-1.5 self-end text-sm">
          <input type="checkbox" className="size-4" checked={side.process} onChange={(e) => set({ process: e.target.checked })} />
          פרוצס
        </label>
        <Cell label="צבע צד B">
          <select aria-label="סוג צבע צד B" className={SELECT} value={side.ink} onChange={(e) => set({ ink: e.target.value as InkId })}>
            <option value="">רגיל</option>
            {(book.inks ?? INKS).map((ink) => (
              <option key={ink.id} value={ink.id}>
                {ink.name}
              </option>
            ))}
          </select>
        </Cell>
      </div>
      <div className="grid gap-1 sm:grid-cols-2 2xl:grid-cols-3">
        {SIDE_B_STEPS.map((id) => {
          const step = STEPS.find((row) => row.id === id)!;
          const on = side.steps[id];
          const line = priced.lines.find((row) => row.id === `b:${id}`);
          const info = priced.levelsB.find((row) => row.stepId === id);
          const manual = side.prices[id];
          return (
            <div key={id} className={`flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1 text-sm ${on ? "border-line bg-card" : "border-transparent text-muted"}`}>
              <label className="flex min-w-24 items-center gap-2">
                <input type="checkbox" className="size-4" aria-label={`${step.label} צד B`} checked={on} onChange={(e) => set({ steps: { ...side.steps, [id]: e.target.checked } as Record<SideBStep, boolean> })} />
                {step.label}
              </label>
              {on && info ? (
                <select
                  aria-label={`דרגת קושי ${step.label} צד B`}
                  title={info.why ? `אוטומטי: ${info.why}` : "אוטומטי"}
                  className={`h-8 rounded-md border bg-paper px-1 ${info.manual ? "border-action font-semibold" : "border-line"}`}
                  value={side.levels[id] ?? ""}
                  onChange={(e) => {
                    const next = { ...side.levels };
                    if (e.target.value) next[id] = e.target.value as DifficultyId;
                    else delete next[id];
                    set({ levels: next });
                  }}
                >
                  <option value="">{`אוטו׳ · ${grade(info.auto).name}`}</option>
                  {DIFFICULTIES.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {on ? (
                <span className="ms-auto flex items-center gap-1">
                  {line?.missing ? <span className="text-xs font-semibold text-hold-ink">חסר</span> : null}
                  <DecimalInput
                    aria-label={`מחיר ל${step.label} צד B`}
                    title="סכום ידני קבוע לכל הכמויות. ריק — לפי המחירון"
                    className={`h-8 w-24 rounded-md border px-2 text-left text-sm text-ink ${manual != null ? "border-action" : "border-line bg-paper"}`}
                    value={manual ?? line?.amount ?? 0}
                    onValue={(_, text) => {
                      const raw = text.trim();
                      const next = { ...side.prices };
                      if (!raw) delete next[id];
                      else {
                        const n = Number(raw);
                        if (!Number.isFinite(n) || n < 0) return;
                        next[id] = Math.round(n * 100) / 100;
                      }
                      set({ prices: next });
                    }}
                  />
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
