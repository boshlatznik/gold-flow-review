/**
 * שדה מאפיין אחד בטופס הוראות: טקסט, מספר, רשימה (combo), או בחירה ממחסן (store).
 * • מחסן הצבע — כמה פנטונים בשדה (נשמרים כטקסט "186 C, 485 C" שמחסן הצבע קורא).
 * • מחסן המבלטים — מבלט אחד: המספר כמו שהוא (בלי "DOT" שנכתב לפניו; MY… נשאר), ובאותה שורה המצב והמיקום מהמחסן.
 *   בחירת מבלט ממלאת את "מיקום המבלט" אם הוא ריק.
 * • מיקום מבלטים — רשימת האזורים מהמחסן (מקובץ המבלטים), ואפשר להקליד מיקום חדש. במיקום מערכת הפירוק: "יחד עם המבלט".
 * פנטון שאין במחסן: מנהל מוסיף אותו מכאן, והוא נכנס לשדה (בעלים 9.11, 190766).
 * מבלט שאין במחסן: Enter קולט אותו למחסן עם המיקום שלו (בעלים 10.11, 193274). מי שלא רשאי לקלוט: המספר נרשם על הפקע ומסומן "לא במחסן".
 * ערך שכבר בשדה ולא נמצא במחסן נשאר ומסומן "לא במחסן"; ערך שכבר נבחר מופיע בחיפוש מסומן "נבחר" (לא "לא נמצא").
 * כל מה שמוצג בשדה נמחק ב־X — גם טקסט חופשי שאין בו קוד פנטון (בעלים 15.12: "שחור X2 לא ניתן למחיקה - הגיע מתוך העתקת פקע").
 */
