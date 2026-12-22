/**
 * הקיצורים של המנהל בראש דף הבית (בעלים 16.11.2026: "במקום הכי ברור ובולט באתר"): אריח גדול לכל קיצור — סמל גדול ומלל.
 * בראש «היום» (‎/floor‎) ובראש מסך הבית במסך צר. "עריכה" פותחת חלון: הוספה, הסרה וגרירה לסידור (בעלים 2.11: גרירה ולא חצים).
 * הרשימה נשמרת למשתמש במסד (api/home-shortcuts.ts) — אותם קיצורים בכל מחשב וטלפון. בדפדפן נשמרת העתקה (last-seen),
 * כך שהאריחים מופיעים בציור הראשון ונבדקים מול השרת לכל היותר כל 10 דקות (כל קריאה לשרת נספרת — PERFORMANCE.md).
 * קיצור שלא בתפקיד לא מוצג (rules/home-shortcuts visibleShortcuts).
 */
import { Link } from "@tanstack/react-router";
import {
  Archive,
  Calculator,
  CalendarRange,
  ChartColumn,
  Factory,
  FilePlus2,
  GraduationCap,
  GripVertical,
  Inbox,
  ListTodo,
  LockOpen,
  MonitorDot,
  PackagePlus,
  Palette,
  Pencil,
  Plus,
  ReceiptText,
  RotateCcw,
  ScanLine,
  Scissors,
  Search,
  Tags,
  TriangleAlert,
  Truck,
  Users,
  Utensils,
  Warehouse,
  X,
  FileStack,
  type LucideIcon,
  Printer,
} from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useProfile } from "@/components/mes-ui";
import { myShortcuts, resetShortcuts, saveShortcuts, type MyShortcuts } from "@/lib/mes/api";
import { addableShortcuts, choosesShortcuts, defaultShortcuts, MAX_SHORTCUTS, visibleShortcuts, type Shortcut } from "@/lib/mes/rules/home-shortcuts";
import { readLast, saveLast } from "@/lib/last-seen";
import { phoneScreen } from "@/lib/mes/rules/phone";
import { phoneFullView, usePhone } from "@/lib/use-phone";
import { safeCall } from "@/lib/safe-call";

/** סמל לכל קיצור — ברוח הנושא, מאותה משפחה כמו שאר האתר (lucide) */
const ICONS: Record<string, LucideIcon> = {
  order: FilePlus2,
  ship: Truck,
  hash: ReceiptText,
  open: PackagePlus,
  release: LockOpen,
  meals: Utensils,
  lookup: Search,
  approvals: Inbox,
  tasks: ListTodo,
  quote: Calculator,
  customers: Users,
  items: Tags,
  scan: ScanLine,
  centers: Factory,
  live: MonitorDot,
  gantt: CalendarRange,
  brief: TriangleAlert,
  chart: ChartColumn,
  dies: Warehouse,
  inks: Palette,
  "die-layout": Scissors,
  "prepress-station": FileStack,
  "print-station": Printer,
  printed: Archive,
  learn: GraduationCap,
};

const FRESH_MS = 10 * 60 * 1000;

type Cached = { ids: string[]; at: number };

