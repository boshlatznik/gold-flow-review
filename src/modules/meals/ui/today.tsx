/**
 * הזמנות הצהריים של היום — בראש ניהול → ארוחות, לאדמיניסטרציה ולבעלים (בעלים 12.11: "אל תציג לי את המסך כך הזמן, תכניס את זה לאיזור בניהול").
 *
 * כמה הזמינו מכל מנה, רשימה לפי עובד, מי עוד לא הזמין, העתקה והדפסה של ההזמנה המרוכזת למסעדה.
 * כל מנהל מזמין או מתקן בשם עובד, גם אחרי שעת הסגירה. מתרענן כל 20 שניות, רק כשהמסך מוצג.
 * ביום שלא מזמינים בו (שישי, שבת, חג) או כשאף עובד לא סומן כמזמין ואין הזמנות — הבלוק לא מופיע.
 *
 * לא עושה: לא שולח למסעדה בעצמו.
 */
import { useEffect, useState } from "react";
import { FileDown, Pencil, Printer, UserPlus, Utensils } from "lucide-react";
import { MealDialog } from "@/modules/meals/ui/button";
import { showToast } from "@/components/toast";
import { afterPaint } from "@/lib/next-paint";
import { LIVE_POLL_MS, startPolling } from "@/lib/poll";
import { deleteGuestMeal, mealsBoard, mealsOrderPdf, saveGuestMeal, type MealsBoard } from "@/modules/meals/api";
import { useProfile } from "@/components/mes-ui";
import { fmtDate } from "@/lib/mes/rules/dates";
import { countItems, kitchenNote, type MealOrder } from "@/modules/meals/rules/meals";
import { safeCall } from "@/lib/safe-call";
import { escapeHtml as esc } from "@/lib/html-escape";


/** דף ההזמנה למסעדה, מודפס ממסגרת נסתרת: שאר המסך לא נכנס לדף */
function printOrder(board: MealsBoard) {
  const counts = countItems(board.orders, board.menu);
  // מנה שלא בתפריט של היום: הוזמנה מתפריט קודם (לפני שעלה התפריט של היום) — ההזמנה נשמרת כמו שהיא
  const menuIds = new Set(board.menu.flatMap((c) => c.items.map((i) => i.id)));
  const cats = [...new Set(counts.map((c) => c.category))];
  const html = `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>הזמנת צהריים ${esc(fmtDate(board.day))}</title><style>
    body{font-family:Arial,sans-serif;color:#000;margin:14mm;font-size:13pt}
    h1{font-size:20pt;margin:0 0 2mm} h2{font-size:14pt;margin:6mm 0 2mm;border-bottom:1px solid #000}
    table{border-collapse:collapse;width:100%} td,th{border:1px solid #000;padding:2mm 3mm;text-align:right;vertical-align:top}
    th{background:#eee} .n{width:18mm;text-align:center;font-weight:bold}
  </style></head><body>
  <h1>הזמנת צהריים · ${esc(board.plantName)}</h1>
  <p>${esc(fmtDate(board.day))} · סה״כ ${board.orders.length} מנות</p>
  ${cats.map((cat) => `<h2>${esc(cat)}</h2><table>${counts.filter((c) => c.category === cat).map((c) => `<tr><td class="n">${c.count}</td><td>${esc(c.name)}</td></tr>`).join("")}</table>`).join("")}
  <h2>פירוט לפי עובד</h2>
  <table><tr><th>עובד</th><th>מנות</th><th>הערה</th></tr>${board.orders.map((o) => `<tr><td>${esc(o.name)}</td><td>${esc(o.items.map((i) => i.name).join(", "))}</td><td>${esc(kitchenNote(o))}</td></tr>`).join("")}</table>
  </body></html>`;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;inset-inline-start:-9999px";
  frame.srcdoc = html;
  frame.onload = () => {
    void afterPaint().then(() => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      window.setTimeout(() => frame.remove(), 60_000);
    });
  };
  document.body.appendChild(frame);
}