import { Check, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { addDie } from "@/lib/mes/api/dies";
import { savePantone } from "@/lib/mes/api/pantones";
import { traitStoreOptions, type StoreOption } from "@/lib/mes/api/trait-fields";
import { bareDot } from "@/lib/mes/rules/dies";
import { parsePantones } from "@/lib/mes/rules/pantone";
import type { TraitField, TraitStore } from "@/lib/mes/traits";
import { useT } from "@/lib/i18n";

const INPUT = "h-11 w-full rounded-lg border border-line bg-card px-2 text-base font-normal";

export function TraitInput({
  field,
  label,
  value,
  onChange,
  siblings,
  onSibling,
}: {
  field: TraitField;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** שאר הערכים של אותה תחנה (למשל "מיקום המבלט" — ל"יחד עם המבלט" בפירוק) */
  siblings?: Record<string, string>;
  /** מילוי שדה אחר באותה תחנה (בחירת מבלט ממלאת את מיקום המבלט) */
  onSibling?: (key: string, value: string) => void;
}) {
  // הערך הנשמר נשאר בעברית; רק מה שמוצג ברשימה בשפת המסך
  const { value: optionText } = useT();
  const listId = `ti-${field.key}`;
  if (field.control === "store" && field.store === "place") {
    return <PlacePicker label={label} value={value} onChange={onChange} same={field.key === "stripPlace" ? siblings?.diePlace ?? "" : ""} />;
  }
  if (field.control === "store" && field.store) {
    return (
      <StorePicker
        store={field.store}
        label={label}
        value={value}
        onChange={onChange}
        placeNow={field.store === "die" ? (siblings?.diePlace ?? "") : ""}
        onPicked={(o) => {
          // מבלט: המיקום שלו במחסן ממלא את "מיקום המבלט" (אם עוד ריק)
          if (field.store === "die" && o.place && !(siblings?.diePlace ?? "").trim()) onSibling?.("diePlace", o.place);
        }}
      />
    );
  }
  if (field.control === "combo") {
    const options = field.options && value && !field.options.includes(value) ? [value, ...field.options] : (field.options ?? []);
    return (
      <select aria-label={label} className={INPUT} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value=""> </option>
        {options.map((o) => (
          <option key={o} value={o}>
            {optionText(o)}
          </option>
        ))}
      </select>
    );
  }
  return (
    <>
      <input
        aria-label={label}
        className={INPUT}
        inputMode={field.control === "number" ? "decimal" : "text"}
        list={field.options?.length ? listId : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {field.options?.length ? (
        <datalist id={listId}>
          {field.options.map((o) => (
            <option key={o} value={o} label={optionText(o) === o ? undefined : optionText(o)} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

/** הפריטים שבשדה: פנטונים — לפי הקוד (הטקסט המקורי נשמר עד שמשנים); מבלט — הערך כמו שהוא */
function itemsOf(store: TraitStore, value: string): string[] {
  if (store === "pantone") return parsePantones(value).map((p) => p.label);
  return value.trim() ? [value.trim()] : [];
}

/** חיפוש במחסן (קצת אחרי ההקלדה); check — הערכים שבשדה: מה לא במחסן, ומה המצב שלהם */
function useStore(store: TraitStore, q: string, check: string[]) {
  const [options, setOptions] = useState<StoreOption[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [known, setKnown] = useState<Record<string, string>>({});
  const [located, setLocated] = useState<string[]>([]);
  const [canAddInk, setCanAddInk] = useState(false);
  const [canAddDie, setCanAddDie] = useState(false);
  const key = check.join("|");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void traitStoreOptions({ data: { store, q, check } }).then((res) => {
        if (!live || !res.ok) return;
        setOptions(res.data.options);
        setMissing(res.data.missing);
        setKnown(res.data.known);
        setLocated(res.data.located);
        setCanAddInk(res.data.canAddInk);
        setCanAddDie(res.data.canAddDie);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // check נגזר מ־key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, q, key]);
  return { options, missing, known, located, canAddInk, canAddDie };
}

function StorePicker({ store, label, value, onChange, onPicked, placeNow = "" }: { store: TraitStore; label: string; value: string; onChange: (value: string) => void; onPicked?: (o: StoreOption) => void; placeNow?: string }) {
  const { t, server } = useT();
  const [q, setQ] = useState("");
  const items = itemsOf(store, value);
  const { options, missing, known, located, canAddInk, canAddDie } = useStore(store, q, items);
  /** מספר המבלט החדש שנקלט; null: החלון סגור */
  const [newDie, setNewDie] = useState<string | null>(null);
  const [newDiePlace, setNewDiePlace] = useState("");
  const newDieBox = useRef<HTMLDivElement>(null);
  const newDieOpen = newDie !== null;
  useEffect(() => {
    if (!newDieOpen) return;
    // המספר כבר רשום: הסמן מחכה במיקום
    const fields = newDieBox.current?.querySelectorAll("input");
    fields?.[fields.length > 1 && newDieBox.current?.querySelector("input")?.value ? 1 : 0]?.focus();
  }, [newDieOpen]);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  const multi = store === "pantone";
  // מבלט שנמצא ויש לו מיקום: רשום, בלי חיפוש (בעלים 4.11.2026: "אין צורך להציג את החיפוש במחסן אם גם ככה הוא נמצא ויש לו מיקום"). ה־X מחזיר את החיפוש.
  // עד שהמחסן עונה בפתיחה — גם בלי חיפוש, שלא יקפוץ
  const settled = !multi && !q && items.length > 0 && (options === null || items.every((item) => located.includes(item)));
  const shownItem = (item: string) => (store === "die" ? bareDot(item) : item);
  /** אותו פריט (161567 = DOT161567) */
  const same = (a: string, b: string) => (store === "die" ? bareDot(a).toUpperCase() === bareDot(b).toUpperCase() : a === b);

  const set = (next: string[]) => onChange(next.join(", "));
  const pick = (o: StoreOption) => {
    setQ("");
    onPicked?.(o);
    if (!multi) return onChange(o.value);
    if (!items.some((x) => same(x, o.value))) set([...items, o.value]);
  };
  // טקסט ישן שיש בו יותר מהקודים (למשל "PMS 186 בלוגו") — מוצג, עד שמשנים את הבחירה
  const original = multi && value.trim() && value.trim() !== items.join(", ") ? value.trim() : "";
  const shown = (options ?? []).slice(0, 8);
  // פנטון שהוקלד ואין במחסן בדיוק כמוהו (647 C במחסן לא מכסה 647 U)
  const newInk = store === "pantone" && canAddInk && options ? parsePantones(q)[0] : undefined;
  const canAdd = newInk && !options?.some((o) => o.value === newInk.label);
  async function saveNewDie(dot: string, location: string) {
    setAdding(true);
    setAddError("");
    const res = await addDie({ data: { dot, location, strip: "", stripLocation: "", arrivedOn: "", knife: "", note: "" } });
    setAdding(false);
    if (!res.ok) return setAddError(res.error);
    setNewDie(null);
    setNewDiePlace("");
    pick({ value: bareDot(res.data.dot), hint: "", place: location });
  }
  /** Enter בחיפוש מבלט: שואלים את המחסן על מה שהוקלד עכשיו, לא על התשובה האחרונה שהגיעה למסך */
  async function enterDie() {
    const typed = q.trim();
    if (!typed || adding) return;
    setAddError("");
    const res = await traitStoreOptions({ data: { store, q: typed, check: [typed] } });
    if (!res.ok) return setAddError(res.error);
    if (res.data.options.length) return;
    // אותו מבלט בכתיב אחר: כבר במחסן, לא פותחים עוד רשומה
    if (!res.data.missing.includes(typed) || !res.data.canAddDie) return pick({ value: bareDot(typed), hint: "" });
    if (placeNow.trim()) return void saveNewDie(typed, placeNow.trim());
    setNewDiePlace("");
    setNewDie(typed);
  }
  async function addInk(label: string) {
    setAdding(true);
    setAddError("");
    const res = await savePantone({ data: { label, official: null, ours: null, balanceKg: null } });
    setAdding(false);
    if (!res.ok) return setAddError(res.error);
    pick({ value: res.data.label, hint: "" });
  }

  return (
    <div className="grid gap-1.5">
      {items.length ? (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <span key={item} className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-sm font-semibold ${missing.includes(item) ? "border-risk-ink/40 bg-risk text-risk-ink" : "border-line bg-paper text-title"}`}>
              <bdi>{shownItem(item)}</bdi>
              {/* המספר ואחריו — באותה שורה — המצב והמיקום מהמחסן */}
              {missing.includes(item) ? <span className="text-xs font-normal">· {t("st.notInStore")}</span> : known[item] ? <span className="text-xs font-normal text-muted">· {server(known[item]!)}</span> : null}
              <button type="button" aria-label={t("st.removeItem", { item: shownItem(item) })} className="text-muted hover:text-hold-ink" onClick={() => set(items.filter((x) => x !== item))}>
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {/* טקסט חופשי שאין בו קוד פנטון ("שחור X2", הגיע בהעתקת פקע — בעלים 15.12, 1003746): גם הוא נמחק ב־X. נשארים רק הקודים שבשדה */}
      {original ? (
        <span className="inline-flex items-center gap-1 justify-self-start rounded-full border border-line bg-paper px-2.5 py-1 text-sm font-normal text-muted">
          <bdi>{original}</bdi>
          <button type="button" aria-label={t("st.removeItem", { item: original })} className="text-muted hover:text-hold-ink" onClick={() => set(items)}>
            <X className="size-3.5" />
          </button>
        </span>
      ) : null}
      {settled ? null : (
        <div className="flex gap-1.5">
        <input
          aria-label={label}
          className={INPUT}
          placeholder={t("st.storeSearch")}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setNewDie(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || store !== "die") return;
            e.preventDefault();
            void enterDie();
          }}
        />
        {/* + קליטת מבלט חדש למחסן (בעלים 10.11), גם בלי Enter */}
        {store === "die" && canAddDie ? (
          <button
            type="button"
            aria-label={t("st.newDieTitle")}
            title={t("st.newDieTitle")}
            className="h-11 w-11 shrink-0 rounded-lg border border-line bg-card text-xl font-bold text-title hover:bg-paper"
            onClick={() => {
              setNewDiePlace(placeNow.trim());
              setNewDie(q.trim());
            }}
          >
            +
          </button>
        ) : null}
        </div>
      )}
      {q.trim() && options ? (
        shown.length ? (
          <ul className="grid max-h-48 gap-0.5 overflow-auto rounded-lg border border-line bg-card p-1" role="listbox" aria-label={label}>
            {shown.map((o) => {
              const chosen = items.some((x) => same(x, o.value));
              return (
                <li key={o.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={chosen}
                    disabled={chosen}
                    onClick={() => pick(o)}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-paper disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <span className="flex items-center gap-1.5">
                      <bdi className="font-semibold text-title">{o.value}</bdi>
                      {chosen ? (
                        <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-run-ink">
                          <Check className="size-3" />
                          {t("ti.chosen")}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-xs font-normal text-muted">{server(o.hint)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs font-normal text-muted">{t(store !== "die" ? "st.storeNone" : canAddDie ? "st.storeNoneAddDie" : "st.storeNoneDie")}</p>
        )
      ) : null}
      {newDie !== null ? (
        <div
          ref={newDieBox}
          role="group"
          aria-label={t("st.newDieTitle")}
          className="grid gap-1.5 rounded-lg border border-line bg-paper p-2"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (newDie.trim() && newDiePlace.trim() && !adding) void saveNewDie(newDie.trim(), newDiePlace.trim());
          }}
        >
          <p className="text-sm font-semibold">{t("st.newDieTitle")}</p>
          <input aria-label={t("st.newDieNo")} dir="ltr" className={INPUT} value={newDie} onChange={(e) => setNewDie(e.target.value)} />
          <PlacePicker label={t("st.newDiePlaceField")} value={newDiePlace} onChange={setNewDiePlace} same="" />
          <div className="flex gap-1.5">
            <button type="button" disabled={adding || !newDie.trim() || !newDiePlace.trim()} onClick={() => void saveNewDie(newDie.trim(), newDiePlace.trim())} className="h-11 rounded-lg bg-action px-3 text-sm font-semibold text-title disabled:opacity-60">
              {t("st.newDieSave")}
            </button>
            <button type="button" onClick={() => setNewDie(null)} className="h-11 rounded-lg border border-line bg-card px-3 text-sm font-semibold">
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}
      {canAdd ? (
        <button type="button" disabled={adding} onClick={() => void addInk(newInk.label)} className="h-11 justify-self-start rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper disabled:opacity-60">
          {t("st.addInk", { item: newInk.label })}
        </button>
      ) : null}
      {addError ? <p role="alert" className="text-xs font-semibold text-hold-ink">{server(addError)}</p> : null}
    </div>
  );
}

/** מיקום מבלט / מערכת פירוק: בחירה מרשימת האזורים, או הקלדה של מיקום חדש. same — "יחד עם המבלט" (אותו מיקום) */
function PlacePicker({ label, value, onChange, same }: { label: string; value: string; onChange: (value: string) => void; same: string }) {
  const { t, server } = useT();
  const [open, setOpen] = useState(false);
  const { options } = useStore("place", open ? value : "", []);
  const list = (options ?? []).filter((o) => o.value !== value).slice(0, 10);
  return (
    <div className="grid gap-1.5">
      <div className="flex gap-1.5">
        <input
          aria-label={label}
          className={INPUT}
          value={value}
          placeholder={t("ti.placeholder")}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onChange={(e) => {
            setOpen(true);
            onChange(e.target.value);
          }}
        />
        {same.trim() ? (
          <button
            type="button"
            onClick={() => onChange(same)}
            className={`h-11 shrink-0 rounded-lg border px-3 text-sm font-semibold ${value.trim() && value.trim() === same.trim() ? "border-run-ink/40 bg-run text-run-ink" : "border-line bg-card hover:bg-paper"}`}
          >
            {t("ti.withDie")}
          </button>
        ) : null}
        {value ? (
          <button type="button" aria-label={t("ti.clear", { label })} onClick={() => onChange("")} className="h-11 shrink-0 rounded-lg border border-line px-2 text-muted hover:bg-paper">
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      {open && list.length ? (
        <ul className="grid max-h-48 gap-0.5 overflow-auto rounded-lg border border-line bg-card p-1" role="listbox" aria-label={label}>
          {list.map((o) => (
            <li key={o.value}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-paper"
              >
                <bdi className="font-semibold text-title">{o.value}</bdi>
                <span className="text-xs font-normal text-muted">{server(o.hint)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
