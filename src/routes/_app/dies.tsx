/**
 * מחסן מבלטים: DOT = המבלט הפיזי בשטאנץ. רשומה אחת לכל מבלט, מקושרת לכל הפקעות שנחתכו בו.
 * שלוש לשוניות: מלאי (חיפוש, עריכה, הדפסה), רשימת זריקה (לפי חודשים בלי שימוש), ממתין למבלט.
 */
import { createFileRoute, Link } from "@tanstack/react-router";
import { usePhone } from "@/lib/use-phone";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BarButton, DataTable, Note, Shell, TEXT_INPUT_CLASS, TextInput, useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { DiesBotCard } from "@/components/dies-bot-card";
import { canWriteDies } from "@/lib/mes/rules/die-access";
import {
  addDie,
  dismissDie,
  orderedDies,
  type OrderedDie,
  answerDieLocation,
  applyDieLocations,
  previewDieLocations,
  type LocationPreview,
  dieDetail,
  linkDie,
  listDies,
  orderDie,
  renewKnives,
  restoreDie,
  saveDie,
  scrapDies,
  planDieScrap,
  scrapList,
  setDieSheetLimit,
  waitingForDie,
  type DieDetail,
  type DieRow,
  type DieWait,
} from "@/lib/mes/api";
import { dieMatches } from "@/lib/mes/rules/die-search";
import { heNum } from "@/lib/mes/catalog";
import { listA4Printers, printDocumentPages, printerOptionLabel, type A4Printer } from "@/lib/mes/printer-api";
import { sheetsToPng } from "@/lib/mes/page-raster";
import { waitForPrint } from "@/lib/mes/print-status";
import { signFontCss, SIGN_FONT } from "@/lib/mes/sign-font";
import { fmtDate, fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { DEFAULT_SCRAP_MONTHS, DIE_STATUS, DIE_STATUSES, SCRAP_PERIODS, type DieStatus } from "@/lib/mes/rules/dies";
import { bareDot, dotText } from "@/lib/mes/rules/dies";
import { dieAudit, fillDieTraits, type DieAudit, type DieAuditRow } from "@/lib/mes/api/die-audit";
import { printAfterPaint } from "@/lib/next-paint";
import { safeLocal } from "@/lib/safe-storage";
import { DateInput } from "@/components/date-input";

type Tab = "stock" | "scrap" | "wait" | "audit";

export const Route = createFileRoute("/_app/dies")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab; q?: string; die?: string } => ({
    tab: s.tab === "scrap" || s.tab === "wait" || s.tab === "audit" ? s.tab : undefined,
    // מחיפוש עבודות (Dies PR A3): ?die=<מזהה המבלט> פותח את כרטיסו, ?q=<DOT> ממלא את החיפוש
    q: typeof s.q === "string" && s.q ? s.q.slice(0, 80) : undefined,
    die: typeof s.die === "string" && s.die ? s.die.slice(0, 80) : undefined,
  }),
  component: DiesPage,
});

const day = (d: string) => (d ? fmtDate(d) : "—");

/**
 * קריאה בלבד (Dies PR A, dies.read): מי שפותח את המסך בהרשאת קריאה רואה הכול ולא משנה כלום.
 * הפעולות עצמן סגורות גם בשרת (requireDieWrite); כאן רק לא מציגים אותן.
 */
const CanWrite = createContext(true);
const useCanWrite = () => useContext(CanWrite);
function WriteOnly({ children }: { children: ReactNode }) {
  return useCanWrite() ? <>{children}</> : null;
}

