import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell, useProfile } from "@/components/mes-ui";
import { FormulaEditor, FormulaView, KgInput, PhotoRead } from "@/components/pantone-box";
import { getPantone, listPantones, savePantone, type PantoneCard, type PantoneLegacyUse, type PantoneMove } from "@/lib/mes/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import type { FormulaLine } from "@/lib/mes/rules/pantone";

export const Route = createFileRoute("/_app/inks")({
  component: InksPage,
});

const kg = (n: number) => `${n.toLocaleString("he-IL", { maximumFractionDigits: 1 })} ק״ג`;
const USED: [string, string][] = [
  ["", "כל הפנטונים"],
  ["30", "שימוש ב־30 יום"],
  ["90", "שימוש ב־90 יום"],
  ["365", "שימוש בשנה"],
  ["older", "בלי שימוש יותר משנה"],
  ["never", "עוד לא היה שימוש"],
];
const MOVE: Record<string, string> = { return: "חזרה מעבודה", count: "ספירה", ours: "פורמולה שלנו", official: "פורמולה רשמית" };

/**
 * מחסן צבע פנטונים: חיפוש לפי מספר, צמצום לפי שימוש אחרון, הרכב (רשמית לעיון / שלנו לשימוש), יתרה בקילו.
 * הפורמולה הרשמית נכנסת ידנית (או מצילום הספר) — לא מהרשת. עריכה — מנהל.
 */