export function HomeShortcuts() {
  const profile = useProfile();
  const key = `shortcuts:${profile.userId}`;
  const [ids, setIds] = useState<string[]>(() => readLast<Cached>(key)?.ids ?? defaultShortcuts(profile));
  const [editing, setEditing] = useState(false);
  const phone = usePhone();

  useEffect(() => {
    if (!choosesShortcuts(profile)) return;
    const cached = readLast<Cached>(key);
    if (cached && Date.now() - cached.at < FRESH_MS) return;
    void safeCall(() => myShortcuts(), { label: "myShortcuts" }).then((res) => {
      if (!res.ok) return;
      setIds(res.data.ids);
      saveLast(key, { ids: res.data.ids, at: Date.now() });
    });
    // לפי המשתמש, לא לפי האובייקט: הפרופיל מתחלף כשהוא מתרענן ברקע
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!choosesShortcuts(profile)) return null;
  const allowed = visibleShortcuts(profile, ids, profile.machines);
  // טלפון: רק מסכי היום־יום (משתמש 15.10, rules/phone) — וארוחות, שנפתחות בטלפון (_app.tsx). הרשימה השמורה לא משתנה
  const shown = phone && !phoneFullView() ? allowed.filter((s) => phoneScreen(s.to) || s.id === "meals") : allowed;

  function applied(data: MyShortcuts) {
    setIds(data.ids);
    saveLast(key, { ids: data.ids, at: Date.now() });
  }

  return (
    <section aria-label="הקיצורים שלי" data-testid="home-shortcuts">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted">הקיצורים שלי</h2>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-card px-2.5 py-1 text-xs font-semibold text-action-ink hover:bg-action-tint"
          onClick={() => setEditing(true)}
        >
          <Pencil className="size-3.5" aria-hidden />
          עריכת קיצורים
        </button>
      </div>
      {shown.length === 0 ? (
        <button type="button" className="w-full rounded-2xl border border-dashed border-line bg-card px-4 py-6 text-sm text-muted hover:bg-paper" onClick={() => setEditing(true)}>
          אין קיצורים. לחיצה כאן מוסיפה.
        </button>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {shown.map((s) => (
            <li key={s.id}>
              <ShortcutTile shortcut={s} />
            </li>
          ))}
        </ul>
      )}
      {editing ? <ShortcutsEditor initial={allowed.map((s) => s.id)} onClose={() => setEditing(false)} onSaved={applied} /> : null}
    </section>
  );
}

function ShortcutTile({ shortcut }: { shortcut: Shortcut }) {
  const Icon = ICONS[shortcut.id] ?? Search;
  return (
    <Link
      to={shortcut.to as never}
      search={shortcut.search as never}
      className="group flex min-h-32 flex-col items-center justify-center gap-2.5 rounded-2xl border border-line bg-card px-2 py-4 text-center transition hover:border-action hover:shadow-[0_4px_14px_rgba(138,103,22,0.14)] focus-visible:border-action sm:min-h-36"
    >
      <span className="grid size-16 place-items-center rounded-2xl border border-[#f1e3bd] bg-action-tint text-action-ink transition group-hover:bg-action group-hover:text-title sm:size-[4.5rem]">
        <Icon className="size-9 sm:size-10" strokeWidth={1.6} aria-hidden />
      </span>
      <span className="text-base font-bold leading-tight text-title sm:text-lg">{shortcut.label}</span>
    </Link>
  );
}

/** עריכה: מה מוצג (גרירה לסידור, X להסרה) ומה אפשר להוסיף (+). נשמר רק בלחיצה על "שמירה" */
function ShortcutsEditor({ initial, onClose, onSaved }: { initial: string[]; onClose: () => void; onSaved: (data: MyShortcuts) => void }) {
  const profile = useProfile();
  const [ids, setIds] = useState<string[]>(initial);
  const [drag, setDrag] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chosen = visibleShortcuts(profile, ids, profile.machines);
  const addable = addableShortcuts(profile, ids, profile.machines);
  const full = ids.length >= MAX_SHORTCUTS;

  function moveTo(id: string, overId: string) {
    if (id === overId) return;
    setIds((cur) => {
      const from = cur.indexOf(id);
      const to = cur.indexOf(overId);
      if (from < 0 || to < 0) return cur;
      const next = [...cur];
      next.splice(from, 1);
      next.splice(to, 0, id);
      return next;
    });
  }
  function onGripDown(e: ReactPointerEvent<HTMLElement>, id: string) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(id);
  }
  function onGripMove(e: ReactPointerEvent<HTMLElement>) {
    if (!drag) return;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-shortcut-row]")?.dataset.shortcutRow;
    if (over) moveTo(drag, over);
  }
  function onGripKey(e: KeyboardEvent<HTMLElement>, id: string) {
    const at = ids.indexOf(id);
    const other = e.key === "ArrowUp" ? ids[at - 1] : e.key === "ArrowDown" ? ids[at + 1] : undefined;
    if (!other) return;
    e.preventDefault();
    moveTo(id, other);
  }

  async function run(action: () => Promise<{ ok: true; data: MyShortcuts } | { ok: false; error: string }>) {
    setBusy(true);
    setError("");
    const res = await action();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onSaved(res.data);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-40 overflow-auto bg-ink/40 p-3 sm:p-4" role="dialog" aria-modal="true" aria-label="עריכת קיצורים">
      <section className="mx-auto mt-6 w-full max-w-lg rounded-xl border border-line bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-title">עריכת קיצורים</h2>
            <p className="mt-1 text-sm text-muted">גוררים בידית כדי לסדר. נשמר לך, בכל מחשב וטלפון.</p>
          </div>
          <button type="button" className="text-sm font-semibold text-action-ink" onClick={onClose}>
            סגירה
          </button>
        </div>
        <h3 className="mt-4 text-sm font-semibold text-muted">בדף הבית ({chosen.length})</h3>
        {chosen.length === 0 ? <p className="mt-1 rounded-lg border border-line px-3 py-2 text-sm text-muted">אין קיצורים — מוסיפים מהרשימה למטה.</p> : null}
        <ul className="mt-1 grid gap-1" aria-label="קיצורים בדף הבית">
          {chosen.map((s) => {
            const Icon = ICONS[s.id] ?? Search;
            return (
              <li key={s.id} data-shortcut-row={s.id} className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${drag === s.id ? "border-action bg-action-tint" : "border-line bg-card"}`}>
                <button
                  type="button"
                  aria-label={`גרירה: ${s.label}`}
                  className="grid size-9 shrink-0 cursor-grab touch-none place-items-center rounded-md text-muted hover:bg-paper active:cursor-grabbing"
                  onPointerDown={(e) => onGripDown(e, s.id)}
                  onPointerMove={onGripMove}
                  onPointerUp={() => setDrag(null)}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(e) => onGripKey(e, s.id)}
                >
                  <GripVertical className="size-5" aria-hidden />
                </button>
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-[#f1e3bd] bg-action-tint text-action-ink">
                  <Icon className="size-5" strokeWidth={1.7} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 font-semibold text-title">{s.label}</span>
                <button
                  type="button"
                  aria-label={`הסרה: ${s.label}`}
                  className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-late hover:text-late-ink"
                  onClick={() => setIds((cur) => cur.filter((id) => id !== s.id))}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
        {addable.length ? (
          <>
            <h3 className="mt-4 text-sm font-semibold text-muted">להוספה{full ? ` (עד ${MAX_SHORTCUTS} קיצורים)` : ""}</h3>
            <ul className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2" aria-label="קיצורים להוספה">
              {addable.map((s) => {
                const Icon = ICONS[s.id] ?? Search;
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      disabled={full}
                      aria-label={`הוספה: ${s.label}`}
                      className="flex w-full items-center gap-2 rounded-lg border border-line px-2 py-1.5 text-start hover:bg-paper disabled:opacity-40"
                      onClick={() => setIds((cur) => [...cur, s.id])}
                    >
                      <Icon className="size-5 shrink-0 text-action-ink" strokeWidth={1.7} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-title">{s.label}</span>
                        <span className="block truncate text-xs text-muted">{s.hint}</span>
                      </span>
                      <Plus className="size-4 shrink-0 text-muted" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
        {error ? (
          <p className="mt-3 rounded-lg bg-late px-3 py-2 text-sm text-late-ink" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            className="h-10 rounded-lg bg-action px-5 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50"
            onClick={() => void run(() => saveShortcuts({ data: { ids } }))}
          >
            שמירה
          </button>
          <button type="button" disabled={busy} className="h-10 rounded-lg border border-line px-4 text-sm font-semibold" onClick={onClose}>
            ביטול
          </button>
          <button
            type="button"
            disabled={busy}
            className="ms-auto inline-flex h-10 items-center gap-1.5 px-2 text-sm font-semibold text-muted hover:text-title"
            onClick={() => void run(() => resetShortcuts())}
          >
            <RotateCcw className="size-4" aria-hidden />
            ברירת המחדל
          </button>
        </div>
      </section>
    </div>
  );
}
