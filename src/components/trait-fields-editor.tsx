/**
 * ניהול → שלבים → "שדות מאפיינים": השדות שממלאים בהוראות של השלב (כמו "מאפיינים לצעדים" במערכת הישנה).
 * לכל שדה: שם, סוג (טקסט / מספר / רשימה / בחירה ממחסן), אפשרויות לרשימה, המחסן, ו"עובד יכול לשנות".
 * הוספה, הסרה, סדר בגרירה (בעלים 2.11.2026: במקום חצים); שמירה בשרת. "חזרה לברירת המחדל" — השדות שבקוד. שדה שהוסר לא מוחק ערכים שכבר נשמרו בפקעות.
 */
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { listTraitFields, resetTraitFields, saveTraitFields } from "@/lib/mes/api/trait-fields";
import type { TraitControl, TraitField, TraitStore } from "@/lib/mes/traits";

const CONTROL_LABEL: Record<TraitControl, string> = { text: "טקסט", number: "מספר", combo: "רשימה (combo)", store: "בחירה ממחסן" };
const STORE_LABEL: Record<TraitStore, string> = { pantone: "מחסן צבע — פנטונים", die: "מחסן מבלטים — DOT", place: "מיקומי מבלטים (מהקובץ, אפשר להקליד)" };

/** שדה בעריכה: האפשרויות כטקסט (שורה לכל אפשרות) עד השמירה */
type Draft = TraitField & { optionsText: string; id: string };

const toDraft = (f: TraitField): Draft => ({ ...f, optionsText: (f.options ?? []).join("\n"), id: f.key || crypto.randomUUID() });

/** גרירה ליד הקצה של הרשימה גוללת אותה: הרשימה ארוכה מהחלון */
const SCROLL_EDGE = 56;
const SCROLL_STEP = 10;

