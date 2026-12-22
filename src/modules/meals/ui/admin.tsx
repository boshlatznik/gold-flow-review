/**
 * ניהול ← ארוחות (בעלים 11.11.2026): אדמיניסטרציה ובעלים.
 *
 * • תפריט: קטגוריות (כמה בוחרים מכל אחת), מנות, הסרה, "לא זמינה היום" (יורד מעצמו למחרת).
 * • קריאת תפריט מצילום או מטקסט: ה־AI מציע, המנהל רואה ומאשר, ורק אז התפריט מוחלף.
 * • שעת הסגירה להזמנות.
 * • מי מזמין: ברירת המחדל "לא מזמין"; מסמנים כאן את מי שאוכל במפעל.
 * • דוח חודשי: לכל עובד מספר הימים והתאריכים, עם ייצוא CSV ל־Excel.
 *
 * לא עושה: ההזמנות של היום, ארוחות אחרי סגירה והדוח החודשי — במסך "ארוחות" (/meals, routes/_app/meals.tsx; הבעלים 14.12.2026, הגדרות
 * חלופה A שלב 5: העבודה היומית יצאה מההגדרות). כאן התפריט, קריאת התפריט, הבוט, הפקס, האוטומציה, שעת הסגירה ומי מזמין.
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useT } from "@/lib/i18n";
import { Bot as BotIcon, KeyRound, Plus, Sparkles, Trash2 } from "lucide-react";
import { showToast } from "@/components/toast";
import {
  activateMenuToday,
  createMealBotKey,
  deleteMealCategory,
  revokeMealBotKey,
  deleteMealItem,
  mealsAdmin,
  readMealMenu,
  replaceMealMenu,
  saveMealCategory,
  saveMealItem,
  setMealCutoff,
  setMealItemOff,
  setMealMember,
  type MealsAdmin,
} from "@/modules/meals/api";
import { shrinkPhoto } from "@/lib/mes/read-file";
import { MealFaxPanel } from "@/modules/meals/ui/fax-panel";
import { MealsAutomationPanel } from "@/modules/meals/ui/automation-panel";
import { mealsWorkers, STANDBY_WORKER } from "@/modules/meals/automation-api";
import { BotStateText } from "@/components/manage-bots";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { MEAL_LANGS, namesMissing, type MealCategory } from "@/modules/meals/rules/meals";
import { safeCall } from "@/lib/safe-call";
import { TimeInput } from "@/components/date-input";

type Reply = { ok: true; data: MealsAdmin } | { ok: false; error: string };
type Draft = { name: string; maxPicks: number; items: string[] }[];

const CARD = "grid gap-3 rounded-xl border border-line bg-card p-4";
const FIELD = "h-11 min-w-0 rounded-lg border border-line bg-card px-3 text-sm";
const GHOST = "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper disabled:opacity-50";
const GOLD = "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50";

export function MealsAdminPanel() {
  const { t } = useT();
  const [view, setView] = useState<MealsAdmin | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void mealsAdmin().then((res) => (res.ok ? setView(res.data) : setError(res.error)));
  }, []);

  /** כל פעולה מחזירה את המסך המעודכן */
  async function run(call: Promise<Reply>, done = ""): Promise<boolean> {
    setBusy(true);
    setError("");
    const res = await call.catch(() => null);
    setBusy(false);
    if (!res) return (setError("אין קשר לאתר. נסו שוב"), false);
    if (!res.ok) return (setError(res.error), false);
    setView(res.data);
    if (done) showToast(done);
    return true;
  }

  if (!view) return <p className="p-6 text-center text-sm text-muted">{error || "טוען…"}</p>;
  return (
    <div className="grid gap-3">
      {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
      {/* ההזמנות של היום, ארוחות אחרי סגירה והדוח החודשי — במסך "ארוחות" (/meals, אותם תפקידים: אדמיניסטרציה ובעלים) */}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-paper px-3 py-2 text-sm text-muted" role="note">
        {t("mealsd.moved")}
        <Link to="/meals" className="min-h-9 content-center font-semibold text-action-ink underline-offset-2 hover:underline">
          {t("mealsd.open")}
        </Link>
      </p>
      <Menu view={view} busy={busy} run={run} />
      <ReadMenu busy={busy} setBusy={setBusy} setError={setError} run={run} />
      <Bot view={view} busy={busy} run={run} reload={() => void safeCall(() => mealsAdmin(), { label: "mealsAdmin" }).then((res) => res.ok && setView(res.data))} />
      <MealFaxPanel />
      <MealsAutomationPanel />
      <Cutoff view={view} busy={busy} run={run} />
      <People view={view} busy={busy} run={run} />
    </div>
  );
}