function InksPage() {
  const profile = useProfile();
  const manager = profile.role === "manager";
  const [q, setQ] = useState("");
  const [used, setUsed] = useState("");
  const [rows, setRows] = useState<PantoneCard[]>([]);
  const [open, setOpen] = useState<{ card: PantoneCard; moves: PantoneMove[]; legacy: PantoneLegacyUse[] } | null>(null);
  /** פעולה אחת פתוחה בכל פעם: עריכת פורמולה (מצילום או הקלדה) או ספירת יתרה */
  const [edit, setEdit] = useState<{ kind: "official" | "ours"; lines: FormulaLine[]; note: string } | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [adding, setAdding] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const load = useCallback(async () => {
    const res = await listPantones({ data: { q, used } });
    if (!res.ok) return setError(res.error);
    setRows(res.data);
  }, [q, used]);
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(t);
  }, [load]);

  async function show(id: string) {
    const res = await getPantone({ data: id });
    if (!res.ok) return setError(res.error);
    setOpen(res.data);
    setCount(null);
    setEdit(null);
  }

  async function save(patch: { official?: FormulaLine[]; ours?: FormulaLine[]; balanceKg?: number }, done: string) {
    if (!open) return;
    const res = await savePantone({ data: { id: open.card.id, official: patch.official ?? null, ours: patch.ours ?? null, balanceKg: patch.balanceKg ?? null } });
    if (!res.ok) return setError(res.error);
    setInfo(done);
    setError("");
    await show(open.card.id);
    void load();
  }

  async function add() {
    const res = await savePantone({ data: { label: adding, official: null, ours: null, balanceKg: null } });
    if (!res.ok) return setError(res.error);
    setAdding("");
    setInfo(`פנטון ${res.data.label} נוסף למחסן`);
    void load();
    void show(res.data.id);
  }

  return (
    <Shell title="מחסן צבע · פנטונים" backTo="/floor" hint="שתי פורמולות זו ליד זו: הרשמית לעיון (ידנית או מצילום הספר), ושלנו לשימוש — מה שהדפס הגיע אליו, והיא שמוצעת בפעם הבאה. יתרה בקילו, בקפיצות של חצי.">
      <div className="grid flex-1 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <section className="grid min-w-0 content-start gap-2">
          {/* שורה אחת, הכל בגובה 44 כמו הכפתור (בעלים 25.10: "שים לב כל דבר בגובה שונה") */}
          <div className="flex flex-wrap items-center gap-2">
            <input className="h-11 min-w-48 flex-1 rounded-md border border-line bg-card px-2" placeholder="חיפוש לפי מספר (186, 032 U)" value={q} onChange={(e) => setQ(e.target.value)} inputMode="search" aria-label="חיפוש פנטון" />
            <select className="h-11 rounded-md border border-line bg-card px-2" value={used} onChange={(e) => setUsed(e.target.value)} aria-label="שימוש אחרון">
              {USED.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {manager ? (
              <form
                className="flex gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  void add();
                }}
              >
                <input className="h-11 w-32 rounded-md border border-line bg-card px-2" dir="ltr" placeholder="186 C" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="פנטון חדש" />
                <BarButton tone="ghost" type="submit" disabled={!adding.trim()}>
                  + פנטון
                </BarButton>
              </form>
            ) : null}
          </div>
          <Note text={error || info} />
          {/* טבלה רחבה גוללת בתוך עצמה, לא כל המסך (בעלים 25.10, סקירה) */}
          <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-paper text-muted">
                <th className="px-2 py-1.5 text-right">פנטון</th>
                <th className="px-2 py-1.5 text-right">יתרה</th>
                <th className="px-2 py-1.5 text-right">שימוש אחרון</th>
                <th className="px-2 py-1.5 text-right">פק״ע</th>
                <th className="px-2 py-1.5 text-right">פורמולות</th>
                <th className="px-2 py-1.5 text-right" title="פקעות במערכת הישנה עם הפנטון — שלוש השנים האחרונות">בישנה</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`cursor-pointer border-b border-line hover:bg-action/5 ${open?.card.id === r.id ? "bg-action/10" : ""}`} onClick={() => void show(r.id)}>
                  <td className="px-2 py-1.5 font-bold" dir="ltr">
                    {r.label}
                  </td>
                  <td className="px-2 py-1.5">{kg(r.balanceKg)}</td>
                  <td className="px-2 py-1.5">{r.lastUsedAt ? fmtDate(r.lastUsedAt) : "—"}</td>
                  <td className="px-2 py-1.5">{r.lastWoNo || "—"}</td>
                  <td className="px-2 py-1.5 text-xs">
                    {[r.official.length ? "רשמית" : "", r.ours.length ? (r.corrected ? "שלנו (תיקון)" : "שלנו") : ""].filter(Boolean).join(" · ") || "—"}
                  </td>
                  <td className="px-2 py-1.5">{r.legacyJobs ? `${r.legacyJobs} פק״ע` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {!rows.length ? <p className="text-sm text-muted">{q || used ? "לא נמצאו פנטונים" : "המחסן ריק. פנטון נכנס בפעם הראשונה שעבודה מחזירה צבע, או ידנית"}</p> : null}
        </section>

        {open ? (
          <aside className="grid h-fit content-start gap-2 rounded-md border border-line bg-card p-3" aria-label={`פנטון ${open.card.label}`}>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold" dir="ltr">
                {open.card.label}
              </h2>
              <span className="rounded bg-wait px-1.5 font-semibold">{kg(open.card.balanceKg)}</span>
            </div>
            <FormulaView title="רשמית · לעיון" lines={open.card.official} empty="אין — מקלידים מהספר" />
            <FormulaView title={`שלנו · לשימוש${open.card.oursWoNo ? ` (פק״ע ${open.card.oursWoNo})` : ""}${open.card.corrected ? " · תיקון" : ""}`} lines={open.card.ours} tone="use" empty="עוד אין" />
            {manager && !edit && count === null ? (
              <div className="grid gap-1.5 rounded-md border border-line p-2 text-sm">
                {(["official", "ours"] as const).map((kind) => (
                  <div key={kind} className="flex flex-wrap items-center gap-1.5">
                    <span className="w-28 font-semibold text-muted">{kind === "official" ? "רשמית · מהספר" : "שלנו · מניסיון"}</span>
                    <PhotoRead text="צילום" expect={open.card.label} onNote={setError} onRead={(lines, note) => setEdit({ kind, lines, note })} />
                    <button
                      type="button"
                      className="inline-flex min-h-9 items-center rounded-md border border-line bg-card px-2 font-semibold text-action-ink"
                      onClick={() => setEdit({ kind, lines: kind === "official" ? open.card.official : open.card.ours.length ? open.card.ours : open.card.official, note: "" })}
                    >
                      הקלדה
                    </button>
                  </div>
                ))}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="w-28 font-semibold text-muted">יתרה · {kg(open.card.balanceKg)}</span>
                  <button type="button" className="inline-flex min-h-9 items-center rounded-md border border-line bg-card px-2 font-semibold text-action-ink" onClick={() => setCount(open.card.balanceKg)}>
                    ספירת יתרה
                  </button>
                </div>
              </div>
            ) : null}
            {edit ? (
              <div className="grid gap-2 rounded-md border border-action p-2">
                <h3 className="text-sm font-bold">{edit.kind === "official" ? "פורמולה רשמית — מהספר" : "פורמולה שלנו — מניסיון"}</h3>
                <FormulaEditor
                  key={`${edit.kind}-${edit.note}`}
                  initial={edit.lines}
                  note={edit.note || (edit.kind === "official" ? "מהספר בלבד (לא מהרשת). לא דורסת את שלנו" : "מה שהדפס הגיע אליו — מוצעת בפעם הבאה. לא דורסת את הרשמית")}
                  saveLabel={edit.kind === "official" ? "שמירת הרשמית" : "שמירת שלנו"}
                  onCancel={() => setEdit(null)}
                  onSave={(lines) => save(edit.kind === "official" ? { official: lines } : { ours: lines }, edit.kind === "official" ? "הפורמולה הרשמית נשמרה" : "הפורמולה שלנו נשמרה")}
                />
              </div>
            ) : null}
            {count !== null ? (
              <div className="grid gap-2 rounded-md border border-action p-2">
                <h3 className="text-sm font-bold">ספירת יתרה — בקילו, בקפיצות של חצי</h3>
                <div className="flex justify-center">
                  <KgInput label="יתרה בקילו" value={count ?? 0} onChange={(kg) => setCount(kg)} />
                </div>
                <div className="flex gap-2">
                  <BarButton onClick={() => void save({ balanceKg: count ?? 0 }, "היתרה עודכנה")}>שמירת היתרה</BarButton>
                  <BarButton tone="ghost" onClick={() => setCount(null)}>
                    ביטול
                  </BarButton>
                </div>
              </div>
            ) : null}
            <h3 className="mt-2 text-sm font-semibold">היסטוריה</h3>
            <ul className="grid gap-1 text-xs">
              {open.moves.map((m) => (
                <li key={m.id} className="border-b border-line/60 pb-1">
                  <span className="font-semibold">{MOVE[m.kind] ?? m.kind}</span>
                  {m.woNo ? ` · פק״ע ${m.woNo}` : ""}
                  {m.balanceAfter !== null ? ` · יתרה ${kg(m.balanceAfter)}` : ""}
                  <span className="block text-muted">
                    {m.note} · {m.byName} · {fmtDateTime(m.at)}
                  </span>
                </li>
              ))}
              {!open.moves.length ? <li className="text-muted">אין</li> : null}
            </ul>
            <h3 className="mt-2 text-sm font-semibold">
              במערכת הישנה · שלוש שנים{open.card.legacyJobs ? ` (${open.card.legacyJobs} פק״ע)` : ""}
            </h3>
            <ul className="grid max-h-80 gap-1 overflow-auto text-xs" aria-label="פקעות במערכת הישנה">
              {open.legacy.map((u) => (
                <li key={u.woNo} className="border-b border-line/60 pb-1">
                  <span className="font-semibold">פק״ע {u.woNo}</span>
                  {u.usedOn ? ` · ${fmtDate(u.usedOn)}` : ""}
                  {u.customer ? ` · ${u.customer}` : ""}
                  <span className="block text-muted">
                    {[u.itemCode ? `מק״ט ${u.itemCode}` : "", u.qty ? `${u.qty.toLocaleString("he-IL")} יח׳` : "", `צבעים: ${u.colors}`].filter(Boolean).join(" · ")}
                  </span>
                </li>
              ))}
              {!open.legacy.length ? <li className="text-muted">אין</li> : null}
              {open.legacy.length < open.card.legacyJobs ? <li className="text-muted">מוצגות {open.legacy.length} האחרונות</li> : null}
            </ul>
          </aside>
        ) : null}
      </div>
    </Shell>
  );
}