function DiesPage() {
  const search = Route.useSearch();
  const [tab, setTab] = useState<Tab>(search.tab ?? "stock");
  const [note, setNote] = useState("");
  const profile = useProfile();
  const { t } = useT();
  const canWrite = canWriteDies(profile);
  // בקריאה בלבד אין "בדיקת פקעות" (היא כותבת); כתובת עם tab=audit חוזרת למלאי
  const shownTab: Tab = !canWrite && tab === "audit" ? "stock" : tab;
  return (
    <CanWrite.Provider value={canWrite}>
    <Shell title="מחסן מבלטים" backTo="/" hint="DOT הוא המבלט הפיזי בשטאנץ — לא מק״ט ולא לקוח. אותו מבלט חותך הרבה עבודות לאותה צורה.">
      <div className="flex flex-1 flex-col gap-3 p-3">
        <div className="no-print flex flex-wrap gap-2" role="tablist">
          {(
            [
              ["stock", "מלאי מבלטים"],
              ["scrap", "רשימת זריקה"],
              ["wait", "ממתין למבלט"],
              ["audit", "בדיקת פקעות"],
            ] as const
          )
            .filter(([id]) => canWrite || id !== "audit")
            .map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={shownTab === id}
              onClick={() => setTab(id)}
              className={`h-11 rounded-lg px-4 text-sm font-semibold ${shownTab === id ? "bg-header text-card" : "border border-line bg-card"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {canWrite ? null : <p role="status" className="rounded-md bg-paper px-3 py-2 text-sm font-semibold">{t("dies.readOnly")}</p>}
        <Note text={note} />
        {shownTab === "stock" ? <StockTab onNote={setNote} initialQ={search.q ?? ""} initialDie={search.die ?? ""} /> : shownTab === "scrap" ? <ScrapTab onNote={setNote} /> : shownTab === "audit" ? <AuditTab onNote={setNote} /> : <WaitTab onNote={setNote} />}
        {profile.roles?.includes("owner") && shownTab === "stock" ? <DiesBotCard /> : null}
      </div>
    </Shell>
    </CanWrite.Provider>
  );
}

function StatusBadge({ row }: { row: DieRow }) {
  const tone = row.status === "scrapped" ? "bg-ink text-card" : row.status === "stock" ? "bg-run text-run-ink" : "bg-setup text-ink";
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${tone}`}>{row.statusLabel}</span>
      {row.planned ? <span className="rounded-md bg-late/15 px-1.5 py-0.5 text-xs font-bold text-late-ink" title={row.plannedNote}>מיועד לזריקה</span> : null}
    </span>
  );
}

type SortCol = "dot" | "status" | "location" | "strip" | "arrived" | "lastUsed" | "jobs" | "customer" | "job" | "sheets";
const SORT_COLS: [SortCol, string][] = [
  ["dot", "DOT"],
  ["status", "סטטוס"],
  ["location", "מיקום"],
  ["strip", "פירוק"],
  ["arrived", "תאריך הגעה"],
  ["lastUsed", "שימוש אחרון"],
  ["jobs", "פקעות"],
  ["customer", "לקוח אחרון"],
  ["job", "עבודה אחרונה"],
  ["sheets", "גיליונות"],
];
/** השוואה לעמודה: מספרים כמספר, תאריכים לפי הסדר, טקסט בעברית עם מספרים בסדר טבעי; ריק תמיד בסוף */
function compareDies(a: DieRow, b: DieRow, col: SortCol, dir: 1 | -1): number {
  const text = (x: string, y: string) => (!x && !y ? 0 : !x ? 1 : !y ? -1 : dir * x.localeCompare(y, "he", { numeric: true }));
  switch (col) {
    case "dot":
      return text(a.dot, b.dot);
    case "status":
      return text(a.statusLabel, b.statusLabel);
    case "location":
      return text(a.location, b.location);
    case "strip":
      return text(a.strip, b.strip);
    case "arrived":
      return text(a.arrivedOn, b.arrivedOn);
    case "lastUsed":
      return text(a.lastUsed, b.lastUsed);
    case "jobs":
      return dir * (a.jobs - b.jobs);
    case "customer":
      return text(a.lastCustomer, b.lastCustomer);
    case "job":
      return text(a.lastJob || a.lastItem, b.lastJob || b.lastItem);
    case "sheets":
      return dir * (a.sheets - b.sheets);
  }
}

function StockTab({ onNote, initialQ = "", initialDie = "" }: { onNote: (t: string) => void; initialQ?: string; initialDie?: string }) {
  const canWrite = useCanWrite();
  const [q, setQ] = useState(initialQ);
  const [status, setStatus] = useState("");
  /** צמצום: עם מיקום / בלי מיקום; עם היסטוריה / אין היסטוריה */
  // ברירת המחדל: רק מבלטים עם מיקום ועם היסטוריה (אפשר לשנות)
  const [place, setPlace] = useState<"" | "with" | "without" | "conflict">("with");
  const [history, setHistory] = useState<"" | "with" | "none">("with");
  /** בין תאריכים: לפי שימוש אחרון או תאריך הגעה; ריק = בלי גבול */
  const [dateBy, setDateBy] = useState<"lastUsed" | "arrivedOn">("lastUsed");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  /** מיון לפי עמודה: לחיצה על הכותרת; לחיצה שנייה הופכת את הכיוון */
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: "dot", dir: 1 });
  const [all, setAll] = useState<DieRow[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(500000);
  const [open, setOpen] = useState<DieDetail | null>(null);
  const [adding, setAdding] = useState(false);
  // כל המחסן פעם אחת, והחיפוש והסטטוס מסננים במסך. קודם כל הקשה בחיפוש חישבה את כל המחסן מחדש בשרת (ביצועים, בעלים 7.11)
  const load = useCallback(async () => {
    const res = await listDies({ data: { q: "", status: "" } });
    if (!res.ok) return onNote(res.error);
    setAll(res.data.rows);
    setLimit(res.data.limit);
  }, [onNote]);
  useEffect(() => void load(), [load]);
  const rows = all
    .filter((r) => dieMatches(r, q))
    .filter((r) => (status === "question" ? Boolean(r.question || r.knifeQuestion) : !status || r.status === status))
    // קונפליקט: רשום ביותר ממקום אחד (שאלה פתוחה), או פקע פתוחה עם מיקום אחר מהמחסן
    .filter((r) => !place || (place === "with" ? Boolean(r.location) : place === "without" ? !r.location : Boolean(r.question) || r.placeConflicts.length > 0))
    .filter((r) => !history || place === "conflict" || (history === "none" ? r.noHistory : !r.noHistory))
    // מבלט בלי התאריך הזה לא נכנס כשמסננים לפי תאריכים
    .filter((r) => (!from && !to) || (Boolean(r[dateBy]) && (!from || r[dateBy] >= from) && (!to || r[dateBy] <= to)))
    .sort((a, b) => compareDies(a, b, sort.col, sort.dir));
  // סימון מרובה: רק מה שאפשר לזרוק (לא במכונה, לא נזרק כבר); סימון שיצא מהתצוגה לא נשאר
  const pickable = rows.filter((r) => r.status !== "scrapped" && r.status !== "machine");
  const shownIds = new Set(pickable.map((r) => r.id));
  const chosen = picked.filter((id) => shownIds.has(id));
  async function show(id: string) {
    const res = await dieDetail({ data: id });
    if (!res.ok) onNote(res.error);
    else setOpen(res.data);
  }
  // קישור מעבודה שנמצאה לפי מבלט: פותח את כרטיס המבלט
  useEffect(() => {
    if (initialDie) void show(initialDie);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDie]);
  async function scrapPicked() {
    if (!chosen.length) return;
    if (!window.confirm(`לסמן ${heNum(chosen.length)} מבלטים כנזרקו? הם יוצאים מהמלאי, ההיסטוריה נשמרת, ואפשר להחזיר כל אחד מחלון המבלט.`)) return;
    setBusy(true);
    const res = await scrapDies({ data: { ids: chosen, note: `מלאי מבלטים — סומן כנזרק${place === "without" ? " (בלי מיקום)" : ""}` } });
    setBusy(false);
    if (!res.ok) return onNote(res.error);
    onNote(`${heNum(res.data)} מבלטים סומנו כנזרקו. ההיסטוריה נשמרת; החזרה — מחלון המבלט`);
    setPicked([]);
    await load();
  }
  // טלפון: חיפוש ורשימה; הסינון והכלים (נזרק, מבלט חדש, קובץ מיקומים, סף) — מאחורי "סינון וכלים"
  const phone = usePhone();
  const [more, setMore] = useState(false);
  // בטלפון: רשימה עם אפשרות ארוכה לא מרחיבה את המסך הצידה
  const select = "h-11 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2";
  const filters = [
    q ? `חיפוש: ${q}` : "",
    status === "question" ? "מיקום לבדיקה" : status ? DIE_STATUS[status as DieStatus] : "",
    place === "with" ? "עם מיקום" : place === "without" ? "בלי מיקום" : place === "conflict" ? "קונפליקט מיקום" : "",
    history === "with" && place !== "conflict" ? "עם היסטוריה" : history === "none" && place !== "conflict" ? "אין היסטוריה" : "",
    from || to ? `${dateBy === "lastUsed" ? "שימוש אחרון" : "תאריך הגעה"} ${from ? `מ־${day(from)}` : ""}${from && to ? " " : ""}${to ? `עד ${day(to)}` : ""}` : "",
  ].filter(Boolean);
  return (
    <>
      <div className="no-print flex flex-wrap items-end gap-2">
        <label className="grid min-w-48 flex-1 gap-1 text-sm font-semibold">
          חיפוש (DOT, לקוח, מיקום, עבודה)
          <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="למשל 163005, שם לקוח, אולם הדבקה או מק״ט" inputMode="search" />
        </label>
        {phone ? (
          <button type="button" className="h-11 rounded-lg border border-line bg-card px-3 text-sm font-semibold" aria-expanded={more} onClick={() => setMore((v) => !v)}>
            {more ? "סגירת סינון" : `סינון וכלים${filters.length > (q ? 1 : 0) ? ` (${filters.length - (q ? 1 : 0)})` : ""}`}
          </button>
        ) : null}
        <div className={phone && !more ? "hidden" : "contents"}>
        <label className="grid gap-1 text-sm font-semibold">
          סטטוס
          <select className={select} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">הכל</option>
            <option value="question">לבדיקה: מיקום / מידה סכין (שאלה פתוחה)</option>
            {DIE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {DIE_STATUS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          מיקום
          <select className={select} value={place} onChange={(e) => setPlace(e.target.value as typeof place)}>
            <option value="">הכל</option>
            <option value="with">רק עם מיקום</option>
            <option value="without">בלי מיקום</option>
            <option value="conflict">קונפליקט: כמה מקומות / מיקום בפקע שונה</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          היסטוריה
          <select className={select} value={history} onChange={(e) => setHistory(e.target.value as typeof history)}>
            <option value="">הכל</option>
            <option value="with">עם היסטוריה</option>
            <option value="none">אין היסטוריה</option>
          </select>
        </label>
        <fieldset className="grid gap-1 text-sm font-semibold">
          <legend className="mb-1">בין תאריכים</legend>
          <span className="flex flex-wrap items-center gap-1">
            <select className={select} value={dateBy} onChange={(e) => setDateBy(e.target.value as typeof dateBy)} aria-label="לפי איזה תאריך">
              <option value="lastUsed">שימוש אחרון</option>
              <option value="arrivedOn">תאריך הגעה</option>
            </select>
            <span className="w-40">
              <DateInput className={TEXT_INPUT_CLASS} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="מתאריך" />
            </span>
            <span className="font-normal text-muted">עד</span>
            <span className="w-40">
              <DateInput className={TEXT_INPUT_CLASS} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="עד תאריך" />
            </span>
            {from || to ? (
              <button type="button" className="px-1 text-xs font-semibold text-action-ink" onClick={() => (setFrom(""), setTo(""))}>
                ניקוי
              </button>
            ) : null}
          </span>
        </fieldset>
        <WriteOnly>
          <BarButton disabled={busy || !chosen.length} onClick={() => void scrapPicked()}>
            סימון כנזרק ({heNum(chosen.length)})
          </BarButton>
          <BarButton onClick={() => setAdding(true)}>מבלט חדש</BarButton>
          <LocationImport onDone={() => void load()} onNote={onNote} />
          <LimitBox limit={limit} onSaved={(n) => (setLimit(n), onNote(`סף הגיליונות לבדיקת סכינים: ${heNum(n)}`), void load())} onNote={onNote} />
        </WriteOnly>
        </div>
      </div>
      <p className="screen-only text-sm text-muted">
        {heNum(rows.length)} מבלטים{filters.length ? ` · ${filters.join(" · ")}` : ""} · מעל {heNum(limit)} גיליונות מאז חידוש הסכינים — מסומן לבדיקה / חידוש סכינים (לא לזריקה)
      </p>
      {adding ? (
        <NewDieDialog
          onClose={() => setAdding(false)}
          onSaved={(id, dot, arrived) => {
            setAdding(false);
            // המבלט החדש מוצג גם בלי היסטוריה (ברירת המחדל מסננת "עם היסטוריה")
            setQ(bareDot(dot));
            setHistory("");
            setPlace("");
            onNote(arrived ? `${dotText(dot)} הגיע (הוזמן) ונקלט במחסן` : `${dotText(dot)} נקלט במחסן`);
            void show(id);
          }}
        />
      ) : null}
      <ListPrint
        onNote={onNote}
        title="מחסן מבלטים — מלאי"
        note={`${heNum(rows.length)} מבלטים${filters.length ? ` · ${filters.join(" · ")}` : ""}`}
        cols={[
          ["DOT", 10],
          ["סטטוס", 7],
          ["מיקום", 12],
          ["פירוק", 5],
          ["הגעה", 8],
          ["שימוש אחרון", 8],
          ["פקעות", 5],
          ["לקוח אחרון", 17],
          ["עבודה אחרונה", 19],
          ["גיליונות", 9],
        ]}
        rows={rows.map((r) => [
          r.dot + (r.noHistory ? " · אין היסטוריה" : ""),
          r.statusLabel,
          r.location || "—",
          r.strip || "—",
          day(r.arrivedOn),
          day(r.lastUsed),
          heNum(r.jobs),
          r.lastCustomer || "—",
          [r.lastItem, r.lastJob].filter(Boolean).join(" · ") || "—",
          heNum(r.sheets) + (r.needsKnives ? " · לבדיקת סכינים" : ""),
        ])}
      />
      <div className="screen-only">
        <DataTable fit>
          <thead>
            <tr className="bg-paper text-muted">
              <th className="w-px px-2 py-2 text-right">
                <WriteOnly>
                <input
                  type="checkbox"
                  className="size-5"
                  aria-label="סימון כל המוצגים"
                  checked={pickable.length > 0 && pickable.every((r) => picked.includes(r.id))}
                  onChange={(e) => setPicked(e.target.checked ? pickable.map((r) => r.id) : [])}
                />
                </WriteOnly>
              </th>
              {SORT_COLS.map(([col, h]) => (
                <th key={col} className={`whitespace-nowrap px-2 py-2 text-right ${col === "job" || col === "customer" ? "" : "w-px"}`} aria-sort={sort.col === col ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                  <button
                    type="button"
                    className={`inline-flex items-center gap-1 hover:text-ink ${sort.col === col ? "font-bold text-ink" : ""}`}
                    onClick={() => setSort((cur) => ({ col, dir: cur.col === col ? (cur.dir === 1 ? -1 : 1) : 1 }))}
                    title={`מיון לפי ${h}`}
                  >
                    {h}
                    <span aria-hidden className={sort.col === col ? "" : "opacity-30"}>{sort.col === col && sort.dir === -1 ? "▲" : "▼"}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const can = r.status !== "scrapped" && r.status !== "machine";
              return (
                <tr key={r.id} className={`cursor-pointer hover:bg-action/5 ${picked.includes(r.id) ? "bg-action/10" : "even:bg-paper"}`} onClick={() => void show(r.id)}>
                  <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                    {can && canWrite ? (
                      <input
                        type="checkbox"
                        className="size-5"
                        aria-label={`סימון ${r.dot}`}
                        checked={picked.includes(r.id)}
                        onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, r.id] : cur.filter((x) => x !== r.id)))}
                      />
                    ) : null}
                  </td>
                  {/* DOT מהמערכת הישנה לפעמים עם הערה ארוכה — נשבר לשורות בתוך עמודה צרה */}
                  <td className={`max-w-44 break-words px-2 py-2 text-right ${r.dot.length > 18 ? "text-xs font-semibold" : "whitespace-nowrap font-bold"}`}>
                    <span dir="ltr">{bareDot(r.dot)}</span>
                    {r.noHistory ? <span className="block text-xs font-normal text-muted">אין היסטוריה</span> : null}
                    {r.knifeQuestion ? <span className="block w-fit rounded bg-setup px-1 text-xs font-bold">מידה סכין לבדיקה</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">
                    <StatusBadge row={r} />
                    {r.orderedFor ? <span className="block text-xs text-muted">לפקע {r.orderedFor}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">
                    {r.location || "—"}
                    {r.question ? <span className="block w-fit rounded bg-setup px-1 text-xs font-bold">מיקום לבדיקה</span> : null}
                    {r.placeConflicts.length ? (
                      <span className="block w-fit rounded bg-late px-1 text-xs font-bold text-late-ink" title={r.placeConflicts.map((c) => `פקע ${c.woNo}: ${c.place}`).join("\n")}>
                        בפקע: {r.placeConflicts.map((c) => `${c.woNo} — ${c.place}`).join(" · ")}
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">
                    {r.strip || "—"}
                    {r.stripLocation && r.stripLocation !== r.location ? <span className="block text-xs text-muted">{r.stripLocation}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">{day(r.arrivedOn)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{day(r.lastUsed)}</td>
                  <td className="px-2 py-2">{heNum(r.jobs)}</td>
                  <td className="px-2 py-2">{r.lastCustomer || "—"}</td>
                  <td className="px-2 py-2">
                    {r.lastJob || (r.lastItem ? "" : "—")}
                    {r.lastItem ? <span className="block text-xs text-muted" dir="ltr">{r.lastItem}</span> : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">
                    {heNum(r.sheets)}
                    {r.needsKnives ? <span className="block w-fit rounded bg-setup px-1 text-xs font-bold">לבדיקה / חידוש סכינים</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      </div>
      {open ? <DieDialog die={open} onClose={() => setOpen(null)} onSaved={(t) => (onNote(t), setOpen(null), void load())} onNote={onNote} /> : null}
    </>
  );
}

function LimitBox({ limit, onSaved, onNote }: { limit: number; onSaved: (n: number) => void; onNote: (t: string) => void }) {
  const [value, setValue] = useState(String(limit));
  useEffect(() => setValue(String(limit)), [limit]);
  return (
    <label className="grid w-48 gap-1 text-sm font-semibold">
      סף גיליונות לסכינים
      <span className="flex gap-1">
        <TextInput inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} />
        <BarButton
          tone="ghost"
          onClick={() =>
            void setDieSheetLimit({ data: Number(value) }).then((res) => (res.ok ? onSaved(res.data) : onNote(res.error)))
          }
        >
          שמור
        </BarButton>
      </span>
    </label>
  );
}

/** מבלט חדש שנכנס למחסן: DOT ומיקום חובה; השאר אפשר להשלים אחר כך בחלון המבלט */
function NewDieDialog({ onClose, onSaved, initialDot = "" }: { onClose: () => void; onSaved: (id: string, dot: string, arrived: boolean) => void; initialDot?: string }) {
  const [dot, setDot] = useState(initialDot);
  const [location, setLocation] = useState("");
  const [strip, setStrip] = useState("");
  const [stripLocation, setStripLocation] = useState("");
  const [arrivedOn, setArrivedOn] = useState(() => israelYmd());
  const [knife, setKnife] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!dot.trim()) return setError("רשמו מספר DOT");
    if (!location.trim()) return setError("רשמו איפה המבלט נשמר");
    setBusy(true);
    const res = await addDie({ data: { dot, location, strip, stripLocation, arrivedOn, knife, note } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onSaved(res.data.id, res.data.dot, res.data.arrived);
  }
  // בטלפון: רשימה עם אפשרות ארוכה לא מרחיבה את המסך הצידה
  const select = "h-11 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2";
  return (
    <div className="no-print fixed inset-0 z-40 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label="מבלט חדש">
      <form
        className="grid w-full max-w-xl gap-3 rounded-2xl bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">מבלט חדש במחסן</h2>
          <button type="button" className="font-semibold text-action-ink" onClick={onClose}>
            סגור
          </button>
        </div>
        <p className="text-sm text-muted">מבלט שהגיע למחסן. מבלט שהוזמן ומחכה — מסומן כהגיע. מידות, אריזה והערות אפשר להשלים אחר כך בחלון המבלט.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">
            DOT *
            <TextInput value={dot} onChange={(e) => (setDot(e.target.value), setError(""))} placeholder="למשל 163005" autoFocus />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            מיקום המבלט *
            <TextInput value={location} onChange={(e) => (setLocation(e.target.value), setError(""))} placeholder="למשל מדף 4 / אולם הדבקה" />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            פירוק
            <select className={select} value={strip} onChange={(e) => setStrip(e.target.value)}>
              <option value="">לא ידוע</option>
              <option value="כן">יש פירוק</option>
              <option value="לא">אין פירוק</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            מיקום מערכת הפירוק
            <TextInput value={stripLocation} onChange={(e) => setStripLocation(e.target.value)} placeholder="אם לא ליד המבלט" />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            תאריך הגעה
            <DateInput className={TEXT_INPUT_CLASS} value={arrivedOn} onChange={(e) => setArrivedOn(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            מידה סכין
            <TextInput value={knife} onChange={(e) => setKnife(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-semibold sm:col-span-2">
            הערה
            <TextInput value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
        {error ? (
          <p className="text-sm font-semibold text-late-ink" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <BarButton type="submit" disabled={busy}>
            שמירה במחסן
          </BarButton>
          <BarButton tone="ghost" onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </form>
    </div>
  );
}

function DieDialog({ die, onClose, onSaved, onNote }: { die: DieDetail; onClose: () => void; onSaved: (t: string) => void; onNote: (t: string) => void }) {
  const [status, setStatus] = useState<DieStatus>(die.status);
  const [location, setLocation] = useState(die.location);
  const [stripLocation, setStripLocation] = useState(die.stripLocation);
  const [strip, setStrip] = useState(die.strip);
  const [arrivedOn, setArrivedOn] = useState(die.arrivedOn);
  const [note, setNote] = useState(die.note);
  const [knife, setKnife] = useState(die.knife);
  const [packCarton, setPackCarton] = useState(die.packCarton);
  const [packPerCarton, setPackPerCarton] = useState(die.packPerCarton);
  const canWrite = useCanWrite();
  const scrapped = die.status === "scrapped";
  const saveAll = (knifeValue = knife) =>
    void saveDie({ data: { id: die.id, status, location, stripLocation, strip, arrivedOn, note, knife: knifeValue, packCarton, packPerCarton } }).then((r) =>
      r.ok ? onSaved(`${dotText(die.dot)} נשמר`) : onNote(r.error),
    );
  return (
    <div className="no-print fixed inset-0 z-40 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label={`מבלט ${die.dot}`}>
      <div className="grid max-h-[90vh] w-full max-w-2xl gap-3 overflow-auto rounded-2xl bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold" dir="ltr">
            {dotText(die.dot)}
          </h2>
          <button type="button" className="font-semibold text-action-ink" onClick={onClose}>
            סגור
          </button>
        </div>
        <p className="text-sm text-muted">
          {heNum(die.jobs)} פקעות · שימוש אחרון {day(die.lastUsed)} · {die.lastCustomer || "—"} · {heNum(die.sheets)} גיליונות ({heNum(die.sheetsSinceKnives)} מאז חידוש הסכינים)
          {die.noHistory ? " · אין היסטוריה מהמערכת הישנה" : ""}
          {die.locationChecked ? ` · מיקום נבדק ${day(die.locationChecked)}` : ""}
        </p>
        {die.question && canWrite ? <QuestionBox die={die} onSaved={onSaved} onNote={onNote} /> : null}
        {die.knifeQuestion && !scrapped && canWrite ? (
          <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3 text-sm" role="alert">
            <p className="font-bold">מידה סכין לבדיקה — בהיסטוריה יש ערכים שונים לאותו DOT</p>
            <p>מידה סכין אחת לכל DOT. בוחרים את הנכונה, והיא נרשמת בכל הפקעות עם ה־DOT:</p>
            <div className="flex flex-wrap gap-2">
              {die.knifeQuestion.map((q) => (
                <BarButton key={q.value} tone="ghost" onClick={() => saveAll(q.value)}>
                  {q.value} · {q.jobs.length ? `פקע ${q.jobs.join(", ")}` : ""}
                  {q.last ? ` · ${day(q.last)}` : ""}
                </BarButton>
              ))}
            </div>
          </div>
        ) : null}
        {scrapped ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-paper p-3 text-sm">
            המבלט נזרק ולא חוזר לשטאנץ בלי החזרה מפורשת.
            <WriteOnly>
              <BarButton onClick={() => void restoreDie({ data: { id: die.id, note: "" } }).then((r) => (r.ok ? onSaved(`${dotText(die.dot)} הוחזר למלאי`) : onNote(r.error)))}>
                החזרה מזריקה
              </BarButton>
            </WriteOnly>
          </div>
        ) : (
          <>
          {die.planned ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-late/10 p-3 text-sm">
              <span>
                <b>מיועד לזריקה</b> מ־{day(die.planned)}
                {die.plannedNote ? ` · ${die.plannedNote}` : ""}. עדיין במלאי, עד שזורקים בפועל.
              </span>
              <WriteOnly>
                <BarButton tone="ghost" onClick={() => void planDieScrap({ data: { ids: [die.id], on: false } }).then((r) => (r.ok ? onSaved(`${dotText(die.dot)} — בוטל הייעוד לזריקה`) : onNote(r.error)))}>
                  ביטול הייעוד
                </BarButton>
              </WriteOnly>
            </div>
          ) : null}
          <fieldset disabled={!canWrite} className="m-0 grid gap-2 border-0 p-0 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-semibold">
              סטטוס
              <select className="h-12 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2" value={status} onChange={(e) => setStatus(e.target.value as DieStatus)}>
                {DIE_STATUSES.filter((s) => s !== "scrapped").map((s) => (
                  <option key={s} value={s}>
                    {DIE_STATUS[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              מיקום המבלט
              <TextInput value={location} onChange={(e) => setLocation(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              מיקום מערכת הפירוק
              <TextInput value={stripLocation} onChange={(e) => setStripLocation(e.target.value)} placeholder="אם לא ליד המבלט" />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              פירוק
              <select className="h-12 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2" value={strip} onChange={(e) => setStrip(e.target.value)}>
                <option value="">לא ידוע</option>
                <option value="כן">יש פירוק</option>
                <option value="לא">אין פירוק</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              תאריך הגעה
              <DateInput className={TEXT_INPUT_CLASS} value={arrivedOn} onChange={(e) => setArrivedOn(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              מידה סכין (לכל ה־DOT)
              <TextInput value={knife} onChange={(e) => setKnife(e.target.value)} placeholder={die.knifeQuestion ? "לבחור למעלה" : ""} />
            </label>
            <label className="grid gap-1 text-sm font-semibold">
              אריזת DOT: סוג קרטון · יח׳ בקרטון
              <span className="flex gap-2">
                <TextInput value={packCarton} onChange={(e) => setPackCarton(e.target.value)} placeholder="סוג קרטון" />
                <TextInput value={packPerCarton} onChange={(e) => setPackPerCarton(e.target.value)} placeholder="יח׳" inputMode="numeric" />
              </span>
            </label>
            <label className="grid gap-1 text-sm font-semibold sm:col-span-2">
              הערה
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <WriteOnly>
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <BarButton onClick={() => saveAll()}>שמירה</BarButton>
                <BarButton tone="ghost" onClick={() => void renewKnives({ data: die.id }).then((r) => (r.ok ? onSaved(`${dotText(die.dot)}: מונה הגיליונות לסכינים התחיל מחדש`) : onNote(r.error)))}>
                  חידוש סכינים / בדיקה
                </BarButton>
              </div>
            </WriteOnly>
          </fieldset>
          </>
        )}
        <h3 className="font-bold">
          פקעות שנחתכו במבלט: {heNum(die.jobs)}
          <span className="ms-2 text-sm font-normal text-muted">
            {heNum(die.oldJobs)} מהמערכת הישנה · {heNum(die.newJobs)} במערכת החדשה
          </span>
        </h3>
        <div className="max-h-64 overflow-auto rounded-lg border border-line text-sm">
          {die.cutJobs.length === 0 ? <p className="p-2 text-muted">אין פקעות שנחתכו במבלט הזה.</p> : null}
          {die.cutJobs.map((j, i) => (
            <div key={`${j.source}-${j.woId || j.woNo}-${i}`} className="flex gap-3 border-b border-line px-2 py-1 last:border-0">
              {j.source === "new" ? (
                <Link to="/lookup" search={{ q: j.woNo.split(" ")[0] }} className="font-semibold text-action-ink">
                  {j.woNo}
                </Link>
              ) : (
                <span className="font-semibold" title="מהמערכת הישנה">
                  {j.woNo}
                  <span className="ms-1 rounded bg-paper px-1 text-xs font-normal text-muted ring-1 ring-line">ישנה</span>
                </span>
              )}
              <span className="min-w-0 truncate">{j.customer}</span>
              {j.qty ? <span className="text-muted">{heNum(j.qty)}</span> : null}
              <span className="ms-auto shrink-0 text-muted">{day(j.at)}</span>
            </div>
          ))}
        </div>
        <h3 className="font-bold">היסטוריה</h3>
        <div className="max-h-40 overflow-auto text-sm">
          {die.events.map((e, i) => (
            <p key={i} className="border-b border-line py-1 last:border-0">
              <span className="text-muted">{fmtDateTime(e.at)}</span> · {e.note}
              {e.actor ? <span className="text-muted"> · {e.actor}</span> : null}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

/** כותרת עמודה שממיינת: לחיצה ממיינת לפיה, לחיצה שנייה הופכת את הכיוון */
function SortTh({ col, sort, onSort, wide }: { col: SortCol; sort: { col: SortCol; dir: 1 | -1 }; onSort: (next: { col: SortCol; dir: 1 | -1 }) => void; wide?: boolean }) {
  const h = SORT_COLS.find(([c]) => c === col)?.[1] ?? col;
  const on = sort.col === col;
  return (
    <th className={`whitespace-nowrap px-2 py-2 text-right ${wide ? "" : "w-px"}`} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button
        type="button"
        className={`inline-flex items-center gap-1 hover:text-ink ${on ? "font-bold text-ink" : ""}`}
        onClick={() => onSort({ col, dir: on ? (sort.dir === 1 ? -1 : 1) : col === "jobs" ? -1 : 1 })}
        title={`מיון לפי ${h}`}
      >
        {h}
        <span aria-hidden className={on ? "" : "opacity-30"}>{on && sort.dir === -1 ? "▲" : "▼"}</span>
      </button>
    </th>
  );
}

function ScrapTab({ onNote }: { onNote: (t: string) => void }) {
  const [months, setMonths] = useState<number>(DEFAULT_SCRAP_MONTHS);
  const [all, setAll] = useState<DieRow[]>([]);
  const [noHistory, setNoHistory] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "open" | "planned" | "scrapped">("all");
  /** כמו במלאי: ברירת המחדל רק מבלטים עם מיקום */
  const [place, setPlace] = useState<"" | "with" | "without">("with");
  /** מיון לפי עמודה; ברירת המחדל מהישן לחדש */
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: "lastUsed", dir: 1 });
  const load = useCallback(async () => {
    const res = await scrapList({ data: months });
    if (!res.ok) return onNote(res.error);
    setAll(res.data.rows);
    setNoHistory(res.data.noHistory);
    setPicked([]);
  }, [months, onNote]);
  useEffect(() => void load(), [load]);
  // חיפוש כמו במלאי (DOT, לקוח, מיקום, עבודה); צמצום לפי מצב. מבלט שנזרק נשאר ברשימה, מסומן
  const rows = all
    .filter((r) => show === "all" || (show === "scrapped" ? r.status === "scrapped" : show === "planned" ? Boolean(r.planned) : r.status !== "scrapped"))
    .filter((r) => dieMatches(r, q))
    .filter((r) => !place || (place === "with" ? Boolean(r.location) : !r.location))
    .sort((a, b) => compareDies(a, b, sort.col, sort.dir));
  const open = rows.filter((r) => r.status !== "scrapped");
  const sortName = SORT_COLS.find(([col]) => col === sort.col)?.[1] ?? "";
  const order = sort.col === "lastUsed" && sort.dir === 1 ? "מהישן לחדש" : `לפי ${sortName}${sort.dir === -1 ? " (הפוך)" : ""}`;
  const placeNote = place === "with" ? " · רק עם מיקום" : place === "without" ? " · בלי מיקום" : "";
  const scrappedCount = all.filter((r) => r.status === "scrapped").length;
  return (
    <>
      <div className="no-print flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm font-semibold">
          בלי שימוש לפחות
          <select className="h-12 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            {SCRAP_PERIODS.map((m) => (
              <option key={m} value={m}>
                {m} חודשים{m >= 24 ? ` · ${m / 12} שנים` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-48 flex-1 gap-1 text-sm font-semibold">
          חיפוש (DOT, לקוח, מיקום, עבודה)
          <TextInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="למשל 163005 או שם לקוח" inputMode="search" />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          הצג
          <select className="h-12 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
            <option value="all">הכל</option>
            <option value="open">לזריקה (עוד לא נזרקו)</option>
            <option value="planned">מיועדים לזריקה</option>
            <option value="scrapped">נזרקו</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          מיקום
          <select className="h-12 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2" value={place} onChange={(e) => setPlace(e.target.value as typeof place)}>
            <option value="">הכל</option>
            <option value="with">רק עם מיקום</option>
            <option value="without">בלי מיקום</option>
          </select>
        </label>
        <WriteOnly>
        <BarButton
          disabled={!picked.length}
          onClick={() =>
            void scrapDies({ data: { ids: picked, note: `רשימת זריקה · ${months} חודשים בלי שימוש` } }).then((r) =>
              r.ok ? (onNote(`${heNum(r.data)} מבלטים סומנו כנזרקו ויצאו מהמלאי — נשארים ברשימה, מסומנים`), void load()) : onNote(r.error),
            )
          }
        >
          סימון לזריקה ({heNum(picked.length)})
        </BarButton>
        {/* ייעוד: נשאר במלאי ובמקומו, ומופיע ברשימה בכל תקופה עד שזורקים בפועל */}
        <BarButton
          tone="ghost"
          disabled={!picked.length}
          onClick={() =>
            void planDieScrap({ data: { ids: picked, on: true, note: `רשימת זריקה · ${months} חודשים בלי שימוש` } }).then((r) =>
              r.ok ? (onNote(`${heNum(r.data)} מבלטים סומנו "מיועד לזריקה" — עדיין במלאי, עד שזורקים בפועל`), void load()) : onNote(r.error),
            )
          }
        >
          מיועד לזריקה ({heNum(picked.length)})
        </BarButton>
        </WriteOnly>
      </div>
      <ListPrint
        onNote={onNote}
        title={`מחסן מבלטים — רשימת זריקה · ${months} חודשים בלי שימוש`}
        note={`${heNum(rows.length)} מבלטים, ${order}${placeNote}${q ? ` · חיפוש: ${q}` : ""}${show === "open" ? " · לזריקה" : show === "planned" ? " · מיועדים לזריקה" : show === "scrapped" ? " · נזרקו" : ""}`}
        cols={[
          ["✓", 4],
          ["DOT", 12],
          ["שימוש אחרון", 10],
          ["מצב", 8],
          ["מיקום", 12],
          ["פקעות", 6],
          ["לקוח אחרון", 24],
          ["עבודה אחרונה", 24],
        ]}
        rows={rows.map((r) => [
          r.status === "scrapped" ? "✗" : "",
          r.dot,
          day(r.lastUsed),
          r.status === "scrapped" ? "נזרק" : r.planned ? `${r.statusLabel} · מיועד לזריקה` : r.statusLabel,
          r.location || "—",
          heNum(r.jobs),
          r.lastCustomer || "—",
          [r.lastItem, r.lastJob].filter(Boolean).join(" · ") || "—",
        ])}
      />
      <p className="screen-only text-sm text-muted">
        {heNum(rows.length)} מבלטים בלי שימוש {months} חודשים ויותר, {order}{placeNote}{scrappedCount ? ` · ${heNum(scrappedCount)} כבר נזרקו (מסומנים)` : ""}.
        {noHistory ? ` ${heNum(noHistory)} מבלטים "אין היסטוריה" לא נכנסים לרשימה — לא נזרקים לבד.` : ""}
      </p>
      <div className="screen-only">
        <DataTable fit>
          <thead>
            <tr className="bg-paper text-muted">
              <th className="px-2 py-2 text-right">
                <WriteOnly>
                  <input
                    type="checkbox"
                    aria-label="סימון כל מה שעוד לא נזרק"
                    checked={open.length > 0 && open.every((r) => picked.includes(r.id))}
                    onChange={(e) => setPicked(e.target.checked ? open.map((r) => r.id) : [])}
                  />
                </WriteOnly>
              </th>
              {(["dot", "lastUsed", "status", "location", "jobs", "customer", "job"] as SortCol[]).map((col) => (
                <SortTh key={col} col={col} sort={sort} onSort={setSort} wide={col === "job" || col === "customer"} />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const gone = r.status === "scrapped";
              return (
                <tr key={r.id} className={gone ? "bg-paper text-muted" : "even:bg-paper"}>
                  <td className="px-2 py-2">
                    {gone ? (
                      <span aria-label="נזרק">✗</span>
                    ) : (
                      <WriteOnly>
                        <input
                          type="checkbox"
                          aria-label={`סימון ${r.dot}`}
                          checked={picked.includes(r.id)}
                          onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, r.id] : cur.filter((x) => x !== r.id)))}
                        />
                      </WriteOnly>
                    )}
                  </td>
                  {/* DOT מהמערכת הישנה לפעמים עם הערה ארוכה — נשבר לשורות בתוך עמודה צרה */}
                  <td className={`max-w-44 break-words px-2 py-2 text-right ${r.dot.length > 18 ? "text-xs font-semibold" : "whitespace-nowrap font-bold"}`}>
                    <span dir="ltr">{bareDot(r.dot)}</span>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2">{day(r.lastUsed)}</td>
                  <td className="px-2 py-2">
                    <StatusBadge row={r} />
                  </td>
                  <td className="px-2 py-2">{r.location || "—"}</td>
                  <td className="px-2 py-2">{heNum(r.jobs)}</td>
                  <td className="px-2 py-2">{r.lastCustomer || "—"}</td>
                  <td className="px-2 py-2">
                    {r.lastJob || (r.lastItem ? "" : "—")}
                    {r.lastItem ? <span className="block text-xs text-muted" dir="ltr">{r.lastItem}</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      </div>
    </>
  );
}

function WaitTab({ onNote }: { onNote: (t: string) => void }) {
  const [rows, setRows] = useState<DieWait[]>([]);
  const [dots, setDots] = useState<Record<string, string>>({});
  const [ordered, setOrdered] = useState<OrderedDie[]>([]);
  const [receiving, setReceiving] = useState<OrderedDie | null>(null);
  const load = useCallback(async () => {
    const res = await waitingForDie();
    if (!res.ok) return onNote(res.error);
    setRows(res.data);
    const o = await orderedDies();
    if (o.ok) setOrdered(o.data);
  }, [onNote]);
  useEffect(() => void load(), [load]);
  return (
    <>
      <section className="grid gap-2" aria-label="מבלטים שהוזמנו">
        <h2 className="font-bold">מבלטים שהוזמנו / זוהו במייל — ממתינים להגעה ({heNum(ordered.length)})</h2>
        <p className="text-sm text-muted">
          מבלט שזוהה במייל של ספק מבלטים או בהזמנת לקוח נרשם כאן, ונפתחת משימה לאשר אותו (מנהל קדם דפוס). כשהוא מגיע — «קליטה במחסן» עם מיקום. לא שלנו — «הסרה».
        </p>
        {ordered.length === 0 ? <p className="text-sm">אין מבלטים שממתינים להגעה.</p> : null}
        {ordered.length ? (
          <DataTable>
            <thead>
              <tr className="bg-paper text-muted">
                {["DOT", "מאיפה", "מאז", "פעולה"].map((h) => (
                  <th key={h} className="px-2 py-2 text-right">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ordered.map((d) => (
                <tr key={d.id} className="even:bg-paper">
                  <td className="px-2 py-2 font-semibold">{dotText(d.dot)}</td>
                  <td className="px-2 py-2 text-sm">{d.orderedFor ? `הוזמן עבור פקע ${d.orderedFor}` : d.mail || d.note || "—"}</td>
                  <td className="px-2 py-2">{day(d.since)}</td>
                  <td className="px-2 py-2">
                    <span className="flex flex-wrap gap-1">
                      <WriteOnly>
                      <BarButton onClick={() => setReceiving(d)}>קליטה במחסן</BarButton>
                      {d.fromMail && !d.orderedFor ? (
                        <BarButton
                          tone="ghost"
                          onClick={() => {
                            if (!window.confirm(`${dotText(d.dot)} אינו מבלט שלנו? הוא יוסר מהרשימה והמשימה שלו תיסגר.`)) return;
                            void dismissDie({ data: d.id }).then((x) => (x.ok ? (onNote(`${dotText(d.dot)} הוסר`), void load()) : onNote(x.error)));
                          }}
                        >
                          הסרה
                        </BarButton>
                      ) : null}
                      </WriteOnly>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
      </section>
      {receiving ? (
        <NewDieDialog
          initialDot={receiving.dot}
          onClose={() => setReceiving(null)}
          onSaved={(_id, dot) => {
            setReceiving(null);
            onNote(`${dotText(dot)} הגיע ונקלט במחסן`);
            void load();
          }}
        />
      ) : null}
      <h2 className="font-bold">פקעות שממתינות למבלט</h2>
      <p className="text-sm text-muted">
        פקעות שהודפסו (או כבר בשטאנץ) ואין להן מבלט במלאי. בלי מבלט אין התחלה, משטח או סיום שטאנץ. מזמינים מבלט חדש או מקשרים DOT קיים.
      </p>
      {rows.length === 0 ? <p className="text-sm">אין פקעות שממתינות למבלט.</p> : null}
      <DataTable>
        <thead>
          <tr className="bg-paper text-muted">
            {["פקע", "מצב", "לקוח", "מק״ט", "DOT", "פעולה"].map((h) => (
              <th key={h} className="px-2 py-2 text-right">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.woId} className="even:bg-paper">
              <td className="px-2 py-2 font-semibold">
                {r.woNo}
                {r.atDie ? <span className="ms-1 text-xs text-muted">בשטאנץ</span> : null}
              </td>
              <td className="px-2 py-2">
                <span className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${r.state === "waiting" ? "bg-[#fde2e2] text-[#9f1239]" : "bg-setup"}`}>{r.stateLabel}</span>
              </td>
              <td className="px-2 py-2">{r.customer}</td>
              <td className="px-2 py-2">{r.itemCode}</td>
              <td className="px-2 py-2" dir="ltr">
                {r.dot || "—"}
              </td>
              <td className="px-2 py-2">
                <WriteOnly>
                <span className="flex flex-wrap items-center gap-1">
                  <input
                    className="h-10 w-32 rounded-lg border border-line px-2"
                    dir="ltr"
                    placeholder="DOT"
                    aria-label={`DOT לפקע ${r.woNo}`}
                    value={dots[r.woId] ?? ""}
                    onChange={(e) => setDots((cur) => ({ ...cur, [r.woId]: e.target.value }))}
                  />
                  <BarButton
                    tone="ghost"
                    disabled={!dots[r.woId]}
                    onClick={() => void linkDie({ data: { woId: r.woId, dot: dots[r.woId] ?? "" } }).then((x) => (x.ok ? (onNote(`פקע ${r.woNo} קושרה ל־${dotText(dots[r.woId])}`), void load()) : onNote(x.error)))}
                  >
                    קישור DOT קיים
                  </BarButton>
                  {r.state === "waiting" || r.state === "scrapped" ? (
                    <BarButton
                      onClick={() =>
                        void orderDie({ data: { woId: r.woId, dot: dots[r.woId] ?? "", note: "" } }).then((x) =>
                          x.ok ? (onNote(`הוזמן מבלט ${x.data.dot} לפקע ${r.woNo}`), void load()) : onNote(x.error),
                        )
                      }
                    >
                      הזמנת מבלט חדש
                    </BarButton>
                  ) : null}
                </span>
                </WriteOnly>
              </td>
            </tr>
          ))}
        </tbody>
      </DataTable>
    </>
  );
}

/** הדפסה: טבלה נפרדת לרוחב הדף, עמודות ברוחב קבוע (באחוזים), כותרת שחוזרת בכל עמוד */
function PrintTable({ title, note, cols, rows }: { title: string; note: string; cols: [string, number][]; rows: string[][] }) {
  return (
    <div className="die-print" dir="rtl">
      <h1>{title}</h1>
      <p>
        {note} · הודפס {fmtDateTime(new Date())}
      </p>
      <table>
        <colgroup>
          {cols.map(([h, w]) => (
            <col key={h} style={{ width: `${w}%` }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {cols.map(([h]) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>
                  <bdi>{c}</bdi>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** המדפסת האחרונה שנבחרה להדפסת רשימות (בדפדפן הזה) */
const LAST_PRINTER = "netiv-dies-printer";

/** שורות בעמוד A4 כשהרשימה נשלחת למדפסת (כותרת + 38 שורות) */
const ROWS_PER_PAGE = 38;

/**
 * הדפסת רשימה: לכל מדפסת A4 בארגון (דרך סוכן ההדפסה, בעמודי A4 מסודרים) או מהדפדפן.
 * רשימה ארוכה נשלחת בכמה עבודות (עד 10 עמודים בכל אחת).
 */
function ListPrint({ title, note, cols, rows, onNote }: { title: string; note: string; cols: [string, number][]; rows: string[][]; onNote: (t: string) => void }) {
  const [printers, setPrinters] = useState<A4Printer[]>([]);
  const [printerId, setPrinterId] = useState("");
  const [busy, setBusy] = useState(false);
  const [paging, setPaging] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // רק מדפסות שאפשר להדפיס בהן עכשיו דף A4 (מותקנות במחשב ההדפסה, והוא מחובר ורואה אותן); המדפסת האחרונה שנבחרה נזכרת
    void listA4Printers().then((res) => {
      if (!res.ok) return onNote(res.error);
      setPrinters(res.data);
      let last = "";
      try {
        last = safeLocal.getItem(LAST_PRINTER) ?? "";
      } catch {
        last = "";
      }
      const ready = res.data.filter((p) => p.ready);
      setPrinterId((cur) => cur || (ready.some((p) => p.id === last) ? last : ready[0]?.id ?? ""));
    });
  }, [onNote]);
  function choose(id: string) {
    setPrinterId(id);
    try {
      safeLocal.setItem(LAST_PRINTER, id);
    } catch {
      // בלי זיכרון — לא נורא
    }
  }
  const pages: string[][][] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_PAGE) pages.push(rows.slice(i, i + ROWS_PER_PAGE));
  if (!pages.length) pages.push([]);
  async function send() {
    const printer = printers.find((p) => p.id === printerId);
    if (!printer) return onNote("בחרו מדפסת");
    if (!printer.ready) return onNote(`${printer.name}: ${printer.why}`);
    setBusy(true);
    setPaging(true);
    onNote(`מכין ${heNum(pages.length)} עמודים להדפסה…`);
    try {
      await new Promise((r) => window.setTimeout(r, 60));
      if (!holder.current) throw new Error("לא הצלחתי להכין את העמודים");
      const pngs = await sheetsToPng(holder.current, ".die-page", 150, { fontCss: await signFontCss() });
      let job = "";
      // 5 עמודים בכל שליחה — בקשה קטנה מספיק לשרת גם ברשימה ארוכה
      for (let i = 0; i < pngs.length; i += 5) {
        onNote(`שולח ל${printer.name}: עמודים ${i + 1}–${Math.min(i + 5, pngs.length)} מתוך ${pngs.length}…`);
        const res = await printDocumentPages({
          data: { printerId: printer.id, refId: "dies", title: `${title} · עמודים ${i + 1}–${Math.min(i + 5, pngs.length)}`, copies: 1, pages: pngs.slice(i, i + 5) },
        });
        if (!res.ok) return onNote(res.error);
        job = res.data.jobId;
      }
      onNote(`${heNum(pngs.length)} עמודים נשלחו ל${printer.name}`);
      if (job) await waitForPrint(job, (text) => onNote(`${printer.name}: ${text}`));
    } catch (e) {
      onNote(e instanceof Error ? e.message : "לא הצלחתי להדפיס");
    } finally {
      setBusy(false);
      setPaging(false);
    }
  }
  return (
    <>
      <div className="no-print flex flex-wrap items-end gap-2">
        <label className="grid min-w-56 gap-1 text-sm font-semibold">
          מדפסת
          <select className="h-11 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card px-2" value={printerId} onChange={(e) => choose(e.target.value)} disabled={busy}>
            {printers.length && !printers.some((p) => p.ready) ? <option value="">אין מדפסת זמינה</option> : null}
            {printers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.ready}>
                {printerOptionLabel(p)}
                {p.ready ? "" : ` — לא זמינה: ${p.why}`}
              </option>
            ))}
          </select>
        </label>
        <BarButton disabled={busy || !printers.find((p) => p.id === printerId)?.ready || !rows.length} onClick={() => void send()}>
          {busy ? "מדפיס…" : `הדפסה למדפסת (${heNum(rows.length)})`}
        </BarButton>
        <BarButton tone="ghost" onClick={printAfterPaint}>
          הדפסה מהדפדפן
        </BarButton>
      </div>
      <PrintTable title={title} note={note} cols={cols} rows={rows} />
      {paging ? (
        <div ref={holder} style={{ display: "none" }} dir="rtl">
          {pages.map((chunk, n) => (
            <section key={n} className="die-page" style={{ width: "210mm", height: "297mm", padding: "10mm", background: "#fff", color: "#000", fontFamily: SIGN_FONT, boxSizing: "border-box" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "2mm" }}>
                <strong style={{ fontSize: "13pt" }}>{title}</strong>
                <span style={{ fontSize: "9pt" }}>
                  עמוד {n + 1} מתוך {pages.length}
                </span>
              </div>
              <p style={{ fontSize: "9pt", margin: "0 0 2mm" }}>
                {note} · הודפס {fmtDateTime(new Date())}
              </p>
              <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", fontSize: "8.5pt" }}>
                <colgroup>
                  {cols.map(([h, w]) => (
                    <col key={h} style={{ width: `${w}%` }} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    {cols.map(([h]) => (
                      <th key={h} style={{ border: "0.2mm solid #888", padding: "0.8mm 1.2mm", textAlign: "right", background: "#e5e7eb" }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {chunk.map((r, i) => (
                    <tr key={i} style={{ height: "6mm" }}>
                      {r.map((c, j) => (
                        <td key={j} style={{ border: "0.2mm solid #888", padding: "0.5mm 1.2mm", textAlign: "right", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          <bdi>{c}</bdi>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** שאלה פתוחה: המבלט (או מערכת הפירוק) רשום ביותר ממקום אחד. בוחרים — והמקום נכתב גם בכל הפקעות עם ה־DOT */
function QuestionBox({ die, onSaved, onNote }: { die: DieDetail; onSaved: (t: string) => void; onNote: (t: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [other, setOther] = useState({ die: "", strip: "" });
  const q = die.question!;
  async function answer(kind: "die" | "strip", place: string) {
    setBusy(true);
    const res = await answerDieLocation({ data: { id: die.id, kind, place } });
    setBusy(false);
    if (res.ok) onSaved(`${dotText(die.dot)}: ${kind === "die" ? "מיקום המבלט" : "מיקום מערכת הפירוק"} — ${place} (עודכן ב־${heNum(res.data.jobs)} הזמנות)`);
    else onNote(res.error);
  }
  return (
    <div className="grid gap-3 rounded-lg border-2 border-setup bg-setup/20 p-3">
      <p className="font-bold">מיקום לבדיקה — רשום ביותר ממקום אחד. איפה הוא באמת?</p>
      {(["die", "strip"] as const).map((kind) =>
        q[kind].length ? (
          <div key={kind} className="grid gap-1">
            <p className="text-sm font-semibold">{kind === "die" ? "המבלט" : "מערכת הפירוק"}</p>
            <div className="flex flex-wrap gap-2">
              {q[kind].map((p, i) => (
                <button
                  key={p.place + i}
                  type="button"
                  disabled={busy}
                  onClick={() => void answer(kind, p.place)}
                  className="rounded-lg border border-line bg-card px-3 py-2 text-right text-sm hover:border-action disabled:opacity-50"
                >
                  <span className="block font-bold">{p.place}</span>
                  <span className="block text-xs text-muted">{p.source}</span>
                </button>
              ))}
            </div>
            <span className="flex gap-2">
              <input
                className="h-10 flex-1 rounded-lg border border-line bg-card px-2 text-sm"
                placeholder="מקום אחר"
                value={other[kind]}
                onChange={(e) => setOther((cur) => ({ ...cur, [kind]: e.target.value }))}
              />
              <BarButton tone="ghost" disabled={busy || !other[kind].trim()} onClick={() => void answer(kind, other[kind].trim())}>
                שמור
              </BarButton>
            </span>
          </div>
        ) : null,
      )}
    </div>
  );
}

/** טעינת קובץ מיקומים (Excel של הבדיקה הפיזית): קודם תצוגה של מה שישתנה, ואז החלה */
function LocationImport({ onDone, onNote }: { onDone: () => void; onNote: (t: string) => void }) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [preview, setPreview] = useState<LocationPreview | null>(null);
  const [busy, setBusy] = useState(false);
  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("לא הצלחתי לקרוא את הקובץ"));
        r.readAsDataURL(f);
      });
      const res = await previewDieLocations({ data: { file: data } });
      if (!res.ok) return onNote(res.error);
      setFile({ name: f.name, data });
      setPreview(res.data);
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!file) return;
    setBusy(true);
    const res = await applyDieLocations({ data: { file: file.data } });
    setBusy(false);
    if (!res.ok) return onNote(res.error);
    setFile(null);
    setPreview(null);
    onNote(
      `נטען: ${heNum(res.data.updated)} מבלטים עודכנו, ${heNum(res.data.created)} חדשים, ${heNum(res.data.scrapped)} סומנו כנזרקו, ${heNum(res.data.questions)} שאלות פתוחות · מאפייני השטאנץ עודכנו ב־${heNum(res.data.jobs)} הזמנות`,
    );
    onDone();
  }
  return (
    <>
      <label className={`inline-flex h-12 cursor-pointer items-center rounded-lg border border-line bg-card px-3 text-sm font-semibold ${busy ? "opacity-50" : ""}`}>
        {busy && !preview ? "קורא…" : "טעינת קובץ מיקומים"}
        <input type="file" accept=".xlsx" className="hidden" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
      </label>
      {preview && file ? (
        <div className="no-print fixed inset-0 z-50 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label="טעינת מיקומים">
          <div className="grid w-full max-w-xl gap-3 rounded-2xl bg-card p-4">
            <h2 className="text-lg font-bold">מיקומי מבלטים · {file.name}</h2>
            <ul className="grid gap-1 text-sm">
              <li>
                {heNum(preview.dies)} מבלטים בקובץ — {heNum(preview.known)} כבר במחסן, {heNum(preview.fresh)} ייפתחו חדשים
              </li>
              {preview.byDigits ? <li>{heNum(preview.byDigits)} מהם נמצאו במחסן בכתיב אחר (לפי הספרות: 150922 = MY150922)</li> : null}
              {preview.ambiguous.length ? (
                <li className="font-semibold text-late-ink">
                  לא עודכנו — יותר ממבלט אחד במחסן עם אותן ספרות (לעדכן ידנית): {preview.ambiguous.join(" · ")}
                </li>
              ) : null}
              {preview.doubles.length ? <li className="text-muted">מבלטים כפולים במחסן (אותן ספרות, שני כתיבים): {preview.doubles.join(" · ")}</li> : null}
              <li>{heNum(preview.withLocation)} עם מיקום (המקום שנבדק אחרון)</li>
              <li>
                {heNum(preview.withStrip)} עם מערכת פירוק · {heNum(preview.stripElsewhere)} מהן במקום אחר מהמבלט
              </li>
              <li className="font-semibold">{heNum(preview.questions)} רשומים ביותר ממקום אחד — ייפתחו כשאלות לבדיקה</li>
              <li>{heNum(preview.scrap)} יסומנו כנזרקו (הושמדו / ברשימת השמדה, ולא נמצאים על מדף)</li>
              <li>{heNum(preview.notes)} יקבלו הערה (לא נמצא בבדיקה / רשום גם ברשימת השמדה)</li>
              {preview.skipped.length ? <li className="text-muted">לא מספרים (דולגו): {preview.skipped.join(" · ")}</li> : null}
            </ul>
            <p className="text-sm text-muted">המיקום נכתב גם ב"מיקום המבלט" וב"מיקום מערכת הפירוק" במאפייני השטאנץ של כל הפקעות עם אותו DOT.</p>
            <div className="max-h-48 overflow-auto rounded-lg border border-line text-xs">
              {preview.sample.map((x, i) => (
                <p key={i} className="border-b border-line px-2 py-1 last:border-0">
                  <bdi className="font-bold">{x.dot}</bdi> · {x.location || "—"}
                  {x.stripLocation && x.stripLocation !== x.location ? ` · פירוק: ${x.stripLocation}` : ""}
                  {x.question ? " · שאלה" : ""}
                  {x.scrap ? ` · ${x.scrap}` : ""}
                  {x.notes ? ` · ${x.notes}` : ""}
                </p>
              ))}
            </div>
            <div className="flex gap-2">
              <BarButton disabled={busy} onClick={() => void apply()}>
                {busy ? "טוען…" : "החלה"}
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => (setFile(null), setPreview(null))}>
                ביטול
              </BarButton>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

const PLACE_STATE: Record<DieAuditRow["place"], { text: string; tone: string }> = {
  ok: { text: "תקין", tone: "bg-run text-run-ink" },
  fill: { text: "ריק — יושלם מהמחסן", tone: "bg-risk text-risk-ink" },
  differs: { text: "שונה מהמחסן", tone: "bg-late text-late-ink" },
  none: { text: "אין מיקום במחסן", tone: "bg-wait text-ink" },
};

/**
 * בדיקת הוראות השטאנץ בפקעות: לכל פקע עם מבלט — במחסן? (גם בכתיב אחר), מיקום בהוראות מול המחסן,
 * מאפיינים שחסרים מול הפקע המקשרת / הקודמת עם אותו מבלט (ישנה / חדשה), ופרמטרים מהישנה בלי שדה בחדשה.
 * השלמה — רק לפקעות פתוחות ורק שדות ריקים, אחרי אישור.
 */
function AuditTab({ onNote }: { onNote: (t: string) => void }) {
  const [scope, setScope] = useState<"release" | "all">("release");
  const [audit, setAudit] = useState<DieAudit | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const load = useCallback(async () => {
    setAudit(null);
    const res = await dieAudit({ data: { scope } });
    if (!res.ok) onNote(res.error);
    else setAudit(res.data);
  }, [scope, onNote]);
  useEffect(() => {
    void load();
  }, [load]);
  const fillable = (audit?.rows ?? []).filter((r) => ["draft", "released", "held"].includes(r.status) && (r.place === "fill" || r.missing.length > 0));
  async function fill() {
    setBusy(true);
    const res = await fillDieTraits({ data: { woIds: fillable.map((r) => r.woId) } });
    setBusy(false);
    setConfirm(false);
    if (!res.ok) return onNote(res.error);
    onNote(`הושלמו הוראות שטאנץ ב־${heNum(res.data.jobs)} פקעות (רק שדות ריקים)`);
    await load();
  }
  const c = audit?.counts;
  return (
    <section className="grid gap-3" aria-label="בדיקת פקעות">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["release", "פקעות בשחרור"],
            ["all", "כל המסד"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={scope === id}
            onClick={() => setScope(id)}
            className={`h-10 rounded-full border px-4 text-sm font-semibold ${scope === id ? "border-header bg-header text-card" : "border-line bg-card"}`}
          >
            {label}
          </button>
        ))}
        {fillable.length > 0 && !confirm ? (
          <BarButton tone="ghost" disabled={busy} onClick={() => setConfirm(true)}>
            השלמה ל־{heNum(fillable.length)} פקעות פתוחות
          </BarButton>
        ) : null}
        {confirm ? (
          <span className="flex flex-wrap items-center gap-2 rounded-lg bg-setup px-3 py-1.5 text-sm">
            ימלא רק שדות ריקים ב־{heNum(fillable.length)} פקעות פתוחות (מיקום מהמחסן, מאפיינים מהפקע המקשרת / הקודמת). להמשיך?
            <BarButton disabled={busy} onClick={() => void fill()}>
              כן, להשלים
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => setConfirm(false)}>
              ביטול
            </BarButton>
          </span>
        ) : null}
      </div>
      {!audit ? <p className="text-sm text-muted">בודק…</p> : null}
      {audit && c ? (
        <>
          <p className="text-sm">
            {heNum(audit.total)} פקעות עם שטאנץ ומבלט · במחסן {heNum(c.inStore)} (מהן בכתיב אחר {heNum(c.alias)}) · לא במחסן {heNum(c.notInStore)} · מיקום תקין {heNum(c.placeOk)} · ריק
            ויושלם {heNum(c.placeFill)} · שונה מהמחסן {heNum(c.placeDiffers)} · חסרים מאפיינים מול המקור {heNum(c.missingTraits)}
          </p>
          <DataTable fit>
            <thead>
              <tr className="bg-paper text-muted">
                {["פקע", "מבלט", "במחסן", "מיקום במחסן", "מיקום בהוראות", "חסר מול המקור", "המקור"].map((h) => (
                  <th key={h} className="px-2 py-2 text-right">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {audit.rows.map((r) => (
                <tr key={r.woId} className="border-t border-line align-top" data-wo={r.woNo}>
                  <td className="px-2 py-1.5 font-semibold">
                    {r.woNo}
                    <span className="block text-xs font-normal text-muted">
                      {r.legacy ? "מהישנה" : "חדשה"} · {r.status === "draft" ? "בשחרור" : r.status === "done" ? "הסתיימה" : "ברצפה"}
                    </span>
                  </td>
                  <td className="px-2 py-1.5" dir="ltr">
                    {bareDot(r.dot)}
                  </td>
                  <td className="px-2 py-1.5">
                    {r.store === "none" ? <span className="rounded bg-late px-1.5 text-xs font-semibold text-late-ink">לא במחסן</span> : r.storeStatus}
                    {r.store === "alias" ? <span className="block text-xs text-muted">בכתיב אחר</span> : null}
                  </td>
                  <td className="px-2 py-1.5">{r.storePlace || "—"}</td>
                  <td className="px-2 py-1.5">
                    {r.jobPlace || "—"}
                    <span className={`mt-0.5 block w-fit rounded px-1.5 text-xs font-semibold ${PLACE_STATE[r.place].tone}`}>{PLACE_STATE[r.place].text}</span>
                  </td>
                  <td className="px-2 py-1.5">{r.missing.length ? r.missing.join(" · ") : "—"}</td>
                  <td className="px-2 py-1.5">
                    {r.sourceWoNo ? (
                      <>
                        {r.sourceWoNo}
                        <span className="block text-xs text-muted">
                          {r.sourceWhy === "linked" ? "המקשרת" : "קודמת עם אותו מבלט"} · {r.sourceLegacy ? "מהישנה" : "חדשה"}
                        </span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
          {audit.unmapped.length ? (
            <section className="grid gap-1 rounded-lg border border-risk-ink/30 bg-risk/50 p-3 text-sm" aria-label="פרמטרים מהישנה בלי שדה">
              <h3 className="font-bold">פרמטרים מהמערכת הישנה שאין להם שדה בחדשה — לא נוחש לאן הם הולכים</h3>
              <ul className="grid gap-0.5">
                {audit.unmapped.map((u) => (
                  <li key={`${u.center}|${u.label}`}>
                    <span className="font-semibold">
                      {u.center} · {u.label}
                    </span>{" "}
                    — {heNum(u.jobs)} פקעות · למשל {u.example}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
