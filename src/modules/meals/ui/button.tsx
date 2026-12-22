/**
 * "מה אוכלים היום?" (בעלים 11.11.2026) — הפס במסכי העובד (בחירת תחנה, תור, תחנה) וחלון ההזמנה.
 *
 * • MealBar: מופיע רק למי שסומן "מזמין ארוחות", רק ביום הזמנה (ראשון עד חמישי, לא חג). מי שעוד לא הזמין רואה אותו מודגש.
 *   המצב נשמר בדפדפן ונקרא מהשרת פעם ב־5 דקות לכל היותר: מעבר בין מסכים לא שולח קריאה בכל פעם.
 * • MealDialog: בחירת מנות לפי הקטגוריות (עד max_picks מכל אחת), הערה, עדכון וביטול. אחרי שעת הסגירה — צפייה בלבד,
 *   אלא אם מנהל פתח אותו (manager): מנהל מזמין ומתקן גם אחרי הסגירה, וגם בשם עובד (forUser).
 *
 * לא עושה: לא מחליט מי מזמין ומה בתפריט (api/meals.ts, rules/meals.ts).
 */
import { useEffect, useState, type ReactNode } from "react";

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };
import { Check, Utensils, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";
import { showToast } from "@/components/toast";
import { readLast, saveLast } from "@/lib/last-seen";
import { cancelMealOrder, mealToday, saveMealOrder, skipMeals, type MealToday } from "@/modules/meals/api";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { mealName, mealsOpen, parseCutoff, type MealCategory, type MealOrder } from "@/modules/meals/rules/meals";

// 5 דקות לכולם. היה 30 דקות למי שלא מזמין: עובד שנכנס לרצפה לפני שסומן לא ראה את הכפתור עד חצי שעה אחרי הסימון (בעלים 12.11)
const FRESH_MS = 5 * 60_000;

type Kept = { at: number; data: MealToday };

/** השעה עברה גם בלי קריאה לשרת: פתוח = יום הזמנה ולפני שעת הסגירה, לפי השעון עכשיו */
const openNow = (cutoff: string) => mealsOpen(parseCutoff(cutoff) ?? 0);

export function MealBar({ userId }: { userId: string }) {
  const { t, server, lang } = useT();
  // meal2: מטמון מלפני menuReady (15.11) לא נקרא — הוא היה מראה תפריט מיום קודם
  const key = `meal2:${userId}`;
  const [kept, setKept] = useState<Kept | null>(null);
  const [dialog, setDialog] = useState(false);
  const [asking, setAsking] = useState(false);

  function store(data: MealToday) {
    const next = { at: Date.now(), data };
    setKept(next);
    saveLast(key, next);
  }

  useEffect(() => {
    let live = true;
    const last = readLast<Kept>(key);
    const today = israelYmd();
    const usable = last && last.data.day === today ? last : null;
    if (usable) setKept(usable);
    const age = usable ? Date.now() - usable.at : Infinity;
    if (age < FRESH_MS) return;
    void safeCall(() => mealToday(), { label: "mealToday" }).then((res) => live && res.ok && store(res.data));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const data = kept?.data;
  if (!data || !data.eligible || !data.mealDay || data.day !== israelYmd() || data.skipped) return null;

  /** "לא מזמין": היום בלבד, או בכלל (מוריד את הסימון; מנהל מסמן מחדש) */
  async function skip(always: boolean) {
    setAsking(false);
    const res = await safeCall(() => skipMeals({ data: { always } }), { label: "skipMeals" });
    if (!res.ok) return showToast(res.error ? server(res.error) : t("meal.failed"), "error");
    store(always ? { ...data!, eligible: false } : { ...data!, skipped: true });
    showToast(always ? t("meal.skippedAlways") : t("meal.skippedToday"));
  }
  const open = openNow(data.cutoff);
  const order = data.order;
  // אין תפריט להיום: לא מסמנים "עוד לא הזמנת" — אין ממה להזמין
  const noMenu = !order && data.menuReady === false;
  const missing = !order && open && !noMenu;
  // שם המנה בשפה של העובד (בעלים 12.11): לפי המנה בתפריט; מנה שכבר לא בתפריט — כפי שנשמרה
  const shown = (id: string, name: string) => {
    const item = data.menu.flatMap((c) => c.items).find((i) => i.id === id);
    return item ? mealName(lang, item.name, item.names) : name;
  };
  const line = order ? t("meal.ordered", { items: order.items.map((i) => shown(i.id, i.name)).join(", ") }) : noMenu ? t("meal.noMenu") : open ? t("meal.notYet", { time: data.cutoff }) : t("meal.closedNone", { time: data.cutoff });
  return (
    <>
      <div className={`no-print flex w-full items-stretch border-b ${missing ? "border-action bg-action text-title" : "border-line bg-card text-ink"}`}>
        <button
          type="button"
          onClick={() => setDialog(true)}
          data-meal={order ? "ordered" : missing ? "missing" : "closed"}
          className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-start"
        >
          <span className={`grid size-10 shrink-0 place-items-center rounded-full ${missing ? "bg-card text-title" : order ? "bg-run text-title" : "bg-paper text-muted"}`}>
            {order ? <Check className="size-5" aria-hidden /> : <Utensils className="size-5" aria-hidden />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-base leading-tight font-bold">{t("meal.ask")}</span>
            <span className="block truncate text-sm">{line}</span>
          </span>
          {missing ? <span className="size-3 shrink-0 animate-pulse rounded-full bg-late-ink" aria-hidden /> : null}
        </button>
        {!order ? (
          <button type="button" aria-label={t("meal.skip")} title={t("meal.skip")} onClick={() => setAsking((v) => !v)} className="grid w-14 shrink-0 place-items-center">
            <X className="size-5" aria-hidden />
          </button>
        ) : null}
      </div>
      {asking ? (
        <div className="no-print flex flex-wrap items-center gap-2 border-b border-line bg-card px-4 py-2 text-sm">
          <span className="font-semibold">{t("meal.skipQ")}</span>
          <button type="button" onClick={() => void skip(false)} className="min-h-11 rounded-lg border border-line bg-card px-3 font-semibold">
            {t("meal.skipToday")}
          </button>
          <button type="button" onClick={() => void skip(true)} className="min-h-11 rounded-lg border border-line bg-card px-3 font-semibold">
            {t("meal.skipAlways")}
          </button>
          <button type="button" onClick={() => setAsking(false)} className="min-h-11 px-2 text-muted">
            {t("common.cancel")}
          </button>
        </div>
      ) : null}
      {dialog ? (
        <MealDialog
          day={data.day}
          cutoff={data.cutoff}
          menu={data.menu}
          order={order}
          onClose={() => setDialog(false)}
          onDone={(next) => {
            store({ ...data, order: next });
            setDialog(false);
            // התפריט והמצב מהשרת, ברקע: מנה שסומנה "לא זמינה" בינתיים
            void safeCall(() => mealToday(), { label: "mealToday" }).then((res) => res.ok && store(res.data));
          }}
        />
      ) : null}
    </>
  );
}

export function MealDialog({
  day,
  cutoff,
  menu,
  order,
  manager = false,
  forUser,
  guest,
  onClose,
  onDone,
}: {
  day: string;
  cutoff: string;
  menu: MealCategory[];
  order: MealOrder | null;
  /** מנהל: מזמין ומתקן גם אחרי שעת הסגירה */
  manager?: boolean;
  /** מנהל שמזמין בשם עובד */
  forUser?: { userId: string; name: string };
  /**
   * אורח (בעלים 15.11): שדות השם ומי אישר מעל התפריט, ושמירה וביטול משלו (saveGuestMeal / deleteGuestMeal).
   * ready — אפשר לשלוח (יש שם ומאשר)
   */
  guest?: { fields: ReactNode; ready: boolean; save: (itemIds: string[], note: string) => Promise<Reply<MealOrder>>; remove?: () => Promise<Reply<unknown>> };
  onClose: () => void;
  onDone: (order: MealOrder | null) => void;
}) {
  const { t, server, lang } = useT();
  const [picked, setPicked] = useState<string[]>(() => order?.items.map((i) => i.id) ?? []);
  const [note, setNote] = useState(order?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEdit = manager || openNow(cutoff);
  const hasItems = menu.some((c) => c.items.length);

  function toggle(cat: MealCategory, id: string) {
    setError("");
    setPicked((cur) => {
      if (cur.includes(id)) return cur.filter((x) => x !== id);
      const inCat = cat.items.map((i) => i.id).filter((x) => cur.includes(x));
      // בחירה אחת: הלחיצה מחליפה. כמה בחירות: מעבר למותר — היא לא נכנסת
      if (cat.maxPicks === 1) return [...cur.filter((x) => !inCat.includes(x)), id];
      if (cat.maxPicks > 0 && inCat.length >= cat.maxPicks) return cur;
      return [...cur, id];
    });
  }

  async function send() {
    setBusy(true);
    setError("");
    const res = await safeCall(() => (guest ? guest.save(picked, note) : saveMealOrder({ data: { itemIds: picked, note, userId: forUser?.userId ?? "" } })), { label: "saveMealOrder" });
    setBusy(false);
    if (!res.ok) return setError(res.error ? server(res.error) : t("meal.failed"));
    showToast(t("meal.saved"));
    onDone(res.data);
  }

  async function cancel() {
    setBusy(true);
    setError("");
    const res = await safeCall(() => (guest?.remove ? guest.remove() : cancelMealOrder({ data: { userId: forUser?.userId ?? "" } })), { label: "cancelMealOrder" });
    setBusy(false);
    if (!res.ok) return setError(res.error ? server(res.error) : t("meal.failed"));
    showToast(t("meal.cancelled"));
    onDone(null);
  }

  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="meal-title" className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-card text-ink shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 id="meal-title" className="flex items-center gap-2 text-lg font-bold">
              <Utensils className="size-5 shrink-0" aria-hidden />
              {t("meal.title", { date: fmtDate(day) })}
            </h2>
            {forUser ? <p className="text-sm font-semibold text-action-ink">{t("meal.for", { name: forUser.name })}</p> : null}
          </div>
          <button type="button" aria-label={t("common.closeIcon")} className="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>
        <div className="grid gap-4 overflow-y-auto px-4 py-3">
          {guest ? guest.fields : null}
          <p className={`rounded-lg px-3 py-2 text-sm font-semibold ${openNow(cutoff) ? "bg-paper" : "bg-late text-late-ink"}`}>{openNow(cutoff) ? t("meal.until", { time: cutoff }) : t("meal.closed", { time: cutoff })}</p>
          {!hasItems ? <p className="text-sm text-muted">{t("meal.empty")}</p> : null}
          {menu
            .filter((c) => c.items.length)
            .map((cat) => (
              <fieldset key={cat.id} className="grid gap-2" disabled={!canEdit || busy}>
                <legend className="mb-1 flex w-full items-baseline justify-between gap-2">
                  <span className="text-base font-bold">{mealName(lang, cat.name, cat.names)}</span>
                  <span className="text-sm text-muted">{cat.maxPicks === 1 ? t("meal.pickOne") : cat.maxPicks > 1 ? t("meal.pickUpTo", { n: cat.maxPicks }) : t("meal.pickAny")}</span>
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {cat.items.map((item) => {
                    const on = picked.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={on}
                        disabled={item.offToday && !on}
                        onClick={() => toggle(cat, item.id)}
                        className={`flex min-h-12 items-center gap-2 rounded-lg border px-3 text-start font-semibold disabled:opacity-50 ${on ? "border-action bg-action/20" : "border-line bg-card"}`}
                      >
                        <span className={`grid size-6 shrink-0 place-items-center rounded-md border ${on ? "border-action bg-action text-title" : "border-line"}`}>{on ? <Check className="size-4" aria-hidden /> : null}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block">{mealName(lang, item.name, item.names)}</span>
                          {item.offToday ? <span className="block text-xs font-normal text-late-ink">{t("meal.off")}</span> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          {hasItems ? (
            <label className="grid gap-1 text-sm font-semibold">
              {t("meal.note")}
              <input
                value={note}
                maxLength={200}
                disabled={!canEdit || busy}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("meal.noteHint")}
                className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal disabled:opacity-60"
              />
            </label>
          ) : null}
          {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
        </div>
        {canEdit && hasItems ? (
          <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            <button type="button" disabled={busy || !picked.length || (guest ? !guest.ready : false)} onClick={() => void send()} className="inline-flex min-h-12 flex-1 items-center justify-center rounded-lg bg-action px-4 text-base font-bold text-title hover:bg-action-deep disabled:opacity-50">
              {order ? t("meal.update") : t("meal.save")}
            </button>
            {order ? (
              <button type="button" disabled={busy} onClick={() => void cancel()} className="inline-flex min-h-12 items-center justify-center rounded-lg border border-line bg-card px-4 text-sm font-semibold text-late-ink disabled:opacity-50">
                {t("meal.cancel")}
              </button>
            ) : null}
          </footer>
        ) : null}
      </section>
    </div>
  );
}
