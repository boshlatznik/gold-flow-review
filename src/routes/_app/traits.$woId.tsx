import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { PackAskText } from "@/components/pack-ask-text";
import { BarButton, Note, Shell, SuggestInput, TextInput } from "@/components/mes-ui";
import { centerName } from "@/lib/mes/catalog";
import { loadTraits, saveTraits, type TraitView } from "@/lib/mes/traits-api";
import type { PackAsk } from "@/lib/mes/api";
import type { TraitField } from "@/lib/mes/traits";
import { TraitInput } from "@/components/trait-input";
import { LegacyTraitRows } from "@/components/legacy-traits";
import { DieFinder } from "@/components/die-finder";
import { STEP_GRID } from "@/components/route-order";
import { traitSuggestions } from "@/lib/mes/suggest";
import { useT } from "@/lib/i18n";
import { isNoLogoValue } from "@/lib/mes/rules/no-logo";
import { dotText } from "@/lib/mes/rules/dies";

export const Route = createFileRoute("/_app/traits/$woId")({
  // center: התחנה הפתוחה — בכתובת, כדי ש"חזרה" (גם של הדפדפן / הטלפון) תחזיר לבחירת השלב
  validateSearch: (search: Record<string, unknown>): { center?: string } => (typeof search.center === "string" && search.center ? { center: search.center } : {}),
  component: TraitsPage,
});

