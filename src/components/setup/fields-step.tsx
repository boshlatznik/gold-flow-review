/**
 * אשף ההקמה — שלב "שדות לכל תחנה" (the owner 9.12: "אתה תציע את מה שאצלי היום, אבל יש אופציה להוספה או הסרה").
 * לשונית לכל תחנה שנשארה בשלב 3; בכל לשונית ההצעה (השדות בפועל של מפעל הייחוס, proposeStationFields): גרירה לסידור, שינוי שם,
 * סוג (טקסט / מספר / רשימה / כן־לא / מחסן), "העובד יכול לשנות", הסרה ×, "+ שדה", "חזרה להצעה המקורית".
 * שמירה: saveTraitFields הקיים לכל תחנה, למפעל החדש בלבד. אין כאן מודל שדות שני.
 */
import { GripVertical, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { saveTraitFields } from "@/lib/mes/api/trait-fields";
import { proposeStationFields, type FieldsProposal } from "@/lib/mes/api/setup-fields";
import { controlOf, kindOf, type SetupKind } from "@/lib/mes/rules/setup-fields";
import type { TraitField, TraitStore } from "@/lib/mes/traits";
import { useT } from "@/lib/i18n";

/**
 * props: plantId / lang — כמו שהאשף קורא (המפעל נקבע בשרת מהמשתמש; השפה נקבעת ב־useT), centerIds — רק התחנות האלה (בלי: כל התחנות הפעילות),
 * onSaved — אחרי ששדות כל התחנות נשמרו; onBack — חזרה לשלב הקודם
 */
export type FieldsStepProps = { plantId?: string; lang?: string; centerIds?: string[]; onSaved?: (savedStations: number) => void; onBack?: () => void };

type Draft = { id: string; key: string; label: string; kind: SetupKind; store: TraitStore; optionsText: string; workerEdit: boolean; spec?: TraitField["spec"] };

const KINDS: SetupKind[] = ["text", "number", "list", "yesno", "store"];
const STORES: TraitStore[] = ["pantone", "die", "place"];
const SCROLL_EDGE = 56;

const toDraft = (f: TraitField): Draft => ({
  id: f.key || crypto.randomUUID(),
  key: f.key,
  label: f.label,
  kind: kindOf(f),
  store: f.store ?? "pantone",
  optionsText: (f.options ?? []).join("\n"),
  workerEdit: Boolean(f.workerEdit),
  spec: f.spec,
});

const optionsOf = (d: Draft) => d.optionsText.split(/\n|,/).map((o) => o.trim()).filter(Boolean);

export function FieldsStep({ centerIds, onSaved, onBack }: FieldsStepProps) {
  const { t } = useT();
  const [proposal, setProposal] = useState<FieldsProposal | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft[]>>({});
  const [active, setActive] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pointerY = useRef(0);
  const idsKey = centerIds ? centerIds.join("|") : "*";
  const [savedNote, setSavedNote] = useState(false);

  useEffect(() => {
    let live = true;
    void proposeStationFields({ data: { centerIds: centerIds ?? null } }).then((res) => {
      if (!live) return;
      if (!res.ok) return setError(res.error);
      setProposal(res.data);
      setDrafts(Object.fromEntries(res.data.stations.map((s) => [s.centerId, s.fields.map(toDraft)])));
      setActive((cur) => (res.data.stations.some((s) => s.centerId === cur) ? cur : (res.data.stations[0]?.centerId ?? "")));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  const fields = drafts[active] ?? [];
  const setFields = useCallback((fn: (cur: Draft[]) => Draft[]) => setDrafts((all) => ({ ...all, [active]: fn(all[active] ?? []) })), [active]);
  const patch = (id: string, change: Partial<Draft>) => setFields((cur) => cur.map((f) => (f.id === id ? { ...f, ...change } : f)));

  const placeAt = useCallback(
    (id: string, y: number) => {
      const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []).filter((row) => row.dataset.field !== id);
      let index = rows.findIndex((row) => y < row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2);
      if (index < 0) index = rows.length;
      setFields((cur) => {
        const dragged = cur.find((f) => f.id === id);
        if (!dragged) return cur;
        const rest = cur.filter((f) => f.id !== id);
        const next = [...rest.slice(0, index), dragged, ...rest.slice(index)];
        return next.some((f, i) => f.id !== cur[i]?.id) ? next : cur;
      });
    },
    [setFields],
  );

  useEffect(() => {
    if (!dragId) return;
    let frame = requestAnimationFrame(function tick() {
      const box = listRef.current;
      if (box) {
        const { top, bottom } = box.getBoundingClientRect();
        const by = pointerY.current < top + SCROLL_EDGE ? -10 : pointerY.current > bottom - SCROLL_EDGE ? 10 : 0;
        if (by) {
          box.scrollTop += by;
          placeAt(dragId, pointerY.current);
        }
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragId, placeAt]);

  const stationName = (id: string) => proposal?.stations.find((s) => s.centerId === id)?.name ?? id;

  function problem(): string {
    for (const s of proposal?.stations ?? []) {
      const seen = new Set<string>();
      for (const f of drafts[s.centerId] ?? []) {
        const name = f.label.trim().replace(/\s+/g, " ");
        if (!name) return t("sf.needName", { station: s.name });
        if (seen.has(name)) return t("sf.dupName", { name, station: s.name });
        seen.add(name);
        if (f.kind === "list" && !optionsOf(f).length) return t("sf.needOptions", { name });
      }
    }
    return "";
  }

  async function save() {
    const bad = problem();
    if (bad) return setError(bad);
    setBusy(true);
    setError("");
    let saved = 0;
    for (const s of proposal?.stations ?? []) {
      const res = await saveTraitFields({
        data: {
          centerId: s.centerId,
          fields: (drafts[s.centerId] ?? []).map((d) => {
            const c = controlOf(d.kind, optionsOf(d), d.store);
            return { key: d.key, label: d.label, control: c.control, options: c.options, store: c.store, workerEdit: d.workerEdit };
          }),
        },
      });
      if (!res.ok) {
        setBusy(false);
        return setError(res.error);
      }
      saved += 1;
    }
    setBusy(false);
    setSavedNote(true);
    onSaved?.(saved);
  }

  const reset = () => {
    const original = proposal?.stations.find((s) => s.centerId === active)?.fields ?? [];
    setFields(() => original.map(toDraft));
    setError("");
  };

  const sel = "h-11 rounded-lg border border-line bg-card px-2 text-sm font-normal text-title";
  return (
    <section className="grid gap-3" aria-label={t("sf.title")}>
      <header>
        <h2 className="text-lg font-bold text-title">{t("sf.title")}</h2>
        <p className="text-sm text-muted">{proposal?.source === "reference" ? t("sf.hintReference") : t("sf.hintDefaults")}</p>
      </header>
      <Note text={error} />
      {savedNote && !error ? <p role="status" className="text-sm font-semibold text-ok-ink">{t("sf.saved")}</p> : null}
      {!proposal ? <p className="text-sm text-muted">{t("sf.loading")}</p> : null}
      <div role="tablist" aria-label={t("sf.tabs")} className="flex gap-1 overflow-x-auto border-b border-line">
        {proposal?.stations.map((s) => (
          <button
            key={s.centerId}
            type="button"
            role="tab"
            aria-selected={s.centerId === active}
            onClick={() => setActive(s.centerId)}
            className={`shrink-0 rounded-t-lg border-b-2 px-3 py-2 text-sm font-semibold ${s.centerId === active ? "border-action text-title" : "border-transparent text-muted hover:text-title"}`}
          >
            {s.name} · {(drafts[s.centerId] ?? []).length}
          </button>
        ))}
      </div>
      <div ref={listRef} role="tabpanel" className="grid max-h-[60vh] content-start gap-2 overflow-auto">
        {proposal && fields.length === 0 ? <p className="text-sm text-muted">{t("sf.empty")}</p> : null}
        {fields.map((f, i) => (
          <article key={f.id} data-field={f.id} aria-label={f.label || String(i + 1)} className={`flex items-stretch rounded-lg border bg-card ${dragId === f.id ? "border-action shadow-lg ring-2 ring-action/30" : "border-line"}`}>
            <button
              type="button"
              aria-label={t("sf.drag", { name: f.label || String(i + 1) })}
              className="grid w-11 shrink-0 cursor-grab touch-none select-none place-items-center rounded-s-lg bg-paper text-muted hover:text-title active:cursor-grabbing"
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
                const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (!by || i + by < 0 || i + by >= fields.length) return;
                e.preventDefault();
                const handle = e.currentTarget;
                setFields((cur) => {
                  const next = [...cur];
                  const [item] = next.splice(i, 1);
                  next.splice(i + by, 0, item!);
                  return next;
                });
                requestAnimationFrame(() => handle.focus());
              }}
            >
              <GripVertical className="size-5" />
            </button>
            <div className="grid min-w-0 flex-1 gap-2 p-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid w-full min-w-0 gap-1 text-xs font-semibold text-muted sm:w-auto sm:min-w-40 sm:flex-1">
                  {t("sf.name")}
                  <input value={f.label} onChange={(e) => patch(f.id, { label: e.target.value })} className={sel} />
                </label>
                <label className="grid gap-1 text-xs font-semibold text-muted">
                  {t("sf.type")}
                  <select value={f.kind} onChange={(e) => patch(f.id, { kind: e.target.value as SetupKind })} className={sel}>
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t(`sf.type.${k}` as const)}
                      </option>
                    ))}
                  </select>
                </label>
                {f.kind === "store" ? (
                  <label className="grid gap-1 text-xs font-semibold text-muted">
                    {t("sf.store")}
                    <select value={f.store} onChange={(e) => patch(f.id, { store: e.target.value as TraitStore })} className={sel}>
                      {STORES.map((s) => (
                        <option key={s} value={s}>
                          {t(`sf.store.${s}` as const)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="flex h-11 items-center gap-2 text-sm">
                  <input type="checkbox" className="size-6" checked={f.workerEdit} onChange={(e) => patch(f.id, { workerEdit: e.target.checked })} />
                  {t("sf.worker")}
                </label>
                <button
                  type="button"
                  aria-label={t("sf.remove", { name: f.label })}
                  title={t("sf.remove", { name: f.label })}
                  onClick={() => setFields((cur) => cur.filter((x) => x.id !== f.id))}
                  className="ms-auto grid size-11 place-items-center rounded-lg border border-late-ink/30 bg-card text-late-ink hover:bg-late"
                >
                  <Trash2 className="size-4" />
                </button>
              </div>
              {f.kind === "list" ? (
                <label className="grid gap-1 text-xs font-semibold text-muted">
                  {t("sf.options")}
                  <textarea rows={3} value={f.optionsText} onChange={(e) => patch(f.id, { optionsText: e.target.value })} className="rounded-lg border border-line bg-card px-2 py-1.5 text-sm font-normal text-title" />
                </label>
              ) : null}
            </div>
          </article>
        ))}
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {onBack ? (
          <BarButton tone="ghost" disabled={busy} onClick={onBack}>
            {t("sf.back")}
          </BarButton>
        ) : null}
        <BarButton tone="ghost" disabled={!proposal || !active} onClick={() => setFields((cur) => [...cur, toDraft({ key: "", label: "", control: "text", workerEdit: false })])}>
          <Plus className="size-4" />
          {t("sf.add")}
        </BarButton>
        <button type="button" disabled={!proposal || busy} className="min-h-11 text-sm font-semibold text-muted hover:text-hold-ink" onClick={reset}>
          {t("sf.reset")}
        </button>
        <span className="ms-auto">
          <BarButton disabled={busy || !proposal} onClick={() => void save()}>
            {busy ? t("sf.saving") : t("sf.save")}
          </BarButton>
        </span>
      </footer>
    </section>
  );
}