type Run = (call: Promise<Reply>, done?: string) => Promise<boolean>;

/**
 * המצב של שני המפתחות של הארוחות לרשימה "בוטים ומפתחות" בהגדרות (שלב 7, 14.12.2026): בוט הוואטסאפ (gfm_, מ־mealsAdmin) וה־worker
 * של מחשב ההמתנה (gfw_, מ־mealsWorkers). קריאה בלבד, אותן קריאות של הכרטיסים כאן; עובר דרך החיבור הקיים של manage.tsx למודול
 */
export function MealsBotState({ which }: { which: "bot" | "worker" }) {
  const [state, setState] = useState<{ on: boolean; seenAt: string } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const load =
      which === "bot"
        ? mealsAdmin().then((r) => (r.ok ? { on: r.data.botKey, seenAt: r.data.botSeenAt } : null))
        : mealsWorkers().then((r) => (r.ok ? { on: Boolean(r.data.standbyKeyAt), seenAt: r.data.workers.find((w) => w.workerId === STANDBY_WORKER)?.seenAt ?? "" } : null));
    void load.catch(() => null).then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [which]);
  return <BotStateText state={state} />;
}

function Menu({ view, busy, run }: { view: MealsAdmin; busy: boolean; run: Run }) {
  const [newCat, setNewCat] = useState("");
  const untranslated = view.menu.flatMap((c) => [c, ...c.items]).filter((x) => namesMissing(x.names)).length;
  return (
    <section className={CARD} aria-label="תפריט">
      <div>
        <h2 className="text-base font-bold text-title">התפריט</h2>
        <p className="text-sm text-muted">מכל קטגוריה העובד בוחר עד המספר שנקבע לה. "לא זמינה היום" חל רק על היום ({fmtDate(view.day)}).</p>
        {view.menuAt ? (
          <p className="text-sm text-muted">
            התפריט הוחלף לאחרונה {fmtDateTime(view.menuAt)} {view.menuSource === "bot" ? "· מהבוט בוואטסאפ" : "· כאן"}
          </p>
        ) : null}
      </div>
      {/* תפריט מיום אחר לא מוצג לעובדים (בעלים 15.11) */}
      {view.menuDay !== view.day ? (
        <div className="grid gap-2 rounded-lg border-2 border-risk bg-risk/30 px-3 py-2 text-sm">
          <p className="font-semibold">
            התפריט של היום עוד לא עלה. {view.menuDay ? `התפריט כאן הוא מ־${fmtDate(view.menuDay)}, ` : ""}והעובדים לא רואים אותו ולא יכולים להזמין עד שהבוט שולח תפריט חדש.
          </p>
          <div>
            <button type="button" disabled={busy || !view.menu.some((c) => c.items.length)} onClick={() => void run(activateMenuToday(), "התפריט פתוח להזמנות היום")} className={GHOST}>
              להשתמש בתפריט הזה גם היום
            </button>
          </div>
        </div>
      ) : null}
      <p className="text-sm text-muted">העובדים רואים את התפריט בשפה שלהם (אנגלית, תאית, הינדי). את התרגומים שולח בוט הוואטסאפ; ההזמנה למסעדה נשארת בעברית.</p>
      {untranslated ? (
        <p className="rounded-lg bg-risk px-3 py-2 text-sm font-semibold text-risk-ink">
          {untranslated} שמות בלי תרגום: העובדים רואים אותם בעברית עד שהבוט ישלים אותם. הבוט בודק את זה בכל תפריט ובכל בוקר.
        </p>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-3">
        {view.menu.map((cat) => (
          <Category key={cat.id} cat={cat} busy={busy} run={run} />
        ))}
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!newCat.trim()) return;
          void run(saveMealCategory({ data: { name: newCat, maxPicks: 1 } }), "הקטגוריה נוספה").then((ok) => ok && setNewCat(""));
        }}
      >
        <input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="קטגוריה חדשה" aria-label="קטגוריה חדשה" className={`${FIELD} w-56 max-w-full`} />
        <button type="submit" disabled={busy || !newCat.trim()} className={GHOST}>
          <Plus className="size-4" aria-hidden />
          הוספת קטגוריה
        </button>
      </form>
    </section>
  );
}