function TraitsPage() {
  const { woId } = Route.useParams();
  const [view, setView] = useState<TraitView | null>(null);
  const { center: centerId = "" } = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  /** התחנה נפתחה מכאן (נוספה להיסטוריה) — סגירה = צעד אחורה; נכנסו ישר לכתובת עם תחנה — מחליפים */
  const pushed = useRef(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  /** ערכים מהמערכת הישנה (legacy:…) של התחנה שנמחקו — נמחקים בשמירה */
  const [drop, setDrop] = useState<string[]>([]);
  /** מאפייני האריזה, כשהם מוצגים בתחנה האחרונה (פקע בלי תחנת אריזה) */
  const [packDraft, setPackDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  /** סוג קרטון / יח׳ בקרטון שונים מברירת המחדל של ה־DOT — לכל ה־DOT או רק לפקע הזו */
  const [ask, setAsk] = useState<PackAsk | null>(null);

  useEffect(() => {
    void loadTraits({ data: woId }).then((res) => {
      if (!res.ok) setError(res.error);
      else setView(res.data);
    });
  }, [woId]);

  useEffect(() => {
    if (view && centerId) {
      setDraft(view.values[centerId] ?? {});
      setDrop([]);
      setPackDraft(view.values.pack ?? {});
    }
  }, [view, centerId]);

  const hostHere = Boolean(centerId) && view?.packHost === centerId;
  const packHere = centerId === "pack" || hostHere;
  const packValues = hostHere ? packDraft : draft;
  const setPackValues = hostHere ? setPackDraft : setDraft;

  function openCenter(id: string) {
    if (!view) return;
    setInfo("");
    setError("");
    pushed.current = true;
    void navigate({ to: "/traits/$woId", params: { woId }, search: { center: id } });
  }

  function closeCenter() {
    if (pushed.current) {
      pushed.current = false;
      router.history.back();
    } else void navigate({ to: "/traits/$woId", params: { woId }, search: {}, replace: true });
  }

  async function save(packScope?: "dot" | "job") {
    if (!view || !centerId) return;
    setBusy(true);
    setError("");
    // התחנה האחרונה שמציגה את האריזה: הערכים נשמרים בשלב האריזה, כמו בכל פקע, רק כששינו אותם (בן של איחוד רואה את של האב, ושמירה סתם הייתה מעתיקה אותם אליו).
    // האריזה קודם: שאלת ה־DOT או שגיאה עוצרות לפני שנשמר משהו, כמו בתחנת אריזה
    const packEdited = hostHere && (Boolean(packScope) || JSON.stringify(packDraft) !== JSON.stringify(view.values.pack ?? {}));
    // תחנה בלי שדות משלה: יש רק את האריזה לשמור
    const saveOwn = async (): Promise<Awaited<ReturnType<typeof saveTraits>>> => (hostHere && !fields.length ? { ok: true, data: { ask: null, note: "" } } : saveTraits({ data: { woId, centerId, values: draft, packScope: hostHere ? undefined : packScope, drop } }));
    // מבלט שהוחלף באותו טופס: קודם התחנה, אחרת האריזה נבדקת ונרשמת על המבלט הישן
    const early = hostHere && centerId === "die" && (draft.dot ?? "") !== (view.values.die?.dot ?? "") ? await saveOwn() : null;
    const packed = packEdited && (!early || early.ok) ? await saveTraits({ data: { woId, centerId: "pack", values: packDraft, packScope } }) : null;
    const stopped = packed && (!packed.ok || packed.data.ask);
    const res = early && !early.ok ? early : stopped ? packed : (early ?? (await saveOwn()));
    setBusy(false);
    if (!res.ok) setError(res.error);
    else if (res.data.ask) setAsk(res.data.ask);
    else {
      setAsk(null);
      // שאלה שנענתה בשמירה: מידה סכין (לכל ה־DOT) / אריזה שהועתקה לפקע
      const answered = {
        knife: centerId === "die" && draft.knife?.trim() ? null : view.asks.knife,
        pack: packHere && (packValues.carton?.trim() || packValues.perCarton?.trim()) ? null : view.asks.pack,
      };
      const legacy = { ...view.legacy, [centerId]: (view.legacy?.[centerId] ?? []).filter((item) => !drop.includes(item.key)) };
      setView({ ...view, values: { ...view.values, [centerId]: draft, ...(hostHere ? { pack: packDraft } : {}) }, asks: answered, legacy });
      setInfo(`הוראות ${centerName(centerId)} נשמרו${stopped ? "" : res.data.note}${packed?.ok ? packed.data.note : ""}`);
      closeCenter();
    }
  }

  // השדות של המפעל לשלב (מסך הניהול), לא רק הרשימה בקוד
  const fields = view?.fields[centerId] ?? [];
  /** תחנה שלא בניתוב לא נפתחת (גם מכתובת ישירה) */
  const inRoute = Boolean(view?.steps.some((step) => step.centerId === centerId));

  const copyAsk =
    packHere && view?.asks.pack ? (
      <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert">
        <p className="font-bold">אין הוראות אריזה — ממי להעתיק? ({dotText(view.asks.pack.dot)})</p>
        <p className="text-sm">בפקעות הקודמות עם ה־DOT נארז בכמה דרכים. הבחירה ממלאת את סוג הקרטון ויח׳ בקרטון ואז אישור; הפקעות הקודמות לא משתנות.</p>
        <div className="flex flex-wrap gap-2">
          {view.asks.pack.options.map((o) => {
            const pack = view.asks.pack!;
            const tags = [
              o.carton === pack.latest.carton && o.perCarton === pack.latest.perCarton ? `האחרונה (פקע ${o.lastWoNo})` : "",
              o.carton === pack.majority.carton && o.perCarton === pack.majority.perCarton ? "הרוב" : "",
              o.sameItem ? "המק״ט הזה נארז כך" : "",
            ].filter(Boolean);
            const chosen = packValues.carton === o.carton && packValues.perCarton === o.perCarton;
            return (
              <BarButton key={`${o.carton}|${o.perCarton}`} tone={chosen ? "action" : "ghost"} onClick={() => setPackValues((cur) => ({ ...cur, carton: o.carton, perCarton: o.perCarton }))}>
                {o.carton || "—"} · {o.perCarton || "—"} יח׳ בקרטון
                <span className="text-xs font-normal">
                  {o.count} פקעות{tags.length ? ` · ${tags.join(" · ")}` : ""}
                </span>
              </BarButton>
            );
          })}
        </div>
      </div>
    ) : null;

  return (
    <Shell
      title={centerId ? `הוראות עבודה · ${centerName(centerId)}` : "בחר שלב להצגת מאפיינים"}
      backTo="/release"
      // בתוך תחנה: חזרה לבחירת השלב (המסך עם כל התחנות), לא למסך השחרור
      onBack={centerId ? closeCenter : undefined}
      hint={centerId ? "חלק מהשדות נבחרים מרשימה, וחלק מוקלדים. אישור שומר וחוזר לבחירת השלב." : "לוחצים על התחנה. המספר הוא סדר השלב בפקע."}
      actions={
        centerId ? (
          <div className="flex gap-2">
            <BarButton tone="ghost" onClick={closeCenter}>
              חזרה
            </BarButton>
            <BarButton disabled={busy} onClick={() => void save()}>
              אישור
            </BarButton>
          </div>
        ) : null
      }
    >
      <div className={`mx-auto flex w-full flex-1 flex-col gap-3 p-3 ${centerId ? "max-w-7xl" : ""}`}>
        <Note text={error || info} />
        {ask && packHere ? (
          <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert">
            <PackAskText ask={ask} />
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy} onClick={() => void save("dot")}>
                לכל ה־DOT (גם בפקעות הפתוחות)
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => void save("job")}>
                רק לפקע הזו — נשמר ל־{ask.itemLabel} גם בפעמים הבאות
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => setAsk(null)}>
                חזרה
              </BarButton>
            </div>
          </div>
        ) : null}
        {view ? (
          <p className="text-sm text-muted">
            פקע {view.woNo} · {view.customer} · מק״ט {view.itemCode} · {view.description}
          </p>
        ) : null}
        {/* רק התחנות שבניתוב, לפי הסדר — תחנה שלא בניתוב לא מופיעה */}
        {view && !centerId ? (
          view.steps.length ? (
            <div className={STEP_GRID}>
              {view.steps.map((step, i) => (
                <button
                  key={`${step.centerId}-${step.seq}`}
                  type="button"
                  onClick={() => openCenter(step.centerId)}
                  className="flex min-h-16 items-center gap-2 rounded-lg border border-line bg-card px-3 text-right text-lg font-semibold text-title hover:border-muted/40 active:bg-paper"
                >
                  {/* המספר כמו במסך התהליך: המקום בסדר */}
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-header text-base font-bold text-card">{i + 1}</span>
                  <span className="min-w-0">
                    <span className="block">{centerName(step.centerId)}</span>
                    {view.packHost === step.centerId ? <span className="block text-sm font-normal text-muted">כולל הוראות {centerName("pack")}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">לפקע עדיין אין תהליך — קודם בוחרים תהליך, ואז ממלאים הוראות לכל תחנה.</p>
          )
        ) : null}
        {/* בנים עם תהליך משלהם (בעלים 11.11): התחנות שלהם אחרי השטאנץ, וההוראות נשמרות לבן */}
        {view && !centerId
          ? view.kids.map((kid) => (
              <section key={kid.woId} className="grid gap-2" aria-label={`פקע בן ${kid.woNo}`}>
                <p className="text-sm font-semibold text-title">
                  פקע בן {kid.woNo} · {kid.description} · תהליך משלה אחרי השטאנץ
                </p>
                <div className={STEP_GRID}>
                  {kid.route.map((id, i) => (
                    <button
                      key={`${kid.woId}-${id}-${i}`}
                      type="button"
                      onClick={() => void navigate({ to: "/traits/$woId", params: { woId: kid.woId }, search: { center: id } })}
                      className="flex min-h-16 items-center gap-2 rounded-lg border border-line bg-card px-3 text-right text-lg font-semibold text-title hover:border-muted/40 active:bg-paper"
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-header text-base font-bold text-card">{i + 1}</span>
                      <span className="min-w-0">{centerName(id)}</span>
                    </button>
                  ))}
                </div>
              </section>
            ))
          : null}
        {centerId && view && !inRoute ? <p className="text-sm text-muted">{centerName(centerId)} לא בניתוב של הפקע הזו.</p> : null}
        {centerId && inRoute ? (
          <section className="grid gap-3">
            {view?.notes[centerId] ? <p className="rounded-xl bg-setup/60 px-3 py-2 text-sm">{view.notes[centerId]}</p> : null}
            {centerId === "die" && view?.asks.knife ? (
              <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert">
                <p className="font-bold">מידה סכין לבדיקה — בפקעות עם ה־DOT רשומות מידות שונות</p>
                <p className="text-sm">בוחרים את הנכונה (נכנסת לשדה "מידה סכין") ואז אישור — היא תחול על כל הפקעות עם ה־DOT.</p>
                <div className="flex flex-wrap gap-2">
                  {view.asks.knife.map((o) => (
                    <BarButton key={o.value} tone={draft.knife === o.value ? "action" : "ghost"} onClick={() => setDraft((cur) => ({ ...cur, knife: o.value }))}>
                      {o.value}
                      <span className="text-xs font-normal">
                        פקעות {o.jobs.join(", ") || "—"} · אחרונה {o.last || "—"}
                      </span>
                    </BarButton>
                  ))}
                </div>
              </div>
            ) : null}
            {centerId === "pack" ? copyAsk : null}
            {/* המבלט מהמחסן: חיפוש אוטומטי לפקע, והפרטים (מיקום ועוד) של מה שבשדה */}
            {centerId === "die" ? <DieFinder woId={woId} values={draft} onFill={(patch) => setDraft((cur) => ({ ...cur, ...patch }))} /> : null}
            {fields.map((field) => (
              <FieldRow
                key={field.key}
                field={field}
                value={draft[field.key] ?? ""}
                onChange={(value) => setDraft((cur) => ({ ...cur, [field.key]: value }))}
                siblings={draft}
                onSibling={(key, value) => setDraft((cur) => ({ ...cur, [key]: value }))}
              />
            ))}
            <LegacyTraitRows items={view?.legacy?.[centerId] ?? []} drop={drop} onDrop={(key) => setDrop((cur) => [...cur, key])} canDrop={Boolean(view?.all)} />
          </section>
        ) : null}
        {hostHere && inRoute ? (
          <section className="grid gap-3 border-t-2 border-line pt-3" aria-label={centerName("pack")}>
            <div>
              <h2 className="text-lg font-bold text-title">{centerName("pack")}</h2>
              <p className="text-sm text-muted">הפקע לא עוברת בתחנת אריזה, ולכן הוראות האריזה נמצאות כאן.</p>
            </div>
            {view?.notes.pack ? <p className="rounded-xl bg-setup/60 px-3 py-2 text-sm">{view.notes.pack}</p> : null}
            {copyAsk}
            {(view?.fields.pack ?? []).map((field) => (
              <FieldRow
                key={field.key}
                field={field}
                value={packDraft[field.key] ?? ""}
                onChange={(value) => setPackDraft((cur) => ({ ...cur, [field.key]: value }))}
                siblings={packDraft}
                onSibling={(key, value) => setPackDraft((cur) => ({ ...cur, [key]: value }))}
              />
            ))}
          </section>
        ) : null}
      </div>
    </Shell>
  );
}

function FieldRow({ field, value, onChange, siblings, onSibling }: { field: TraitField; value: string; onChange: (value: string) => void; siblings: Record<string, string>; onSibling: (key: string, value: string) => void }) {
  const options = field.options && value && !field.options.includes(value) ? [value, ...field.options] : field.options ?? [];
  const ideas = traitSuggestions(field.label, field.key);
  const { t } = useT();
  const noLogoHint = isNoLogoValue(value) ? <p className="text-xs font-semibold text-muted sm:col-start-2">{t("tr.noLogoHint")}</p> : null;
  if (field.control === "store") {
    return (
      <div className="grid items-start gap-2 sm:grid-cols-[220px_1fr]">
        <span className="pt-2.5 text-sm font-semibold">{field.label}</span>
        <TraitInput field={field} label={field.label} value={value} onChange={onChange} siblings={siblings} onSibling={onSibling} />
        {noLogoHint}
      </div>
    );
  }
  return (
    <label className="grid items-center gap-2 sm:grid-cols-[220px_1fr]">
      <span className="text-sm font-semibold">{field.label}</span>
      {field.control === "combo" ? (
        <select
          className="h-12 rounded-lg border border-line bg-card px-3 text-title"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value=""> </option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : ideas.length > 0 ? (
        <SuggestInput
          inputMode={field.control === "number" ? "decimal" : "text"}
          value={value}
          options={ideas}
          onChange={onChange}
        />
      ) : (
        <TextInput inputMode={field.control === "number" ? "decimal" : "text"} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
      {noLogoHint}
    </label>
  );
}
