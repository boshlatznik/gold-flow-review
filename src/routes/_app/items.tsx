import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Note, Shell, SuggestInput, useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import {
  createItem,
  getItemCard,
  itemDuplicates,
  ITEMS_PAGE,
  listCustomers,
  listItemsPage,
  mergeItems,
  setItemStatus,
  updateItem,
  type DuplicateGroup,
  type ItemCardView,
  type ItemRow,
  setItemAux,
} from "@/lib/mes/api";
import { heNum, type CustomerCard } from "@/lib/mes/catalog";
import { fmtDate } from "@/lib/mes/rules/dates";
import { ITEM_STATUS, type ItemStatus } from "@/lib/mes/rules/items";
import { customerOptions } from "@/lib/mes/suggest";
import { HashCounter } from "@/components/hash-counter";
import { IMOVEIN, ITEMIN } from "@/lib/mes/rules/hash-limits";

export const Route = createFileRoute("/_app/items")({
  component: ItemsPage,
});

const FIELD = "h-11 w-full rounded-xl border-[1.5px] border-[#e7e2d6] bg-white px-3 text-[15px] text-[#111] outline-none focus:border-[#c39540]";
const LABEL = "grid gap-1 text-[12px] font-semibold text-[#6b6458]";
const CARD = "rounded-[20px] border-[1.5px] border-[#e7e2d6] bg-white p-4";
/** כפתור גלולה — 36, כמו החיפוש והסינון: פקדים בשורה אחת בגובה אחד (בעלים 25.10) */
const PILL = "inline-flex h-9 items-center rounded-full border-[1.5px] border-[#e7e2d6] bg-white px-3.5 text-[14px] font-medium text-[#111] disabled:opacity-50";
const SEARCH = "h-9 min-w-0 max-w-md flex-1 rounded-xl border-[1.5px] border-[#e7e2d6] bg-white px-3 text-[14px] text-[#111] outline-none focus:border-[#c39540]";
const GOLD = "linear-gradient(90deg,#c39540,#f2d47f,#c99b45)";

const STATUS_TONE: Record<ItemStatus, string> = {
  prospect: "bg-[#f3efe4] text-[#5c4615]",
  active: "bg-[#e3f0ea] text-[#1e5b3c]",
  archived: "bg-[#eeeeee] text-[#444]",
  merged: "bg-[#eeeeee] text-[#444]",
};

const FILTERS: { id: string; label: string }[] = [
  { id: "open", label: "פעילים" },
  { id: "prospect", label: "חדשים מהצעה" },
  { id: "archived", label: "בארכיון" },
  { id: "", label: "הכל" },
];

type Draft = { code: string; description: string; customer: string; customerCode: string; barcode: string; dot: string; details: string; notes: string };
const EMPTY: Draft = { code: "", description: "", customer: "", customerCode: "", barcode: "", dot: "", details: "", notes: "" };

/**
 * ניהול פריטים ומק״טים (בעלים 25.10.2026): מק״ט חדש רץ GL-00001 שלא מתנגש, מק״ט הלקוח בנפרד, נעילה אחרי הזמנה,
 * ארכיון במקום מחיקה, חשדות כפילות ומיזוג. רשימה מימין, כרטיס משמאל — כמו הסקיצה.
 */