export function MealsToday() {
  const [board, setBoard] = useState<MealsBoard | null>(null);
  const [edit, setEdit] = useState<{ userId: string; name: string; order: MealOrder | null } | null>(null);
  // אורח (בעלים 15.11: "כפתור להוספת אורח - שמו, ואישור ע"י"): שם, מי אישר, ומה הוא אוכל
  const profile = useProfile();
  const [guest, setGuest] = useState<{ id: string; name: string; approvedBy: string; order: MealOrder | null } | null>(null);
  const [other, setOther] = useState("");
  const load = () => void safeCall(() => mealsBoard(), { label: "mealsBoard" }).then((res) => res.ok && setBoard(res.data));
  useEffect(() => startPolling(load, LIVE_POLL_MS), []);

  if (!board || !board.mealDay) return null;
  const anyone = board.people.some((p) => p.meals);
  if (!anyone && !board.orders.length) {
    return (
      <section className="rounded-xl border border-line bg-card p-4 text-sm" aria-label="ארוחות צהריים">
        <h2 className="mb-1 flex items-center gap-2 text-base font-bold text-title">
          <Utensils className="size-4" aria-hidden />
          ההזמנות של היום
        </h2>
        <p className="text-muted">עדיין לא סומן אף עובד כמזמין ארוחות. מסמנים למטה, ב"מי מזמין ארוחות".</p>
      </section>
    );
  }
  const counts = countItems(board.orders, board.menu);
  // מנה שלא בתפריט של היום: הוזמנה מתפריט קודם (לפני שעלה התפריט של היום) — ההזמנה נשמרת כמו שהיא
  const menuIds = new Set(board.menu.flatMap((c) => c.items.map((i) => i.id)));
  const cats = [...new Set(counts.map((c) => c.category))];
  const orderedIds = new Set(board.orders.map((o) => o.userId));
  const others = board.people.filter((p) => !orderedIds.has(p.userId) && !p.meals);

  /**
   * ההזמנה למסעדה כ־PDF (בעלים 12.11): תאריך למעלה, טבלה לפי עובד. בטלפון — חלון השיתוף (וואטסאפ), אחרת הורדה
   */
  async function sendPdf() {
    const res = await mealsOrderPdf().catch(() => null);
    if (!res || !res.ok) return showToast(res && !res.ok ? res.error : "אין קשר לאתר. נסו שוב", "error");
    const bytes = Uint8Array.from(atob(res.data.base64), (c) => c.charCodeAt(0));
    const file = new File([bytes], res.data.fileName, { type: "application/pdf" });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: res.data.fileName });
        return;
      }
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return;
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = res.data.fileName;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    showToast("קובץ ההזמנה ירד");
  }

  return (
    <section className="grid gap-4 rounded-xl border border-line bg-card p-4" aria-label="ארוחות צהריים">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-title">
          <Utensils className="size-4" aria-hidden />
          מה אוכלים היום?
        </h2>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${board.open ? "bg-run text-title" : "bg-paper text-muted"}`}>{board.open ? `פתוח עד ${board.cutoff}` : `נסגר ב־${board.cutoff}`}</span>
        <span className="text-sm text-muted">
          הזמינו {board.orders.length} · לא הזמינו {board.missing.length}
        </span>
        {board.menuDay !== board.day ? <span className="rounded-full bg-risk px-2 py-0.5 text-xs font-semibold text-risk-ink">התפריט עוד לא עודכן היום</span> : null}
        <div className="ms-auto flex flex-wrap gap-2">
          <button type="button" disabled={!board.orders.length} onClick={() => void sendPdf()} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper disabled:opacity-50">
            <FileDown className="size-4" aria-hidden />
            PDF למסעדה
          </button>
          <button type="button" disabled={!board.orders.length} onClick={() => printOrder(board)} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper disabled:opacity-50">
            <Printer className="size-4" aria-hidden />
            הדפסה
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="grid content-start gap-3">
          <h3 className="text-sm font-semibold text-muted">כמה מכל מנה</h3>
          {counts.length === 0 ? <p className="text-sm text-muted">עוד אין הזמנות היום.</p> : null}
          {cats.map((cat) => (
            <div key={cat}>
              <p className="mb-1 text-sm font-bold">{cat}</p>
              <ul className="grid gap-1 text-sm">
                {counts
                  .filter((c) => c.category === cat)
                  .map((c) => (
                    <li key={c.name} className="flex items-center gap-2 rounded-lg bg-paper px-3 py-1.5">
                      <span className="min-w-8 text-lg font-bold tabular-nums">{c.count}</span>
                      <span className="min-w-0 flex-1">{c.name}</span>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="grid content-start gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-muted">לפי עובד ({board.orders.length})</h3>
            <button type="button" onClick={() => setGuest({ id: "", name: "", approvedBy: profile.displayName, order: null })} className="inline-flex h-9 items-center gap-1 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-action-ink hover:bg-paper">
              <UserPlus className="size-4" aria-hidden />
              אורח
            </button>
          </div>
          <ul className="grid gap-1 text-sm">
            {board.orders.map((o) => (
              <li key={o.userId} className="flex items-start gap-2 rounded-lg bg-paper px-3 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{o.name}</span>
                  {o.guest ? <span className="ms-1 rounded-full bg-action/20 px-1.5 text-xs font-semibold text-action-ink">אורח{o.approvedBy ? ` · אישר: ${o.approvedBy}` : ""}</span> : null}
                  <span className="block text-muted">
                    {o.items.map((i) => i.name).join(", ")}
                    {kitchenNote(o) ? ` · ${kitchenNote(o)}` : ""}
                    {o.items.some((i) => !menuIds.has(i.id)) ? <span className="ms-1 rounded-full bg-risk px-1.5 text-xs font-semibold text-risk-ink">מתפריט קודם</span> : null}
                    {o.noteHe ? <span className="block text-xs" dir="auto">נכתב: {o.note}</span> : null}
                  </span>
                </span>
                <button type="button" aria-label={`שינוי ההזמנה של ${o.name}`} onClick={() => (o.guest ? setGuest({ id: o.userId, name: o.name, approvedBy: o.approvedBy ?? "", order: o }) : setEdit({ userId: o.userId, name: o.name, order: o }))} className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-card">
                  <Pencil className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="grid content-start gap-2">
          <h3 className="text-sm font-semibold text-muted">עוד לא הזמינו ({board.missing.length})</h3>
          {board.missing.length === 0 ? <p className="text-sm text-muted">כל מי שמזמין כבר הזמין.</p> : null}
          <ul className="flex flex-wrap gap-1.5 text-sm">
            {board.missing.map((p) => (
              <li key={p.userId}>
                <button type="button" title="הזמנה בשם העובד" onClick={() => setEdit({ userId: p.userId, name: p.name, order: null })} className="min-h-9 rounded-full border border-late-ink/40 bg-late px-3 font-semibold text-late-ink">
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
          {board.skipped.length ? (
            <>
              <h3 className="mt-2 text-sm font-semibold text-muted">לא מזמינים היום ({board.skipped.length})</h3>
              <ul className="flex flex-wrap gap-1.5 text-sm">
                {board.skipped.map((p) => (
                  <li key={p.userId}>
                    <button type="button" title="הזמנה בשם העובד" onClick={() => setEdit({ userId: p.userId, name: p.name, order: null })} className="min-h-9 rounded-full border border-line bg-paper px-3 text-muted">
                      {p.name}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {others.length ? (
            <label className="mt-2 grid gap-1 text-xs text-muted">
              הזמנה בשם עובד אחר
              <select
                value={other}
                onChange={(e) => {
                  const p = others.find((x) => x.userId === e.target.value);
                  setOther("");
                  if (p) setEdit({ userId: p.userId, name: p.name, order: null });
                }}
                className="h-10 max-w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm text-ink"
              >
                <option value="">בחירת עובד…</option>
                {others.map((p) => (
                  <option key={p.userId} value={p.userId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </div>

      {guest ? (
        <MealDialog
          day={board.day}
          cutoff={board.cutoff}
          menu={board.menu}
          order={guest.order}
          manager
          guest={{
            ready: Boolean(guest.name.trim() && guest.approvedBy.trim()),
            fields: (
              <div className="grid gap-2 rounded-lg bg-paper p-3 sm:grid-cols-2">
                <label className="grid gap-1 text-sm font-semibold">
                  שם האורח
                  <input value={guest.name} maxLength={60} autoFocus onChange={(e) => setGuest({ ...guest, name: e.target.value })} className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal" />
                </label>
                <label className="grid gap-1 text-sm font-semibold">
                  אישר
                  <input value={guest.approvedBy} maxLength={60} onChange={(e) => setGuest({ ...guest, approvedBy: e.target.value })} className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal" />
                </label>
              </div>
            ),
            save: (itemIds, note) => saveGuestMeal({ data: { id: guest.id, name: guest.name, approvedBy: guest.approvedBy, itemIds, note } }),
            remove: guest.id ? () => deleteGuestMeal({ data: guest.id }) : undefined,
          }}
          onClose={() => setGuest(null)}
          onDone={() => {
            setGuest(null);
            load();
          }}
        />
      ) : null}
      {edit ? (
        <MealDialog
          day={board.day}
          cutoff={board.cutoff}
          menu={board.menu}
          order={edit.order}
          manager
          forUser={{ userId: edit.userId, name: edit.name }}
          onClose={() => setEdit(null)}
          onDone={() => {
            setEdit(null);
            load();
          }}
        />
      ) : null}
    </section>
  );
}