function Category({ cat, busy, run }: { cat: MealCategory; busy: boolean; run: Run }) {
  const [name, setName] = useState(cat.name);
  const [picks, setPicks] = useState(String(cat.maxPicks));
  const [item, setItem] = useState("");
  useEffect(() => {
    setName(cat.name);
    setPicks(String(cat.maxPicks));
  }, [cat.name, cat.maxPicks]);
  const changed = name.trim() !== cat.name || Number(picks) !== cat.maxPicks;
  return (
    <div className="grid content-start gap-2 rounded-lg border border-line bg-paper p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1 text-xs text-muted">
          קטגוריה
          <input value={name} onChange={(e) => setName(e.target.value)} className={`${FIELD} font-bold text-ink`} />
        </label>
        <label className="grid gap-1 text-xs text-muted">
          כמה בוחרים
          <input type="number" min={0} max={20} value={picks} onChange={(e) => setPicks(e.target.value)} title="0 = בלי הגבלה" className={`${FIELD} w-20 text-ink`} />
        </label>
        {changed ? (
          <button type="button" disabled={busy || !name.trim()} onClick={() => void run(saveMealCategory({ data: { id: cat.id, name, maxPicks: Number(picks) || 0 } }), "נשמר")} className={GOLD}>
            שמירה
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          aria-label={`הסרת הקטגוריה ${cat.name}`}
          onClick={() => {
            if (window.confirm(`להסיר את הקטגוריה "${cat.name}" עם ${cat.items.length} המנות שבה? הזמנות שכבר נרשמו לא ישתנו.`)) void run(deleteMealCategory({ data: cat.id }), "הקטגוריה הוסרה");
          }}
          className="grid size-11 shrink-0 place-items-center rounded-lg border border-line bg-card text-late-ink hover:bg-late disabled:opacity-50"
        >
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
      <ul className="grid gap-1">
        {cat.items.map((i) => (
          <li key={i.id} className="flex items-center gap-2 rounded-lg bg-card px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className={`block font-semibold ${i.offToday ? "text-muted line-through" : ""}`}>{i.name}</span>
              {/* השמות בשפות של מסכי העובד (בעלים 12.11) */}
              <span className={`block text-xs ${namesMissing(i.names) ? "text-late-ink" : "text-muted"}`} dir="auto">
                {namesMissing(i.names) ? "חסר תרגום" : MEAL_LANGS.map((l) => i.names?.[l]).join(" · ")}
              </span>
            </span>
            <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
              <input type="checkbox" className="size-5" checked={i.offToday} disabled={busy} onChange={(e) => void run(setMealItemOff({ data: { id: i.id, off: e.target.checked } }))} />
              לא זמינה היום
            </label>
            <button
              type="button"
              disabled={busy}
              aria-label={`הסרת ${i.name}`}
              onClick={() => {
                if (window.confirm(`להסיר את "${i.name}" מהתפריט?`)) void run(deleteMealItem({ data: i.id }), "המנה הוסרה");
              }}
              className="grid size-9 shrink-0 place-items-center rounded-lg text-late-ink hover:bg-late disabled:opacity-50"
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          </li>
        ))}
        {cat.items.length === 0 ? <li className="text-sm text-muted">עוד אין מנות בקטגוריה.</li> : null}
      </ul>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!item.trim()) return;
          void run(saveMealItem({ data: { categoryId: cat.id, name: item } })).then((ok) => ok && setItem(""));
        }}
      >
        <input value={item} onChange={(e) => setItem(e.target.value)} placeholder="מנה חדשה" aria-label={`מנה חדשה ב${cat.name}`} className={`${FIELD} flex-1`} />
        <button type="submit" disabled={busy || !item.trim()} className={GHOST}>
          <Plus className="size-4" aria-hidden />
          הוספה
        </button>
      </form>
    </div>
  );
}