function ItemsPage() {
  const [rows, setRows] = useState<ItemRow[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("open");
  const [card, setCard] = useState<ItemCardView | null>(null);
  const [mode, setMode] = useState<"view" | "edit" | "new" | "dups">("view");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  // חומר עזר (בעלים 2.11): בעלים ואדמיניסטרציה מסמנים, ושאר מי שרואה את המסך רואה בלבד
  const canMarkAux = hasRole(useProfile(), "admin");
  const [auxDraft, setAuxDraft] = useState(false);
  const [manualCode, setManualCode] = useState(false);
  const [dups, setDups] = useState<DuplicateGroup[]>([]);
  const [keep, setKeep] = useState<Record<number, string>>({});
  /** "מיזוג כל מה שנבחר" ממתין לאישור */
  const [confirmAll, setConfirmAll] = useState(false);
  const [customers, setCustomers] = useState<CustomerCard[]>([]);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (more = false) => {
      const res = await listItemsPage({ data: { q, status, offset: more ? rows.length : 0 } });
      if (!res.ok) return setError(res.error);
      setRows((cur) => (more ? [...cur, ...res.data.rows] : res.data.rows));
      setTotal(res.data.total);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, status],
  );
  useEffect(() => {
    const t = window.setTimeout(() => void load(), 200);
    return () => window.clearTimeout(t);
  }, [load]);
  const loadDups = useCallback(async () => {
    const res = await itemDuplicates();
    if (res.ok) setDups(res.data);
  }, []);
  useEffect(() => {
    void loadDups();
    void listCustomers().then((res) => res.ok && setCustomers(res.data));
  }, [loadDups]);
  const names = useMemo(() => customerOptions(customers), [customers]);

  async function open(id: string) {
    const res = await getItemCard({ data: id });
    if (!res.ok) return setError(res.error);
    setCard(res.data);
    setMode("view");
    setError("");
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setInfo("");
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  const startNew = () => {
    setDraft(EMPTY);
    setAuxDraft(false);
    setManualCode(false);
    setMode("new");
    setError("");
  };
  const startEdit = () => {
    if (!card) return;
    setDraft({ code: card.code, description: card.description, customer: card.customer, customerCode: card.customerCode, barcode: card.barcode, dot: card.dot, details: card.details, notes: card.notes });
    setAuxDraft(card.aux);
    // בעריכה המק״ט הקיים נשאר, אלא אם בוחרים מק״ט חדש אוטומטי (כל עוד לא נעול)
    setManualCode(true);
    setMode("edit");
  };

  const saveNew = () =>
    run(async () => {
      const res = await createItem({ data: { ...draft, code: manualCode ? draft.code : "", aux: canMarkAux && auxDraft } });
      if (!res.ok) return setError(res.error);
      setInfo(`נפתח פריט ${res.data.code}`);
      await load();
      await open(res.data.id);
    });
  const saveEdit = () =>
    run(async () => {
      if (!card) return;
      const res = await updateItem({ data: { id: card.id, ...draft, autoCode: !card.locked && !manualCode } });
      if (!res.ok) return setError(res.error);
      setInfo(`נשמר ${res.data.code}`);
      if (canMarkAux && auxDraft !== card.aux) {
        const marked = await setItemAux({ data: { id: card.id, aux: auxDraft } });
        if (!marked.ok) return setError(marked.error);
        setInfo(`נשמר ${res.data.code} · ${auxDraft ? "סומן חומר עזר" : "הוסר הסימון חומר עזר"}${marked.data.lines ? ` · ${heNum(marked.data.lines)} שורות בהזמנות פתוחות עברו איתו` : ""}`);
      }
      await load();
      await open(card.id);
    });
  const toggleArchive = () =>
    run(async () => {
      if (!card) return;
      const res = await setItemStatus({ data: { id: card.id, status: card.status === "archived" ? "active" : "archived" } });
      if (!res.ok) return setError(res.error);
      await load();
      await open(card.id);
    });
  const merge = (i: number) =>
    run(async () => {
      const group = dups[i];
      const keepId = keep[i];
      if (!group || !keepId) return setError("בוחרים איזה פריט נשאר");
      const res = await mergeItems({ data: { keepId, dropIds: group.items.map((it) => it.id).filter((id) => id !== keepId) } });
      if (!res.ok) return setError(res.error);
      setInfo(`מוזג לתוך ${res.data.code}`);
      await loadDups();
      await load();
      await open(res.data.id);
    });

  /** כל הקבוצות שנבחר בהן פריט שנשאר — במיזוג אחד, אחרי אישור (בעלים 31.10: "נדרש כפתור אישור לכל מה שנבחר יחד") */
  const chosen = dups.map((group, i) => ({ group, keepId: keep[i] ?? "" })).filter((x) => x.keepId && x.group.items.some((it) => it.id === x.keepId));
  const mergeAll = () =>
    run(async () => {
      setConfirmAll(false);
      const failed: string[] = [];
      let done = 0;
      for (const { group, keepId } of chosen) {
        const res = await mergeItems({ data: { keepId, dropIds: group.items.map((it) => it.id).filter((id) => id !== keepId) } });
        if (res.ok) done += 1;
        else failed.push(`${group.label}: ${res.error}`);
      }
      setKeep({});
      if (failed.length) setError(`לא מוזגו ${heNum(failed.length)}: ${failed.join(" · ")}`);
      setInfo(`מוזגו ${heNum(done)} קבוצות`);
      await loadDups();
      await load();
    });

  const field = (k: keyof Draft, label: string, extra: Partial<{ ltr: boolean; disabled: boolean; wide: boolean; after: ReactNode }> = {}) => (
    <label className={`${LABEL} ${extra.wide ? "sm:col-span-2" : ""}`}>
      {label}
      <input className={FIELD} dir={extra.ltr ? "ltr" : undefined} disabled={extra.disabled} value={draft[k]} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} />
      {extra.after}
    </label>
  );

  const form = (isNew: boolean) => (
    <section className={CARD} aria-label={isNew ? "פריט חדש" : "עריכת פריט"}>
      <h2 className="mb-3 text-[18px] font-bold">{isNew ? "פריט חדש" : `עריכת ${card?.code ?? ""}`}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={`${LABEL} sm:col-span-2`}>
          לקוח
          <SuggestInput value={draft.customer} options={names} onChange={(customer) => setDraft((d) => ({ ...d, customer }))} onPick={(o) => setDraft((d) => ({ ...d, customer: o.value }))} inputClassName={FIELD} placeholder="לקוח קיים" />
        </label>
        {/* שם הפריט בחשבשבת: עד 100 תווים — בפריט חדש או בתיאור שהשתנה, לא בדיעבד (CTO 24.11, תוכנית C) */}
        {field("description", "תיאור", { wide: true, after: isNew || draft.description !== card?.description ? <HashCounter value={draft.description} limit={ITEMIN.name.len} hard /> : null })}
        {isNew || !card?.locked ? (
          <div className="grid gap-1 sm:col-span-2">
            <span className="text-[12px] font-semibold text-[#6b6458]">מק״ט</span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="מק״ט">
              <button type="button" role="radio" aria-checked={!manualCode} className={`${PILL} ${!manualCode ? "!border-[#111] !bg-[#111] !text-white" : ""}`} onClick={() => setManualCode(false)}>
                מק״ט חדש אוטומטי (GL-…)
              </button>
              <button type="button" role="radio" aria-checked={manualCode} className={`${PILL} ${manualCode ? "!border-[#111] !bg-[#111] !text-white" : ""}`} onClick={() => setManualCode(true)}>
                {isNew ? "מק״ט קיים — הקלדה" : "מק״ט — הקלדה"}
              </button>
            </div>
            {manualCode ? <input aria-label={isNew ? "מק״ט קיים" : "מק״ט"} className={FIELD} dir="ltr" value={draft.code} onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))} /> : null}
            {/* מפתח הפריט בחשבשבת: עד 20 תווים (rules/items itemCodeProblem) */}
            {manualCode && (isNew || draft.code !== card?.code) ? <HashCounter value={draft.code} limit={IMOVEIN.itemCode.len} hard /> : null}
          </div>
        ) : (
          field("code", "מק״ט · נעול (כבר בהזמנה)", { ltr: true, disabled: true })
        )}
        {field("customerCode", "מק״ט הלקוח", { ltr: true })}
        {field("barcode", "ברקוד", { ltr: true })}
        {field("dot", "DOT (מבלט)", { ltr: true })}
        {field("details", "פרטים (LOT)")}
        {field("notes", "הערות", { wide: true })}
        {canMarkAux ? (
          <label className="flex items-center gap-2 text-[14px] sm:col-span-2">
            <input type="checkbox" className="size-5" checked={auxDraft} onChange={(e) => setAuxDraft(e.target.checked)} aria-label="חומר עזר" />
            חומר עזר: לא נכנס לייצור ולא מגיע למסך הפתיחה, מחויב עם האספקה
          </label>
        ) : null}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="h-9 rounded-full bg-[#111] px-5 text-[14px] font-semibold text-white disabled:opacity-50" onClick={() => void (isNew ? saveNew() : saveEdit())}>
          {isNew ? "פתיחת הפריט" : "שמירה"}
        </button>
        <button type="button" className={PILL} onClick={() => setMode("view")}>
          ביטול
        </button>
      </div>
    </section>
  );

  return (
    <Shell title="פריטים" backTo="/" hint="כל מק״ט עם התיאור והפרטים שלו. מק״ט חדש נפתח אוטומטית (GL-00001) ולא יכול להתנגש — גם לא בכתיב אחר. מק״ט שנכנס להזמנה ננעל; פריט לא נמחק, עובר לארכיון או ממוזג.">
      <div className="flex flex-1 flex-wrap items-start gap-4 p-3">
        <section aria-label="רשימת פריטים" className="flex min-w-0 flex-[999_1_620px] flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-extrabold">
              פריטים <span className="text-[15px] font-medium text-[#6b6458]">· {heNum(total)}</span>
            </h1>
            <button type="button" className="ms-auto h-11 rounded-2xl border-[1.5px] border-[#c39540] px-5 text-[15px] font-semibold text-[#111]" style={{ background: GOLD }} onClick={startNew}>
              + פריט חדש
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input className={SEARCH} placeholder="חיפוש: מק״ט, תיאור, לקוח, מק״ט לקוח, DOT, ברקוד" aria-label="חיפוש פריטים" value={q} onChange={(e) => setQ(e.target.value)} inputMode="search" />
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="מצב">
              {FILTERS.map((f) => (
                <button
                  key={f.id || "all"}
                  type="button"
                  aria-pressed={status === f.id}
                  className={`inline-flex h-9 items-center rounded-full border-[1.5px] px-3 text-[13px] ${status === f.id ? "border-[#c39540] bg-[#fbf6ea] font-semibold text-[#5c4615]" : "border-[#e7e2d6] bg-white text-[#3a352c]"}`}
                  onClick={() => setStatus(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          {dups.length ? (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-2xl border-[1.5px] border-[#f0c9a8] bg-[#fdf3ea] px-4 py-3 text-[14px] text-[#5a3a20]">
              <span className="min-w-0 flex-[1_1_300px]">
                <b className="text-[#7a3a10]">{heNum(dups.length)} חשדות לכפילות</b> · {dups[0]!.label}
              </span>
              <button type="button" className={PILL} onClick={() => setMode("dups")}>
                בדיקה ומיזוג
              </button>
            </div>
          ) : null}
          <Note text={error || info} />
          <div className={`${CARD} overflow-x-auto !p-2`}>
            <table className="w-full min-w-[640px] border-collapse text-[14px]">
              <thead>
                <tr className="text-right text-[12px] text-[#6b6458]">
                  {["מק״ט", "תיאור", "לקוח", "מק״ט לקוח", "DOT", "הזמנה אחרונה", "מצב"].map((h) => (
                    <th key={h} className="border-b-[1.5px] border-[#e7e2d6] px-2 py-2 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={`cursor-pointer border-b border-[#efeae0] hover:bg-[#fffdf8] ${card?.id === r.id ? "bg-[#fffdf8]" : ""}`} onClick={() => void open(r.id)}>
                    <td className="px-2 py-2.5">
                      <button
                        type="button"
                        className="font-semibold"
                        onClick={(e) => {
                          e.stopPropagation();
                          void open(r.id);
                        }}
                      >
                        <bdi dir="ltr">{r.code}</bdi>
                      </button>
                      {r.aux ? <span className="ms-1 rounded-full bg-[#efeae0] px-2 py-0.5 text-[11px] font-semibold">חומר עזר</span> : null}
                    </td>
                    <td className="px-2 py-2.5">{r.description}</td>
                    <td className="px-2 py-2.5">{r.customer || "—"}</td>
                    <td className="px-2 py-2.5">{r.customerCode ? <bdi dir="ltr">{r.customerCode}</bdi> : "—"}</td>
                    <td className="px-2 py-2.5">{r.dot ? <bdi dir="ltr">{r.dot}</bdi> : "—"}</td>
                    <td className="px-2 py-2.5">{r.lastOrder ? fmtDate(r.lastOrder) : "—"}</td>
                    <td className="px-2 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${STATUS_TONE[r.status]}`}>{ITEM_STATUS[r.status]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length ? <p className="p-4 text-[14px] text-[#6b6458]">{q ? "לא נמצאו פריטים" : "עוד אין פריטים"}</p> : null}
          </div>
          {rows.length < total ? (
            <button type="button" className={PILL} onClick={() => void load(true)}>
              עוד {heNum(Math.min(ITEMS_PAGE, total - rows.length))}
            </button>
          ) : null}
        </section>

        <aside aria-label="כרטיס פריט" className="flex min-w-0 flex-[1_1_380px] flex-col gap-3 lg:max-w-[460px]">
          {mode === "new" ? form(true) : null}
          {mode === "edit" && card ? form(false) : null}
          {mode === "dups" ? (
            <section className={CARD} aria-label="כפילויות">
              <h2 className="mb-2 text-[18px] font-bold">חשדות לכפילות</h2>
              <p className="mb-3 text-[13px] text-[#6b6458]">בוחרים איזה פריט נשאר. האחרים מסומנים ״מוזג״ ומפנים אליו; הזמנות והצעות לא משתנות, וההיסטוריה של כולם בכרטיס של הפריט שנשאר.</p>
              {dups.length > 1 ? (
                <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="מיזוג כל מה שנבחר">
                  {confirmAll ? (
                    <>
                      <span className="text-[14px] font-semibold">למזג {heNum(chosen.length)} קבוצות?</span>
                      <button type="button" disabled={busy} className="h-9 rounded-full bg-[#111] px-5 text-[14px] font-semibold text-white disabled:opacity-50" onClick={() => void mergeAll()}>
                        אישור
                      </button>
                      <button type="button" className={PILL} onClick={() => setConfirmAll(false)}>
                        ביטול
                      </button>
                    </>
                  ) : (
                    <button type="button" disabled={busy || !chosen.length} className="h-9 rounded-full bg-[#111] px-5 text-[14px] font-semibold text-white disabled:opacity-50" onClick={() => setConfirmAll(true)}>
                      מיזוג כל מה שנבחר ({heNum(chosen.length)} מתוך {heNum(dups.length)})
                    </button>
                  )}
                </div>
              ) : null}
              <div className="grid gap-3">
                {dups.map((g, i) => (
                  <fieldset key={i} className="grid gap-2 rounded-2xl border-[1.5px] border-[#e7e2d6] p-3">
                    <legend className="px-1 text-[13px] font-semibold">{g.label}</legend>
                    {g.items.map((it) => (
                      <label key={it.id} className="flex items-center gap-2 text-[14px]">
                        <input type="radio" name={`keep-${i}`} className="size-4" checked={keep[i] === it.id} onChange={() => setKeep((k) => ({ ...k, [i]: it.id }))} />
                        <bdi dir="ltr" className="font-semibold">
                          {it.code}
                        </bdi>
                        <span className="min-w-0 truncate text-[#6b6458]">
                          {it.description} · {it.customer || "בלי לקוח"} · {heNum(it.orders)} הזמנות
                        </span>
                      </label>
                    ))}
                    <button type="button" disabled={busy || !keep[i]} className={`${PILL} justify-self-start`} onClick={() => void merge(i)}>
                      מיזוג לפריט שנבחר
                    </button>
                  </fieldset>
                ))}
                {!dups.length ? <p className="text-[14px] text-[#6b6458]">אין חשדות לכפילות</p> : null}
              </div>
            </section>
          ) : null}
          {mode === "view" && card ? (
            <>
              <section className={CARD} aria-label={`פריט ${card.code}`}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[22px] font-extrabold">
                    <bdi dir="ltr">{card.code}</bdi>
                  </h2>
                  <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${STATUS_TONE[card.status]}`}>
                    {card.status === "merged" ? `מוזג לתוך ${card.mergedInto}` : card.locked ? `${ITEM_STATUS[card.status]} · נעול` : ITEM_STATUS[card.status]}
                  </span>
                </div>
                <p className="mb-3 mt-1 text-[16px] font-semibold">{card.description}</p>
                <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[14px]">
                  <dt className="font-semibold text-[#6b6458]">לקוח</dt>
                  <dd>{card.customer || "—"}</dd>
                  <dt className="font-semibold text-[#6b6458]">מק״ט הלקוח</dt>
                  <dd>{card.customerCode ? <bdi dir="ltr">{card.customerCode}</bdi> : "—"}</dd>
                  <dt className="font-semibold text-[#6b6458]">ברקוד</dt>
                  <dd>{card.barcode ? <bdi dir="ltr">{card.barcode}</bdi> : "—"}</dd>
                  <dt className="font-semibold text-[#6b6458]">מבלט</dt>
                  <dd>{card.dot ? <bdi dir="ltr">{card.dot}</bdi> : "—"}</dd>
                  <dt className="font-semibold text-[#6b6458]">פרטים (LOT)</dt>
                  <dd>{card.details || "—"}</dd>
                  {card.aux ? (
                    <>
                      <dt className="font-semibold text-[#6b6458]">חומר עזר</dt>
                      <dd>לא נכנס לייצור, מחויב עם האספקה</dd>
                    </>
                  ) : null}
                  {card.aliases.length ? (
                    <>
                      <dt className="font-semibold text-[#6b6458]">מוזגו לתוכו</dt>
                      <dd>
                        <bdi dir="ltr">{card.aliases.join(", ")}</bdi>
                      </dd>
                    </>
                  ) : null}
                  {card.notes ? (
                    <>
                      <dt className="font-semibold text-[#6b6458]">הערות</dt>
                      <dd>{card.notes}</dd>
                    </>
                  ) : null}
                  <dt className="font-semibold text-[#6b6458]">נפתח</dt>
                  <dd>{fmtDate(card.createdAt)}</dd>
                </dl>
              </section>
              <section className={CARD} aria-label="היסטוריה">
                <h3 className="mb-2 text-[16px] font-bold">היסטוריה</h3>
                <ul className="grid gap-1.5 text-[14px]">
                  {card.history.map((h) => (
                    <li key={`${h.kind}-${h.ref}`} className="flex justify-between gap-2">
                      <span>
                        {h.kind === "order" ? "הזמנה" : "הצעה"} <bdi dir="ltr">{h.ref}</bdi>
                        {h.qty ? ` · ${heNum(h.qty)}` : ""}
                        {h.code !== card.code ? (
                          <span className="text-[#6b6458]">
                            {" "}
                            · <bdi dir="ltr">{h.code}</bdi>
                          </span>
                        ) : null}
                      </span>
                      <span className="text-[#6b6458]">{fmtDate(h.at)}</span>
                    </li>
                  ))}
                  {!card.history.length ? <li className="text-[#6b6458]">עוד אין הצעות והזמנות</li> : null}
                </ul>
                {card.changes.length ? (
                  <>
                    <h3 className="mb-2 mt-4 text-[16px] font-bold">שינויים</h3>
                    <ul className="grid gap-1.5 text-[13px] text-[#3a352c]">
                      {card.changes.map((c, i) => (
                        <li key={i}>
                          <span className="text-[#6b6458]">{fmtDate(c.at)}</span> · {c.what}
                          {c.by ? <span className="text-[#6b6458]"> · {c.by}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </section>
              {card.status !== "merged" ? (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={PILL} onClick={startEdit}>
                    עריכה
                  </button>
                  <button type="button" disabled={busy} className={PILL} onClick={() => void toggleArchive()}>
                    {card.status === "archived" ? "החזרה לפעילים" : "העברה לארכיון"}
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
          {mode === "view" && !card ? <p className={`${CARD} text-[14px] text-[#6b6458]`}>בוחרים פריט מהרשימה, או פותחים פריט חדש.</p> : null}
        </aside>
      </div>
    </Shell>
  );
}
