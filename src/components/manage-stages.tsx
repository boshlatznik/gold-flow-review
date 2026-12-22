/**
 * ניהול → שלבים.
 *
 * שלוש עמודות, כמו במסך הניתוב. כל שלב הוא כרטיס: שם (עריכה במקום), כמה פקעות בתור ובעבודה,
 * המכונות שלו (הוספה, שינוי שם, העברה לשלב אחר, השבתה והחזרה), מדפסת ברירת מחדל, תוויות מיכל,
 * סדר בגרירה, גם לעמודה אחרת (בעלים 2.11.2026: במקום חצים), והסרה מהרשימה. שלבים שהוסרו נשמרים למטה עם "החזרה".
 * כל פעולה נבדקת בשרת; כשמשהו חסום מוצגת הסיבה המדויקת.
 */
import { Check, ChevronDown, ChevronUp, GripVertical, ListChecks, Pencil, Plus, Search, Tag, Trash2, Undo2, X } from "lucide-react";
import { TraitFieldsDialog } from "@/components/trait-fields-editor";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { BarButton, Note, SuggestInput, useProfile, useReloadPlant } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import {
  createMachine,
  createStage,
  deleteStage,
  listStageSetup,
  reorderStages,
  setMachinePartner,
  setStageActive,
  updateMachine,
  updateStage,
  type StageCard,
  type StageSetup,
} from "@/lib/mes/api";

/** הספקים (ניהול ← ספקים ולקוחות), לבחירת "המכונה היא ספק חיצוני" בכל מכונה (בעלים 10.11) */
const SuppliersCtx = createContext<{ id: string; name: string }[]>([]);
import { useT } from "@/lib/i18n";
import { StageKindPicker } from "@/components/stage-kind-picker";
import type { StageKind } from "@/lib/mes/catalog";
import { SHIP_STAGE } from "@/lib/mes/catalog";
import { setMachinePrinter, setStationPrinter } from "@/lib/mes/printer-api";
import { asOptions, MACHINES } from "@/lib/mes/suggest";

const COLUMNS: { id: 0 | 1 | 2; label: string }[] = [
  { id: 0, label: "עמודה ימנית" },
  { id: 1, label: "עמודה אמצעית" },
  { id: 2, label: "עמודה שמאלית" },
];

type Result = { ok: true } | { ok: false; error: string };

/** גרירה: הכרטיס נשאר במקומו עד שעוזבים, וקו זהב מראה לאן הוא ינחת (לפני before; null = בסוף העמודה) */
type Drag = { id: string; x: number; y: number; column: 0 | 1 | 2; before: string | null };

/** גרירה ליד קצה המסך גוללת אותו: בטאבלט העמודות אחת מתחת לשנייה */
const SCROLL_TOP = 90;
const SCROLL_BOTTOM = 60;
const SCROLL_STEP = 12;