function ReadMenu({ busy, setBusy, setError, run }: { busy: boolean; setBusy: (v: boolean) => void; setError: (v: string) => void; run: Run }) {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);

  async function read(file?: File) {
    setBusy(true);
    setError("");
    setDraft(null);
    try {
      const image = file ? await shrinkPhoto(file) : null;
      const res = await readMealMenu({ data: { text, image: image ? { mime: image.mime, data: image.data } : null } });
      if (res.ok) setDraft(res.data);
      else setError(res.error);
    } catch {
      setError("קריאת התפריט לא הצליחה. אפשר להזין את המנות ידנית");
    }
    setBusy(false);
  }

  return (
    <section className={CARD} aria-label="קריאת תפריט">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-title">
          <Sparkles className="size-4" aria-hidden />
          קריאת תפריט מצילום או מטקסט
        </h2>
        <p className="text-sm text-muted">מצלמים את דף התפריט של המסעדה או מדביקים את הטקסט שלו. המערכת מציעה קטגוריות ומנות, ושום דבר לא משתנה עד שמאשרים.</p>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="אפשר להדביק כאן את טקסט התפריט" aria-label="טקסט התפריט" className="min-w-0 rounded-lg border border-line bg-card p-3 text-sm" />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || !text.trim()} onClick={() => void read()} className={GHOST}>
          קריאת הטקסט
        </button>
        <label className={`${GHOST} cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}>
          צילום או תמונה של התפריט
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file);
            }}
          />
        </label>
        {busy ? <span className="text-sm text-muted">קורא…</span> : null}
      </div>
      {draft ? (
        <div className="grid gap-3 rounded-lg border-2 border-action bg-paper p-3">
          <p className="text-sm font-semibold">זה מה שנקרא. בדקו, ואשרו כדי להחליף את התפריט הקיים:</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {draft.map((c) => (
              <div key={c.name} className="text-sm">
                <p className="font-bold">
                  {c.name} <span className="font-normal text-muted">· {c.maxPicks ? `בוחרים ${c.maxPicks}` : "בלי הגבלה"}</span>
                </p>
                <ul className="list-inside list-disc">
                  {c.items.map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(replaceMealMenu({ data: draft }), "התפריט הוחלף").then((ok) => {
                  if (!ok) return;
                  setDraft(null);
                  setText("");
                })
              }
              className={GOLD}
            >
              אישור והחלפת התפריט
            </button>
            <button type="button" disabled={busy} onClick={() => setDraft(null)} className={GHOST}>
              ביטול
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Bot({ view, busy, run, reload }: { view: MealsAdmin; busy: boolean; run: Run; reload: () => void }) {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  async function create() {
    if (view.botKey && !window.confirm("מפתח חדש מנתק את המפתח הקודם. הבוט יעבוד רק אחרי שתדביקו בו את החדש. להמשיך?")) return;
    setError("");
    const res = await createMealBotKey().catch(() => null);
    if (!res) return setError("אין קשר לאתר. נסו שוב");
    if (!res.ok) return setError(res.error);
    setKey(res.data.key);
    reload();
  }
  return (
    <section className={CARD} aria-label="בוט וואטסאפ">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-title">
          <BotIcon className="size-4" aria-hidden />
          בוט הוואטסאפ
        </h2>
        <p className="text-sm text-muted">הבוט מכניס כל בוקר את התפריט מהתמונה, שולח לקבוצה את ההזמנה המרוכזת אחרי שעת הסגירה, ושולח במייל את הדוח החודשי ביום העבודה האחרון של החודש. ההוראות לבוט: docs/meals-bot.md.</p>
      </div>
      <p className="text-sm">
        {view.botKey ? (
          <>
            מחובר · מפתח מ־{fmtDateTime(view.botKeyAt)} · {view.botSeenAt ? `הבוט פנה לאחרונה ${fmtDateTime(view.botSeenAt)}` : "הבוט עוד לא פנה"}
          </>
        ) : (
          "לא מחובר. יוצרים מפתח ומדביקים אותו בהגדרות הבוט."
        )}
      </p>
      {key ? (
        <div className="grid gap-2 rounded-lg border-2 border-action bg-paper p-3 text-sm">
          <p className="font-semibold">המפתח מוצג פעם אחת בלבד. העתיקו אותו עכשיו להגדרות הבוט (לא לקבוצה ולא לצ׳אט):</p>
          <code dir="ltr" className="break-all rounded bg-card p-2 font-mono text-xs select-all">{key}</code>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={GHOST} onClick={() => void navigator.clipboard.writeText(key).then(() => showToast("המפתח הועתק"))}>
              העתקה
            </button>
            <button type="button" className={GHOST} onClick={() => setKey("")}>
              העתקתי, להסתיר
            </button>
          </div>
        </div>
      ) : null}
      {error ? <p className="text-sm text-late-ink">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void create()} className={view.botKey ? GHOST : GOLD}>
          <KeyRound className="size-4" aria-hidden />
          {view.botKey ? "מפתח חדש" : "יצירת מפתח לבוט"}
        </button>
        {view.botKey ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm("לנתק את הבוט? הוא יפסיק לעבוד מיד.")) void run(revokeMealBotKey(), "הבוט נותק");
            }}
            className={`${GHOST} text-late-ink`}
          >
            ניתוק הבוט
          </button>
        ) : null}
      </div>
    </section>
  );
}

function Cutoff({ view, busy, run }: { view: MealsAdmin; busy: boolean; run: Run }) {
  const [time, setTime] = useState(view.cutoff);
  useEffect(() => setTime(view.cutoff), [view.cutoff]);
  return (
    <section className={CARD} aria-label="שעת סגירה">
      <div>
        <h2 className="text-base font-bold text-title">שעת סגירה להזמנות</h2>
        <p className="text-sm text-muted">עד השעה הזו (שעון ישראל) עובד מזמין, משנה ומבטל. אחריה רק מנהל יכול לשנות. מזמינים בימים ראשון עד חמישי, לא בחגים.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <TimeInput value={time} onChange={(e) => setTime(e.target.value)} aria-label="שעת סגירה" className={`${FIELD} w-36`} />
        <button type="button" disabled={busy || time === view.cutoff || !time} onClick={() => void run(setMealCutoff({ data: time }), "שעת הסגירה נשמרה")} className={GOLD}>
          שמירה
        </button>
      </div>
    </section>
  );
}

function People({ view, busy, run }: { view: MealsAdmin; busy: boolean; run: Run }) {
  const on = view.people.filter((p) => p.meals).length;
  return (
    <section className={CARD} aria-label="מי מזמין">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-title">מי מזמין ארוחות</h2>
          <p className="text-sm text-muted">
            רק מי שמסומן רואה את "מה אוכלים היום?" ונספר ב"עוד לא הזמינו". מסומנים {on} מתוך {view.people.length}.
          </p>
        </div>
        <button type="button" disabled={busy} onClick={() => void run(setMealMember({ data: { userId: "*", meals: true } }), "כולם סומנו")} className={GHOST}>
          לסמן את כולם
        </button>
        <button type="button" disabled={busy} onClick={() => void run(setMealMember({ data: { userId: "*", meals: false } }), "הסימון הוסר מכולם")} className={GHOST}>
          להסיר מכולם
        </button>
      </div>
      <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {view.people.map((p) => (
          <li key={p.userId}>
            <label className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm ${p.meals ? "border-action bg-action/10" : "border-line bg-card"}`}>
              <input type="checkbox" className="size-5 shrink-0" checked={p.meals} disabled={busy} onChange={(e) => void run(setMealMember({ data: { userId: p.userId, meals: e.target.checked } }))} />
              <span className="min-w-0 truncate font-semibold">{p.name}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
