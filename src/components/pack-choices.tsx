/**
 * חלונות הבחירה של תמחור אריזה — משותפים לדף הסוכן (routes/p.$token.tsx) ולמפעל הניסיון (routes/trial.pack.tsx). בעלים,
 * 24.10: "לחיצה על כל אחד תפתח אפשרות בחירה" ו"צריך להיות אלגוריתם מפעל ניסיון אחד, עם כל הפונקציות שנבנו".
 * • ChoiceSheet — חלון מלמטה: כותרת, תוכן, סגירה בלחיצה מחוץ לחלון או ב־✕.
 * • SheetOptions — הבחירות בחלון: שורה גדולה לכל אחת, הנבחרת מסומנת.
 * • QtySheet — הכמויות: מוצעות (דלוק / כבוי, לפחות אחת, עד max) וכמות אחרת מוקלדת. הטקסטים בשפת הדף.
 * • AtlasPicker — האטלס: צלמית לכל סוג (קו הסכין במידות ברירת המחדל) ושמו הקצר; בחירה → מזינים מידות.
 */
import { useState, type ReactNode } from "react";
import { DIE_CSS, type AtlasText, type QtyText } from "@/lib/mes/rules/pack";

export function ChoiceSheet({ title, onClose, children, closeLabel = "סגירה" }: { title: string; onClose: () => void; children: ReactNode; closeLabel?: string }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="max-h-[85dvh] w-full max-w-[480px] overflow-y-auto rounded-t-[28px] bg-white px-5 pb-6 pt-4 text-[#111]" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[20px] font-bold">{title}</h2>
          <button type="button" aria-label={closeLabel} className="grid size-10 place-items-center rounded-full border border-[#ddd] text-[18px]" onClick={onClose}>
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function SheetOptions({ label, options, value, onPick }: { label: string; options: { id: string; name: string }[]; value: string; onPick: (id: string) => void }) {
  return (
    <div className="grid gap-2" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={`flex min-h-12 items-center justify-between rounded-2xl border-[1.5px] px-4 py-3 text-start text-[17px] ${value === o.id ? "border-[#c39540] bg-[#fbf6ea] font-semibold" : "border-[#e7e2d6] bg-white"}`} onClick={() => onPick(o.id)}>
          {o.name}
          {value === o.id ? <span aria-hidden="true">✓</span> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * החלון של הכמויות. tiers — מה שנבחר; onChange — הרשימה החדשה (ממוינת). כמות מוקלדת: 100 ומעלה. format — המספר בשפת הדף.
 */
export function QtySheet({ text, presets, tiers, max, format, onChange, onClose }: { text: QtyText; presets: number[]; tiers: number[]; max: number; format: (n: number) => string; onChange: (tiers: number[]) => void; onClose: () => void }) {
  const [other, setOther] = useState("");
  const toggle = (q: number) => {
    if (tiers.includes(q)) {
      if (tiers.length > 1) onChange(tiers.filter((x) => x !== q));
    } else if (tiers.length < max) onChange([...tiers, q].sort((a, b) => a - b));
  };
  const addOther = () => {
    const q = Math.round(Number(other.replace(/[,\s]/g, "")));
    if (q >= 100 && !tiers.includes(q)) toggle(q);
    setOther("");
  };
  return (
    <ChoiceSheet title={text.title} onClose={onClose} closeLabel={text.close}>
      <p className="mb-2 text-[14px] text-[#777]">{text.hint(max)}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={text.suggested}>
        {[...new Set([...presets, ...tiers])]
          .sort((a, b) => a - b)
          .map((q) => (
            <button
              key={q}
              type="button"
              aria-pressed={tiers.includes(q)}
              disabled={tiers.includes(q) ? tiers.length <= 1 : tiers.length >= max}
              className={`rounded-full border-[1.5px] px-4 py-2 text-[15px] tabular-nums disabled:opacity-40 ${tiers.includes(q) ? "border-[#c39540] bg-[#fbf6ea] font-semibold" : "border-[#e7e2d6] bg-white"}`}
              onClick={() => toggle(q)}
            >
              {format(q)}
            </button>
          ))}
      </div>
      <div className="mt-3 flex gap-2">
        <input
          inputMode="numeric"
          aria-label={text.other}
          placeholder={text.other}
          className="h-12 min-w-0 flex-1 rounded-xl border border-[#e7e2d6] px-3 text-[16px]"
          value={other}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addOther()}
        />
        <button type="button" disabled={tiers.length >= max} className="h-12 rounded-xl border-[1.5px] border-[#ddd] bg-white px-4 text-[15px] disabled:opacity-40" onClick={addOther}>
          {text.add}
        </button>
      </div>
      <button type="button" className="mt-4 h-12 w-full rounded-2xl bg-[#111] text-[16px] font-semibold text-white" onClick={onClose}>
        {text.done}
      </button>
    </ChoiceSheet>
  );
}

export function AtlasPicker({ text, styles, onPick, onClose }: { text: AtlasText; styles: { id: string; name: string; short: string; svg: string }[]; onPick: (id: string) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-white text-[#111]" role="dialog" aria-modal="true" aria-label={text.title}>
      <style>{DIE_CSS}</style>
      <div className="mx-auto grid w-full max-w-[480px] gap-4 px-5 pb-8 pt-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-[24px] font-bold">{text.title}</h2>
            <p className="text-[14px] text-[#777]">{text.hint}</p>
          </div>
          <button type="button" aria-label={text.close} className="grid size-11 place-items-center rounded-full border border-[#ddd] text-[20px]" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {styles.map((s) => (
            <button key={s.id} type="button" aria-label={s.short} title={s.name} className="die grid content-start gap-1 rounded-2xl border-[1.5px] border-[#e7e2d6] bg-white p-2 text-start active:border-[#c39540]" onClick={() => onPick(s.id)}>
              <span className="thumb grid h-[120px] place-items-center overflow-hidden rounded-xl bg-[#faf8f3] p-1" dangerouslySetInnerHTML={{ __html: s.svg }} />
              <b className="text-[14px] leading-tight">{s.short}</b>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