/** העמודה הקרובה לאצבע, ובתוכה הכרטיס שהאצבע מעל חציו העליון */
function dropAt(root: HTMLElement | null, id: string, x: number, y: number): Pick<Drag, "column" | "before"> | null {
  let best: HTMLElement | null = null;
  let bestGap = Infinity;
  for (const col of root?.querySelectorAll<HTMLElement>("[data-column]") ?? []) {
    const rect = col.getBoundingClientRect();
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    if (dx * dx + dy * dy < bestGap) {
      bestGap = dx * dx + dy * dy;
      best = col;
    }
  }
  if (!best) return null;
  const rows = Array.from(best.querySelectorAll<HTMLElement>("[data-stage]")).filter((row) => row.dataset.stage !== id);
  const next = rows.find((row) => {
    const rect = row.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  return { column: Number(best.dataset.column) as 0 | 1 | 2, before: next?.dataset.stage ?? null };
}

export function StagesManager() {
  const reloadPlant = useReloadPlant();
  const [setup, setSetup] = useState<StageSetup | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState("");
  const [drag, setDrag] = useState<Drag | null>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });

  const load = useCallback(async () => {
    const res = await listStageSetup();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSetup(res.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** פעולה: שרת → רענון המסך ושל כל האתר (השלבים בכל המסכים) → הודעה */
  async function run(action: () => Promise<Result | { ok: true; data: unknown }>, success: string) {
    setBusy(true);
    setError("");
    setInfo("");
    const res = await action();
    if (!res.ok) {
      setBusy(false);
      setError(res.error);
      return false;
    }
    await Promise.all([load(), reloadPlant()]);
    setBusy(false);
    setInfo(success);
    return true;
  }

  const stages = setup?.stages ?? [];
  const active = stages.filter((s) => s.active);
  const removed = stages.filter((s) => !s.active);
  const q = filter.trim();
  const matches = (s: StageCard) => !q || s.name.includes(q) || s.machines.some((m) => m.name.toLowerCase().includes(q.toLowerCase()));

  /** הרשימה אם השלב ינחת שם; null כשזה אותו סדר */
  function placed(stage: StageCard, column: 0 | 1 | 2, before: string | null) {
    const rest = active.filter((s) => s.id !== stage.id);
    const at = before ? rest.findIndex((s) => s.id === before) : rest.length;
    const list = [...rest.slice(0, at), { ...stage, column }, ...rest.slice(at)];
    const shape = (l: StageCard[]) => COLUMNS.map((c) => l.filter((s) => s.column === c.id).map((s) => s.id).join()).join("|");
    return shape(list) === shape(active) ? null : list;
  }

  /** סדר חדש: מוצג מיד ונשלחת כל הרשימה; אם השרת דחה, חוזרים למה שבשרת */
  async function place(stage: StageCard, column: 0 | 1 | 2, before: string | null) {
    const list = placed(stage, column, before);
    if (!list) return;
    const order = [
      ...COLUMNS.flatMap((c) => list.filter((s) => s.column === c.id).map((s) => ({ id: s.id, column: c.id }))),
      ...removed.map((s) => ({ id: s.id, column: s.column })),
    ];
    setSetup((cur) => (cur ? { ...cur, stages: [...list, ...removed] } : cur));
    const ok = await run(() => reorderStages({ data: { order } }), column === stage.column ? `${stage.name} הוזז` : `${stage.name} עבר ל${COLUMNS[column]!.label}`);
    if (!ok) await load();
  }

  /** במקלדת: החצים על הידית. למעלה ולמטה בעמודה, ימינה ושמאלה לעמודה הסמוכה (לסוף שלה) */
  async function keyMove(stage: StageCard, key: string) {
    const col = active.filter((s) => s.column === stage.column);
    const index = col.findIndex((s) => s.id === stage.id);
    if (key === "ArrowUp" && index > 0) await place(stage, stage.column, col[index - 1]!.id);
    else if (key === "ArrowDown" && index < col.length - 1) await place(stage, stage.column, col[index + 2]?.id ?? null);
    else if (key === "ArrowRight" && stage.column > 0) await place(stage, (stage.column - 1) as 0 | 1, null);
    else if (key === "ArrowLeft" && stage.column < 2) await place(stage, (stage.column + 1) as 1 | 2, null);
    else return;
    columnsRef.current?.querySelector<HTMLElement>(`[data-stage="${stage.id}"] [data-grip]`)?.focus();
  }

  function dragStart(e: ReactPointerEvent<HTMLElement>, stage: StageCard) {
    if (busy || e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointer.current = { x: e.clientX, y: e.clientY };
    // מהמקום שלו: בלחיצה עוד אין קו
    const at = dropAt(columnsRef.current, stage.id, e.clientX, e.clientY) ?? { column: stage.column, before: null };
    setDrag({ id: stage.id, x: e.clientX, y: e.clientY, ...at });
    setInfo("");
  }

  function dragMove(e: ReactPointerEvent<HTMLElement>) {
    if (!drag) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    const at = dropAt(columnsRef.current, drag.id, e.clientX, e.clientY);
    if (at) setDrag({ ...drag, ...at, x: e.clientX, y: e.clientY });
  }

  function dragEnd(e: ReactPointerEvent<HTMLElement>, stage: StageCard) {
    if (!drag) return;
    const at = dropAt(columnsRef.current, drag.id, e.clientX, e.clientY);
    setDrag(null);
    if (at) void place(stage, at.column, at.before);
  }

  const dragId = drag?.id;
  useEffect(() => {
    if (!dragId) return;
    let frame = requestAnimationFrame(function tick() {
      const { x, y } = pointer.current;
      const by = y < SCROLL_TOP ? -SCROLL_STEP : y > window.innerHeight - SCROLL_BOTTOM ? SCROLL_STEP : 0;
      if (by) {
        window.scrollBy(0, by);
        const at = dropAt(columnsRef.current, dragId, x, y);
        if (at) setDrag((cur) => (cur ? { ...cur, ...at } : cur));
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragId]);

  const dragged = drag ? active.find((s) => s.id === drag.id) : undefined;
  /** הקו מופיע רק כשהנחיתה שם משנה משהו */
  const landing = drag && dragged && placed(dragged, drag.column, drag.before) ? drag : null;

  const totals = useMemo(
    () => ({
      machines: active.reduce((n, s) => n + s.machines.filter((m) => m.active).length, 0),
      queue: active.reduce((n, s) => n + s.queue, 0),
    }),
    [active],
  );

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold">שלבי ייצור</h2>
          <p className="text-sm text-muted">
            {active.length} שלבים פעילים · {totals.machines} מכונות · {totals.queue} פקעות בתור. הסדר כאן הוא הסדר במסך הניתוב ובזמן אמת. גוררים בידית (⋮⋮) כדי לשנות מקום או עמודה.
          </p>
        </div>
        <label className="flex h-11 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-action">
          <Search className="size-4 text-muted" aria-hidden />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="חיפוש שלב או מכונה" aria-label="חיפוש שלב או מכונה" className="w-44 bg-transparent text-sm outline-none" />
        </label>
        <BarButton onClick={() => setAdding((v) => !v)}>
          <Plus className="size-4" />
          שלב חדש
        </BarButton>
      </div>

      {adding ? (
        <NewStageForm
          busy={busy}
          onCancel={() => setAdding(false)}
          onCreate={async (name, column, boxLabels, kind) => {
            const ok = await run(() => createStage({ data: { name, column, boxLabels, kind } }), `השלב "${name}" נוסף ל${COLUMNS[column]!.label}`);
            if (ok) setAdding(false);
          }}
        />
      ) : null}

      {/* שעות העבודה של המפעל — פריט משלהן בהגדרות ← המפעל (‎?tab=workhours‎, חלופה A שלב 6), לאותם תפקידים */}

      {error ? (
        <p className="rounded-lg border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="alert">
          {error}
        </p>
      ) : (
        <Note text={info} />
      )}

      {!setup && !error ? (
        <div className="grid gap-3 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-48 animate-pulse rounded-xl bg-wait" />
          ))}
        </div>
      ) : null}

      {setup ? (
        <div ref={columnsRef} className="grid items-start gap-3 lg:grid-cols-3">
          {COLUMNS.map((col) => {
            const list = active.filter((s) => s.column === col.id);
            const shown = list.filter(matches);
            return (
              <section key={col.id} data-column={col.id} className={`relative grid min-w-0 gap-2 rounded-xl bg-wait/50 p-2 ${landing?.column === col.id ? "ring-2 ring-action/40" : ""}`} aria-label={col.label}>
                <h3 className="px-1 text-xs font-semibold text-muted">
                  {col.label} · {list.length}
                </h3>
                {shown.map((stage) => (
                  <SuppliersCtx.Provider key={stage.id} value={setup.suppliers}>
                  <StageCardView
                    key={stage.id}
                    stage={stage}
                    index={list.indexOf(stage)}
                    dragging={drag?.id === stage.id}
                    landing={landing?.column === col.id && landing.before === stage.id}
                    stages={active}
                    printers={setup.printers}
                    busy={busy}
                    open={openId === stage.id}
                    onToggle={() => setOpenId((cur) => (cur === stage.id ? "" : stage.id))}
                    onDragStart={(e) => dragStart(e, stage)}
                    onDragMove={dragMove}
                    onDragEnd={(e) => dragEnd(e, stage)}
                    onDragCancel={() => setDrag(null)}
                    onKeyMove={(key) => void keyMove(stage, key)}
                    run={run}
                  />
                  </SuppliersCtx.Provider>
                ))}
                {list.length === 0 ? <p className="px-1 py-4 text-center text-sm text-muted">אין שלבים בעמודה</p> : null}
                {list.length > 0 && shown.length === 0 ? <p className="px-1 py-2 text-center text-xs text-muted">אין התאמה לחיפוש</p> : null}
                {landing?.column === col.id && !landing.before ? <span data-landing className="absolute inset-x-2 bottom-0.5 h-1 rounded bg-action" aria-hidden /> : null}
              </section>
            );
          })}
        </div>
      ) : null}

      {drag && dragged ? (
        <span className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded-lg border border-action bg-card px-3 py-1.5 text-sm font-semibold shadow-lg" style={{ left: drag.x, top: drag.y - 8 }}>
          {dragged.name}
        </span>
      ) : null}

      {removed.length ? (
        <details className="rounded-xl border border-line bg-card p-3">
          <summary className="cursor-pointer text-sm font-semibold">שלבים שהוסרו מהרשימה ({removed.length})</summary>
          <p className="mt-1 text-xs text-muted">לא מופיעים בניתוב ובזמן אמת. ההיסטוריה שלהם נשמרת. אפשר להחזיר בכל רגע.</p>
          <ul className="mt-2 grid gap-1">
            {removed.map((stage) => (
              <li key={stage.id} className="flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-paper">
                <span className="flex-1 font-semibold text-muted">{stage.name}</span>
                {stage.history ? <span className="text-xs text-muted">{stage.history} פקעות בהיסטוריה</span> : null}
                <SmallButton busy={busy} onClick={() => void run(() => setStageActive({ data: { id: stage.id, active: true } }), `"${stage.name}" חזר לרשימה`)}>
                  <Undo2 className="size-4" />
                  החזרה לרשימה
                </SmallButton>
                {!stage.builtin && !stage.history && stage.machines.length === 0 ? (
                  <SmallButton busy={busy} danger onClick={() => void run(() => deleteStage({ data: stage.id }), `"${stage.name}" נמחק`)}>
                    <Trash2 className="size-4" />
                    מחיקה
                  </SmallButton>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function NewStageForm({ busy, onCreate, onCancel }: { busy: boolean; onCreate: (name: string, column: 0 | 1 | 2, boxLabels: boolean, kind: StageKind) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [column, setColumn] = useState<0 | 1 | 2>(1);
  const [boxLabels, setBoxLabels] = useState(false);
  const [kind, setKind] = useState<StageKind>("production");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      className="grid gap-3 rounded-xl border-2 border-action bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onCreate(name.trim(), column, boxLabels, kind);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
    >
      <h3 className="font-semibold">שלב חדש</h3>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="grid gap-1 text-sm">
          שם השלב
          <input
            ref={ref}
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            placeholder="למשל: צביעה, בקרת איכות, הטבעה"
            className="h-12 rounded-lg border border-line bg-card px-3 text-base outline-none focus:border-action"
            required
          />
        </label>
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1">מיקום במסך הניתוב</legend>
          <div className="flex gap-1">
            {COLUMNS.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={column === c.id}
                onClick={() => setColumn(c.id)}
                className={`h-12 rounded-lg border px-3 text-sm ${column === c.id ? "border-action bg-action/10 font-semibold" : "border-line"}`}
              >
                {c.label.replace("עמודה ", "")}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
      <StageKindPicker value={kind} onChange={setKind} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={boxLabels} onChange={(e) => setBoxLabels(e.target.checked)} />
        בשלב הזה מדפיסים תוויות מיכל
      </label>
      <div className="flex gap-2">
        <BarButton type="submit" disabled={busy || !name.trim()}>
          הוספת השלב
        </BarButton>
        <BarButton tone="ghost" onClick={onCancel}>
          ביטול
        </BarButton>
      </div>
    </form>
  );
}

function StageCardView({
  stage,
  index,
  dragging,
  landing,
  stages,
  printers,
  busy,
  open,
  onToggle,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
  onKeyMove,
  run,
}: {
  stage: StageCard;
  index: number;
  dragging: boolean;
  landing: boolean;
  stages: StageCard[];
  printers: { id: string; name: string }[];
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  onDragStart: (e: ReactPointerEvent<HTMLElement>) => void;
  onDragMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onDragEnd: (e: ReactPointerEvent<HTMLElement>) => void;
  onDragCancel: () => void;
  onKeyMove: (key: string) => void;
  run: (action: () => Promise<Result | { ok: true; data: unknown }>, success: string) => Promise<boolean>;
}) {
  const { t } = useT();
  // מדפסת השלב (שלט / מדבקות): לבעלים — רק תצוגה וקישור ל"מדפסות", העורך היחיד שלו (חלופה A שלב 3). מנהל קדם דפוס לא רואה את
  // "מדפסות" (בעלים בלבד) והשרת מתיר לו את מדפסת השלב (setStationPrinter, prepress) — לכן אצלו הבחירה נשארת כאן, כמו קודם
  const owner = hasRole(useProfile());
  const printerName = (id: string) => printers.find((p) => p.id === id)?.name ?? "";
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(stage.name);
  const [machineName, setMachineName] = useState("");
  /** חלון "שדות מאפיינים" של השלב */
  const [fieldsOpen, setFieldsOpen] = useState(false);
  useEffect(() => setName(stage.name), [stage.name]);

  const live = stage.machines.filter((m) => m.active);
  const retired = stage.machines.filter((m) => !m.active);
  const ship = stage.id === SHIP_STAGE || stage.kind === "ship";
  const removeBlock = ship
    ? "שלב חובה: כל פקע נגמרת בו"
    : stage.queue
      ? `יש ${stage.queue} פקעות פתוחות בשלב`
      : live.length
        ? `יש ${live.length} מכונות פעילות. מעבירים או משביתים קודם`
        : "";

  async function saveName() {
    const next = name.trim();
    if (!next || next === stage.name) {
      setEditing(false);
      setName(stage.name);
      return;
    }
    const ok = await run(() => updateStage({ data: { id: stage.id, name: next } }), `השם עודכן ל"${next}"`);
    if (ok) setEditing(false);
  }

  return (
    <article data-stage={stage.id} className={`relative min-w-0 rounded-xl border bg-card ${dragging ? "border-action opacity-50" : open ? "border-action shadow-sm" : "border-line"}`}>
      {landing ? <span data-landing className="absolute inset-x-0 -top-1.5 h-1 rounded bg-action" aria-hidden /> : null}
      <header className="flex items-stretch">
        <button
          type="button"
          data-grip
          aria-label={`גרירת השלב ${stage.name}`}
          title="גרירה לשינוי המקום או העמודה"
          className={`grid w-9 shrink-0 cursor-grab touch-none select-none place-items-center rounded-ss-xl bg-paper text-muted hover:text-title active:cursor-grabbing ${open ? "" : "rounded-es-xl"}`}
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragCancel}
          onKeyDown={(e) => {
            if (!e.key.startsWith("Arrow") || busy) return;
            e.preventDefault();
            onKeyMove(e.key);
          }}
        >
          <GripVertical className="size-5" />
        </button>
        <div className="flex min-w-0 flex-1 items-start gap-2 p-3">
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-wait text-xs font-bold" aria-hidden>
            {index + 1}
          </span>
          <div className="min-w-0 flex-1">
            {editing ? (
              <form
                className="flex gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveName();
                }}
              >
                <input
                  autoFocus
                  value={name}
                  maxLength={40}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setEditing(false);
                      setName(stage.name);
                    }
                  }}
                  aria-label="שם השלב"
                  className="h-10 min-w-0 flex-1 rounded-lg border border-action bg-card px-2 font-semibold outline-none"
                />
                <IconBtn label="שמירת שם" busy={busy} type="submit">
                  <Check className="size-4" />
                </IconBtn>
                <IconBtn
                  label="ביטול"
                  busy={busy}
                  onClick={() => {
                    setEditing(false);
                    setName(stage.name);
                  }}
                >
                  <X className="size-4" />
                </IconBtn>
              </form>
            ) : (
              <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-1 text-right">
                <span className="truncate font-semibold">{stage.name}</span>
                {open ? <ChevronUp className="size-4 shrink-0 text-muted" /> : <ChevronDown className="size-4 shrink-0 text-muted" />}
              </button>
            )}
            <p className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted">
              <span>{live.length} מכונות</span>
              <span className={stage.queue ? "font-semibold text-ink" : ""}>{stage.queue} בתור</span>
              {stage.running ? <span className="font-semibold text-run-ink">{stage.running} בעבודה עכשיו</span> : null}
            </p>
            <div className="mt-1 flex flex-wrap gap-1">
              {ship ? <Badge>שלב חובה</Badge> : null}
              {!stage.builtin ? <Badge tone="new">נוסף</Badge> : null}
              {stage.boxLabels ? (
                <Badge>
                  <Tag className="size-3" aria-hidden />
                  תוויות מיכל
                </Badge>
              ) : null}
              {stage.printerId ? <Badge>{printers.find((p) => p.id === stage.printerId)?.name ?? "מדפסת"}</Badge> : null}
            </div>
          </div>
        </div>
      </header>

      {open ? (
        <div className="grid gap-3 border-t border-line p-3">
          <section className="grid gap-1.5">
            <h4 className="text-xs font-semibold text-muted">מכונות וציוד</h4>
            {live.length === 0 ? <p className="text-sm text-muted">אין מכונות. מוסיפים כאן מכונה או עמדה כדי שעובדים יוכלו לדווח בשלב.</p> : null}
            <ul className="grid gap-1.5">
              {live.map((machine) => (
                <MachineRow key={machine.id} machine={machine} stage={stage} stages={stages} printers={printers} busy={busy} run={run} />
              ))}
            </ul>
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const next = machineName.trim();
                if (!next) return;
                void run(() => createMachine({ data: { name: next, centerId: stage.id } }), `${next} נוסף ל${stage.name}`).then((ok) => {
                  if (ok) setMachineName("");
                });
              }}
            >
              <div className="min-w-0 flex-1">
                <SuggestInput value={machineName} placeholder="מכונה חדשה" options={asOptions(MACHINES, "מכונות נפוצות", 1)} onChange={setMachineName} />
              </div>
              <BarButton type="submit" disabled={busy || !machineName.trim()}>
                הוספה
              </BarButton>
            </form>
            {retired.length ? (
              <details className="text-sm">
                <summary className="cursor-pointer text-xs text-muted">מכונות מושבתות ({retired.length})</summary>
                <ul className="mt-1 grid gap-1">
                  {retired.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2">
                      <span className="text-muted">{m.name}</span>
                      <SmallButton busy={busy} onClick={() => void run(() => updateMachine({ data: { id: m.id, name: "", centerId: "", active: true } }), `${m.name} חזרה לפעילות`)}>
                        החזרה
                      </SmallButton>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>

          <section className="grid gap-2">
            <h4 className="text-xs font-semibold text-muted">הגדרות</h4>
            {owner ? (
              <div className="grid gap-1 rounded-lg border border-line bg-paper px-3 py-2 text-sm" data-stage-printers>
                <span>
                  {t("stg.signPrinter")}: <span className="font-semibold">{printerName(stage.printerId) || t("stg.noPrinter")}</span>
                </span>
                {stage.boxLabels ? (
                  <span>
                    {t("stg.labelPrinter")}: <span className="font-semibold">{printerName(stage.labelPrinterId) || t("stg.noPrinter")}</span>
                  </span>
                ) : null}
                <Link to="/manage" search={{ tab: "printers" }} replace className="inline-flex min-h-9 items-center text-sm font-semibold text-action-ink underline-offset-2 hover:underline">
                  {t("stg.changeInPrinters")}
                </Link>
              </div>
            ) : (
              <>
              <label className="grid gap-1 text-sm">
                מדפסת שילוט (שלט משטח / A4)
                <select
                  value={stage.printerId}
                  disabled={busy}
                  onChange={(e) => {
                    const printerId = e.target.value;
                    void run(() => setStationPrinter({ data: { centerId: stage.id, printerId, kind: "sign" } }), printerId ? `מדפסת השילוט של ${stage.name} נשמרה` : `ל${stage.name} אין מדפסת שילוט`);
                  }}
                  className="h-11 rounded-lg border border-line bg-card px-2"
                >
                  <option value="">בלי · בוחרים בכל הדפסה</option>
                  {printers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {stage.boxLabels ? (
                <label className="grid gap-1 text-sm">
                  מדפסת מדבקות (תווית מיכל)
                  <select
                    value={stage.labelPrinterId}
                    disabled={busy}
                    onChange={(e) => {
                      const printerId = e.target.value;
                      void run(() => setStationPrinter({ data: { centerId: stage.id, printerId, kind: "label" } }), printerId ? `מדפסת המדבקות של ${stage.name} נשמרה` : `ל${stage.name} אין מדפסת מדבקות`);
                    }}
                    className="h-11 rounded-lg border border-line bg-card px-2"
                  >
                    <option value="">בלי · ההדפסה נעצרת</option>
                    {printers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              </>
            )}
            <StageKindPicker value={stage.kind} disabled={busy} onChange={(kind) => void run(() => updateStage({ data: { id: stage.id, kind } }), t("stk.saved", { name: stage.name }))} />
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-5"
                checked={stage.boxLabels}
                disabled={busy}
                onChange={(e) => {
                  const on = e.target.checked;
                  void run(() => updateStage({ data: { id: stage.id, boxLabels: on } }), on ? `ב${stage.name} מדפיסים עכשיו תוויות מיכל` : `תוויות מיכל כובו ב${stage.name}`);
                }}
              />
              מדפיסים בשלב הזה תוויות מיכל
            </label>
            {/* ספק חיצוני (בעלים 23.11): עבודה שמגיעה לשלב הזה מנותבת לספק או למפעל (ב־ממתין למשלוח › לספק חיצוני) */}
            {!stage.builtin ? (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={Boolean(stage.outsource)}
                  disabled={busy}
                  onChange={(e) => {
                    const on = e.target.checked;
                    void run(() => updateStage({ data: { id: stage.id, outsource: on } }), on ? t("ext.stageOn", { name: stage.name }) : t("ext.stageOff", { name: stage.name }));
                  }}
                />
                {t("ext.stageFlag")}
              </label>
            ) : null}
          </section>

          <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <SmallButton busy={busy || editing} onClick={() => setEditing(true)}>
              <Pencil className="size-4" />
              שינוי שם
            </SmallButton>
            <SmallButton busy={busy} onClick={() => setFieldsOpen(true)}>
              <ListChecks className="size-4" />
              שדות מאפיינים
            </SmallButton>
            <SmallButton
              busy={busy || Boolean(removeBlock)}
              danger
              title={removeBlock || undefined}
              onClick={() => void run(() => setStageActive({ data: { id: stage.id, active: false } }), `"${stage.name}" הוסר מהרשימה. אפשר להחזיר אותו למטה`)}
            >
              <Trash2 className="size-4" />
              הסרה מהרשימה
            </SmallButton>
            {removeBlock ? <span className="text-xs text-muted">{removeBlock}</span> : null}
          </footer>
        </div>
      ) : null}
      {fieldsOpen ? (
        <TraitFieldsDialog
          centerId={stage.id}
          name={stage.name}
          onClose={() => setFieldsOpen(false)}
          onSaved={(text) => {
            setFieldsOpen(false);
            void run(async () => ({ ok: true }), text);
          }}
        />
      ) : null}
    </article>
  );
}

/** מדפסת למכונה מסוימת; "כמו השלב" היא ברירת המחדל (בעלים 4.11: "אפשר אחת לכל השלב ללא בחירה למכונה אם רוצים") */
function MachinePrinter({
  machine,
  kind,
  label,
  value,
  stageValue,
  printers,
  busy,
  run,
}: {
  machine: StageCard["machines"][number];
  kind: "sign" | "label";
  label: string;
  value: string;
  stageValue: string;
  printers: { id: string; name: string }[];
  busy: boolean;
  run: (action: () => Promise<Result | { ok: true; data: unknown }>, success: string) => Promise<boolean>;
}) {
  const stageName = printers.find((p) => p.id === stageValue)?.name;
  return (
    <label className="grid min-w-0 gap-0.5 text-xs text-muted">
      {label}
      <select
        aria-label={`${label} של ${machine.name}`}
        value={value}
        disabled={busy}
        onChange={(e) => {
          const printerId = e.target.value;
          void run(() => setMachinePrinter({ data: { machineId: machine.id, printerId, kind } }), printerId ? `${label} של ${machine.name} נשמרה` : `${machine.name} מדפיסה כמו השלב`);
        }}
        className="h-9 w-full rounded-md border border-line bg-card px-1 text-xs text-ink"
      >
        <option value="">{stageName ? `כמו השלב (${stageName})` : "כמו השלב"}</option>
        {printers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function MachineRow({
  machine,
  stage,
  stages,
  printers,
  busy,
  run,
}: {
  machine: StageCard["machines"][number];
  stage: StageCard;
  stages: StageCard[];
  printers: { id: string; name: string }[];
  busy: boolean;
  run: (action: () => Promise<Result | { ok: true; data: unknown }>, success: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(machine.name);
  const suppliers = useContext(SuppliersCtx);
  return (
    <li className="flex flex-wrap items-center gap-1.5 rounded-lg bg-paper px-2 py-1.5">
      {editing ? (
        <form
          className="flex min-w-0 flex-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const next = name.trim();
            if (!next || next === machine.name) {
              setEditing(false);
              return;
            }
            void run(() => updateMachine({ data: { id: machine.id, name: next, centerId: "", active: null } }), `המכונה נקראת עכשיו ${next}`).then((ok) => ok && setEditing(false));
          }}
        >
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="שם המכונה" className="h-9 min-w-0 flex-1 rounded-md border border-action bg-card px-2 text-sm outline-none" />
          <IconBtn label="שמירה" busy={busy} type="submit">
            <Check className="size-4" />
          </IconBtn>
        </form>
      ) : (
        <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-right text-sm font-semibold" onClick={() => setEditing(true)} title="שינוי שם">
          {machine.running ? <span className="size-2 shrink-0 rounded-full bg-run-ink" title="בעבודה עכשיו" aria-label="בעבודה עכשיו" /> : null}
          <span className="truncate">{machine.name}</span>
        </button>
      )}
      <select
        aria-label={`העברת ${machine.name} לשלב אחר`}
        value={stage.id}
        disabled={busy || machine.running}
        title={machine.running ? "יש דיווח פעיל על המכונה" : "העברה לשלב אחר"}
        onChange={(e) => {
          const to = e.target.value;
          const toName = stages.find((s) => s.id === to)?.name ?? "";
          void run(() => updateMachine({ data: { id: machine.id, name: "", centerId: to, active: null } }), `${machine.name} עברה ל${toName}`);
        }}
        className="h-9 max-w-32 rounded-md border border-line bg-card px-1 text-xs"
      >
        {stages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <SmallButton
        busy={busy || machine.running}
        title={machine.running ? "יש דיווח פעיל על המכונה" : undefined}
        onClick={() => void run(() => updateMachine({ data: { id: machine.id, name: "", centerId: "", active: false } }), `${machine.name} הושבתה`)}
      >
        השבתה
      </SmallButton>
      <div className={`grid w-full gap-1.5 ${stage.boxLabels ? "sm:grid-cols-2" : ""}`}>
        <MachinePrinter machine={machine} kind="sign" label="מדפסת שילוט" value={machine.printerId} stageValue={stage.printerId} printers={printers} busy={busy} run={run} />
        {stage.boxLabels ? <MachinePrinter machine={machine} kind="label" label="מדפסת מדבקות" value={machine.labelPrinterId} stageValue={stage.labelPrinterId} printers={printers} busy={busy} run={run} /> : null}
      </div>
      {suppliers.length || machine.partnerId ? (
        <label className="flex w-full items-center gap-2 text-xs">
          <span className="shrink-0 font-semibold">ספק חיצוני</span>
          <select
            aria-label={`הספק של ${machine.name}`}
            value={machine.partnerId}
            disabled={busy}
            onChange={(e) => {
              const to = e.target.value;
              const who = suppliers.find((s) => s.id === to)?.name ?? "";
              void run(() => setMachinePartner({ data: { machineId: machine.id, partnerId: to } }), to ? `${machine.name} היא עכשיו המכונה של ${who}: משטח שיוצא ממנה — הספק מוציא עליו תעודה` : `${machine.name} מכונה במפעל`);
            }}
            className="h-9 min-w-0 flex-1 rounded-md border border-line bg-card px-1 text-xs"
          >
            <option value="">לא — מכונה במפעל</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </li>
  );
}

function Badge({ children, tone }: { children: ReactNode; tone?: "new" }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${tone === "new" ? "bg-run text-run-ink" : "bg-wait text-ink"}`}>
      {children}
    </span>
  );
}

function IconBtn({ label, busy, onClick, type = "button", children }: { label: string; busy?: boolean; onClick?: () => void; type?: "button" | "submit"; children: ReactNode }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={onClick}
      className="grid size-8 place-items-center rounded-lg border border-line bg-card hover:bg-paper focus-visible:ring-2 focus-visible:ring-action disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function SmallButton({ busy, danger, title, onClick, children }: { busy?: boolean; danger?: boolean; title?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={busy}
      title={title}
      onClick={onClick}
      className={`inline-flex min-h-9 items-center gap-1 rounded-lg border px-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${
        danger ? "border-[#b42318]/40 text-[#b42318] hover:bg-hold" : "border-line hover:bg-paper"
      }`}
    >
      {children}
    </button>
  );
}