export function TraitFieldsDialog({ centerId, name, onClose, onSaved }: { centerId: string; name: string; onClose: () => void; onSaved: (text: string) => void }) {
  const [fields, setFields] = useState<Draft[] | null>(null);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pointerY = useRef(0);

  useEffect(() => {
    void listTraitFields().then((res) => {
      if (!res.ok) return setError(res.error);
      const stage = res.data.find((s) => s.centerId === centerId);
      setFields((stage?.fields ?? []).map(toDraft));
      setCustom(Boolean(stage?.custom));
    });
  }, [centerId]);

  const patch = (id: string, change: Partial<Draft>) => setFields((cur) => (cur ?? []).map((f) => (f.id === id ? { ...f, ...change } : f)));
  const move = (index: number, by: -1 | 1) =>
    setFields((cur) => {
      const next = [...(cur ?? [])];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item!);
      return next;
    });

  // גרירה עם pointer events: עכבר וגם אצבע, כמו בסדר העבודה בתחנה
  const placeAt = useCallback((id: string, y: number) => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []).filter((row) => row.dataset.field !== id);
    let index = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    if (index < 0) index = rows.length;
    setFields((cur) => {
      const dragged = cur?.find((f) => f.id === id);
      if (!cur || !dragged) return cur;
      const rest = cur.filter((f) => f.id !== id);
      const next = [...rest.slice(0, index), dragged, ...rest.slice(index)];
      return next.some((f, i) => f.id !== cur[i]?.id) ? next : cur;
    });
  }, []);

  useEffect(() => {
    if (!dragId) return;
    let frame = requestAnimationFrame(function tick() {
      const box = listRef.current;
      if (box) {
        const { top, bottom } = box.getBoundingClientRect();
        const by = pointerY.current < top + SCROLL_EDGE ? -SCROLL_STEP : pointerY.current > bottom - SCROLL_EDGE ? SCROLL_STEP : 0;
        if (by) {
          box.scrollTop += by;
          placeAt(dragId, pointerY.current);
        }
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragId, placeAt]);

  async function save() {
    if (!fields) return;
    setBusy(true);
    setError("");
    const res = await saveTraitFields({
      data: {
        centerId,
        fields: fields.map((f) => ({
          key: f.key,
          label: f.label,
          control: f.control,
          options: f.optionsText.split(/\n|,/).map((o) => o.trim()).filter(Boolean),
          store: f.store,
          workerEdit: Boolean(f.workerEdit),
        })),
      },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onSaved(`שדות המאפיינים של ${name} נשמרו (${res.data.length})`);
  }

  async function reset() {
    setBusy(true);
    const res = await resetTraitFields({ data: { centerId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onSaved(`שדות המאפיינים של ${name} חזרו לברירת המחדל`);
  }

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label={`שדות מאפיינים · ${name}`}>
      <section className="grid max-h-[88vh] w-full max-w-3xl grid-rows-[auto_1fr_auto] overflow-hidden rounded-xl border border-line bg-card">
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h2 className="text-lg font-bold text-title">שדות מאפיינים · {name}</h2>
            <p className="text-sm text-muted">
              {custom ? "השדות נערכו במפעל." : "ברירת המחדל של המערכת."} עובד שמורשה לתחנה משנה רק שדות שמסומנים "עובד יכול לשנות"; מנהל וקדם־דפוס — הכל. גוררים בידית (⋮⋮) כדי לשנות את הסדר.
            </p>
          </div>
          <button type="button" className="font-semibold text-action-ink" onClick={onClose}>
            סגור
          </button>
        </header>
        <div ref={listRef} className="grid content-start gap-2 overflow-auto p-4">
          <Note text={error} />
          {!fields ? <p className="text-sm text-muted">טוען…</p> : null}
          {fields?.length === 0 ? <p className="text-sm text-muted">אין שדות לשלב. מוסיפים עם "שדה חדש".</p> : null}
          {fields?.map((f, i) => (
            <article
              key={f.id}
              data-field={f.id}
              className={`flex items-stretch rounded-lg border bg-card transition-shadow ${dragId === f.id ? "border-action shadow-lg ring-2 ring-action/30" : "border-line"}`}
              aria-label={`שדה ${f.label || i + 1}`}
            >
              <button
                type="button"
                aria-label={`גרירת השדה ${f.label || i + 1}`}
                title="גרירה לשינוי הסדר"
                className="grid w-9 shrink-0 cursor-grab touch-none select-none place-items-center rounded-s-lg bg-paper text-muted hover:text-title active:cursor-grabbing"
                onPointerDown={(e) => {
                  if (e.button) return;
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  pointerY.current = e.clientY;
                  setDragId(f.id);
                }}
                onPointerMove={(e) => {
                  if (dragId !== f.id) return;
                  pointerY.current = e.clientY;
                  placeAt(f.id, e.clientY);
                }}
                onPointerUp={() => setDragId(null)}
                onPointerCancel={() => setDragId(null)}
                onKeyDown={(e) => {
                  // במקלדת: החצים על הידית מזיזים שורה
                  const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                  if (!by || i + by < 0 || i + by >= fields.length) return;
                  e.preventDefault();
                  const handle = e.currentTarget;
                  move(i, by as -1 | 1);
                  requestAnimationFrame(() => handle.focus());
                }}
              >
                <GripVertical className="size-5" />
              </button>
              <div className="grid min-w-0 flex-1 gap-2 p-3">
                <div className="flex flex-wrap items-end gap-2">
                  <label className="grid min-w-40 flex-1 gap-1 text-xs font-semibold text-muted">
                    שם השדה
                    <input value={f.label} onChange={(e) => patch(f.id, { label: e.target.value })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm font-normal text-title" />
                  </label>
                  <label className="grid gap-1 text-xs font-semibold text-muted">
                    סוג
                    <select value={f.control} onChange={(e) => patch(f.id, { control: e.target.value as TraitControl, store: e.target.value === "store" ? (f.store ?? "pantone") : undefined })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm font-normal text-title">
                      {(Object.keys(CONTROL_LABEL) as TraitControl[]).map((c) => (
                        <option key={c} value={c}>
                          {CONTROL_LABEL[c]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {f.control === "store" ? (
                    <label className="grid gap-1 text-xs font-semibold text-muted">
                      מחסן
                      <select value={f.store ?? "pantone"} onChange={(e) => patch(f.id, { store: e.target.value as TraitStore })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm font-normal text-title">
                        {(Object.keys(STORE_LABEL) as TraitStore[]).map((s) => (
                          <option key={s} value={s}>
                            {STORE_LABEL[s]}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="flex h-10 items-center gap-2 text-sm">
                    <input type="checkbox" className="size-5" checked={Boolean(f.workerEdit)} onChange={(e) => patch(f.id, { workerEdit: e.target.checked })} />
                    עובד יכול לשנות
                  </label>
                  <button
                    type="button"
                    aria-label={`הסרת השדה ${f.label}`}
                    title={`הסרת השדה ${f.label}`}
                    onClick={() => setFields((cur) => (cur ?? []).filter((x) => x.id !== f.id))}
                    className="ms-auto grid size-10 place-items-center rounded-lg border border-late-ink/30 bg-card text-late-ink hover:bg-late"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
                {f.control === "combo" || (f.control === "text" && f.optionsText) ? (
                  <label className="grid gap-1 text-xs font-semibold text-muted">
                    {f.control === "combo" ? "אפשרויות — שורה לכל אפשרות" : "הצעות להקלדה — שורה לכל הצעה"}
                    <textarea rows={3} value={f.optionsText} onChange={(e) => patch(f.id, { optionsText: e.target.value })} className="rounded-lg border border-line bg-card px-2 py-1.5 text-sm font-normal text-title" />
                  </label>
                ) : null}
              </div>
            </article>
          ))}
        </div>
        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
          <BarButton disabled={busy || !fields} onClick={() => void save()}>
            שמירת השדות
          </BarButton>
          <BarButton tone="ghost" disabled={!fields} onClick={() => setFields((cur) => [...(cur ?? []), toDraft({ key: "", label: "", control: "text", workerEdit: false })])}>
            <Plus className="size-4" />
            שדה חדש
          </BarButton>
          {custom ? (
            <button type="button" disabled={busy} className="ms-auto text-sm font-semibold text-muted hover:text-hold-ink" onClick={() => void reset()}>
              חזרה לברירת המחדל
            </button>
          ) : null}
        </footer>
      </section>
    </div>
  );
}
