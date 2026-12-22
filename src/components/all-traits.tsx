/**
 * "הוראות לפקע": לשונית לכל שלב בניתוב, לפי הסדר (בעלים 16.11, סקיצה ב׳: "מעמידה במרכז את המידע שחשוב לעובד הספציפי").
 * רק תחנות שבניתוב. הלשונית של התחנה שממנה נפתח החלון פתוחה ומסומנת "התחנה שלך"; הערכים בה כאריחים גדולים, לקריאה.
 * "עריכה" הופכת את הלשונית לטופס. מכרטיס הפקע ("עריכה · נייר", edit) נפתח ישר בעריכה — שם לחצו עריכה.
 * כל עובד רואה הכל. עריכה — לפי מה שהשרת מחזיר ב־editable: מנהל וקדם־דפוס — הכל;
 * עובד מורשה לתחנה — רק השדות "עובד יכול לשנות"; השאר מוצגים נעולים, ורק אם כתוב בהם משהו (בעלים 10.11). שמירה לפי שלב (saveTraits),
 * כולל שאלת האריזה לפי DOT ומידה סכין לכל ה־DOT. פקע בלי תחנת אריזה: הוראות האריזה בתוך הלשונית של התחנה האחרונה, שם אורזים.
 */
import { CircleCheck, Lock, Pencil, Repeat2, Sparkles } from "lucide-react";
import { instrTone, noteTone, type InstrTone } from "@/lib/mes/rules/instr-tone";
import { PackAskText } from "@/components/pack-ask-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { TraitInput } from "@/components/trait-input";
import { LegacyTraitRows } from "@/components/legacy-traits";
import { bareDot } from "@/lib/mes/rules/dies";
import { jobInstructions, saveTraits, type TraitView } from "@/lib/mes/traits-api";
import type { PackAsk } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { scrapTotals, type ScrapEntry } from "@/lib/mes/rules/scrap-log";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { heNum } from "@/lib/mes/catalog";

const shownValue = (v: string | undefined) => {
  const s = (v ?? "").trim();
  return s && s !== "לא" && s !== "0" ? s : "";
};

/** צבעים לאריח (בעלים 18.11: "אם זה חוזר, לא חוזר, להגיד. אם יש בלנקט סלקטיבי, לסמן"): כן — ירוק, חוזר — כחול, חדש — כהבעלים */
const TONE_BOX: Record<InstrTone, string> = { "": "border-line", yes: "border-run-ink/40 bg-run", repeat: "border-[#9cbcf0] bg-[#eaf2fe]", new: "border-[#f0c46a] bg-risk" };
const TONE_INK: Record<InstrTone, string> = { "": "text-title", yes: "text-run-ink", repeat: "text-[#1d4f9e]", new: "text-risk-ink" };

function ToneIcon({ tone, size = "size-6" }: { tone: InstrTone; size?: string }) {
  const Icon = tone === "yes" ? CircleCheck : tone === "repeat" ? Repeat2 : Sparkles;
  return <Icon className={`${size} shrink-0`} aria-hidden />;
}

function ToneMark({ tone, label }: { tone: InstrTone; label: string }) {
  return (
    <span data-tone={tone} className={`inline-flex items-center gap-1 rounded-full border-2 px-2.5 py-0.5 text-sm font-extrabold ${TONE_BOX[tone]} ${TONE_INK[tone]}`}>
      <ToneIcon tone={tone} size="size-4" />
      {label}
    </span>
  );
}

/** הלשוניות: התחנות שבניתוב ויש בהן שדות או הערה, לפי הסדר (בלי "אריזה" כשהיא נכנסת לתחנה האחרונה) */
export function instructionTabs(view: Pick<TraitView, "steps" | "fields" | "notes">): string[] {
  const routed = [...new Set(view.steps.map((s) => s.centerId))];
  return routed.filter((id) => (view.fields[id]?.length ?? 0) > 0 || Boolean(view.notes[id]));
}

export function JobInstructions({
  woId,
  current = "",
  edit: startEdit = false,
  onSaved,
}: {
  woId: string;
  /** התחנה שממנה נפתח החלון — הלשונית שלה פתוחה */
  current?: string;
  /** נפתח ישר בעריכה של current (כרטיס הפקע: "עריכה · נייר") */
  edit?: boolean;
  onSaved?: (text: string) => void | Promise<void>;
}) {
  const { t, trait, center, server, value: valueText } = useT();
  const [view, setView] = useState<TraitView | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState(current);
  const [editing, setEditing] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({});
  /** ערכים מהמערכת הישנה (legacy:…) שנמחקו בעריכה — נמחקים בשמירה */
  const [drop, setDrop] = useState<string[]>([]);
  const [ask, setAsk] = useState<PackAsk | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  /** אישור השמירה — בתוך החלון (מאחוריו לא רואים) */
  const [done, setDone] = useState("");
  /** השלב שבו לחצו "עריכה" כשבשלב אחר יש שינויים שלא נשמרו */
  const [unsavedAt, setUnsavedAt] = useState("");
  const tabsRef = useRef<HTMLDivElement>(null);
  const loaded = Boolean(view);
  // הלשונית הנבחרת בתוך התצוגה (בטלפון התחנה יכולה להיות רחוק בפס) — רק כשהיא מתחלפת, לא בכל הקלדה
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab, loaded]);

  const load = useCallback(async () => {
    const res = await jobInstructions({ data: woId });
    if (!res.ok) setError(server(res.error));
    else setView(res.data);
    return res.ok ? res.data : null;
  }, [woId, server]);

  useEffect(() => {
    void load().then((v) => {
      if (!v) return;
      const tabs = instructionTabs(v);
      setTab(tabs.includes(current) ? current : current === "pack" && v.packHost ? v.packHost : (tabs[0] ?? ""));
      if (startEdit && current && (v.editable[current]?.length ?? 0) > 0) {
        setEditing(current);
        setDraft({ ...(v.values[current] ?? {}) });
      }
    });
  }, [load, current, startEdit]);

  if (error) return <p className="text-sm font-semibold text-hold-ink">{error}</p>;
  if (!view) return <p className="text-sm text-muted">{t("common.loading")}</p>;

  /** בעלים 9.11: עוברים לעריכה של שלב אחר מיד; רק שינוי שלא נשמר עוצר, עם הסבר */
  function edit(centerId: string) {
    const before = view!.values[editing] ?? {};
    if (editing && (drop.length || [...new Set([...Object.keys(draft), ...Object.keys(before)])].some((key) => (draft[key] ?? "") !== (before[key] ?? "")))) return setUnsavedAt(centerId);
    setUnsavedAt("");
    setEditing(centerId);
    setDraft({ ...(view!.values[centerId] ?? {}) });
    setDrop([]);
    setAsk(null);
    setNote("");
    setDone("");
  }

  async function save(packScope?: "dot" | "job") {
    setBusy(true);
    const res = await saveTraits({ data: { woId, centerId: editing, values: draft, packScope, drop } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    if (res.data.ask) return setAsk(res.data.ask);
    const text = t("st.savedCenter", { center: center(editing) }) + server(res.data.note);
    setEditing("");
    setDrop([]);
    setAsk(null);
    setUnsavedAt("");
    await load();
    setDone(text);
    await onSaved?.(text);
  }

  const tabs = instructionTabs(view);
  const seqOf = new Map(view.steps.map((s) => [s.centerId, s.seq]));
  const shown = tabs.includes(tab) ? tab : (tabs[0] ?? "");

  const block = (centerId: string) => {
    const fields = view.fields[centerId] ?? [];
    const editable = new Set(view.editable[centerId] ?? []);
    const values = view.values[centerId] ?? {};
    const isEditing = editing === centerId;
    // שטאנץ: המבלט ומיקומו בשורה אחת ("161567 · O · אולם הדבקה") — מיקום המבלט לא בשורה נפרדת
    const dieLine = centerId === "die" && shownValue(values.dot);
    // "לא" בשדה "עבודה חוזרת" / "לוחות חוזרים" כן מוצג — "חדש" זה מידע לעובד (בעלים 18.11)
    const filled = fields.filter((f) => (shownValue(values[f.key]) || instrTone(f.label, values[f.key]) === "new") && !(dieLine && f.key === "diePlace"));
    // "הערות מיוחדות" — בתיבה צהובה בראש הלשונית (כמו בסקיצה), לא כאריח
    const noted = filled.filter((f) => f.key === "note");
    const tiles = filled.filter((f) => f.key !== "note");
    // עובד (מותר לו רק חלק מהשדות): מה שהוא ממלא ועוד ריק — אריח "לא מולא", כדי שיראה מה מחכה לו. מנהל — רק מה שכתוב
    const waiting = editable.size < fields.length ? fields.filter((f) => editable.has(f.key) && !shownValue(values[f.key]) && !(dieLine && f.key === "diePlace")) : [];
    const display = (key: string) => (dieLine && key === "dot" ? [bareDot(values.dot ?? ""), shownValue(values.diePlace)].filter(Boolean).join(" · ") : values[key]);
    const badge = !fields.length ? "" : editable.size === fields.length ? "" : editable.size ? t("st.someEditable", { n: editable.size }) : t("st.viewOnly");
    const wide = (text: string) => text.length > 22;
    return (
      <section key={centerId} className={`rounded-xl border ${isEditing ? "border-action" : "border-line"} bg-card`} aria-label={center(centerId)}>
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
          <h3 className="font-bold text-title">{center(centerId)}</h3>
          {badge ? <span className="rounded-full bg-wait px-2 py-0.5 text-xs text-muted">{badge}</span> : null}
          {!isEditing && editable.size ? (
            <button
              type="button"
              className="ms-auto inline-flex h-9 items-center gap-1.5 rounded-lg bg-action px-4 text-sm font-bold text-title hover:bg-action-deep"
              onClick={() => edit(centerId)}
            >
              <Pencil className="size-4" aria-hidden />
              {t("st.editCenter")}
            </button>
          ) : null}
        </div>
        {unsavedAt === centerId && editing ? (
          <p className="border-t border-line px-3 py-2 text-sm font-semibold text-hold-ink" role="alert">
            {t("st.saveFirst", { center: center(editing) })}
          </p>
        ) : null}
        <div className="grid gap-3 border-t border-line px-3 py-3">
          {view.notes[centerId] ? <p className="whitespace-pre-line rounded-xl border border-[#f0d99a] bg-setup px-3 py-2.5 text-base font-semibold text-title">{view.notes[centerId]}</p> : null}
          {!isEditing
            ? noted.map((f) => (
                <div key={f.key} className="rounded-xl border border-[#f0d99a] bg-setup px-4 py-3">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-action-ink sm:text-base">
                    {trait(centerId, f.key, f.label)}
                    {noteTone(values[f.key]) ? <ToneMark tone={noteTone(values[f.key])} label={noteTone(values[f.key]) === "repeat" ? t("st.toneRepeat") : t("st.toneNew")} /> : null}
                  </p>
                  <p className="mt-1 text-xl font-bold whitespace-pre-line text-title sm:text-2xl">
                    <bdi>{valueText(values[f.key] ?? "")}</bdi>
                  </p>
                </div>
              ))
            : null}
          {!isEditing ? (
            tiles.length || waiting.length ? (
              <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {tiles.map((f) => {
                  const raw = display(f.key) ?? "";
                  const tone = instrTone(f.label, raw);
                  // שדה "חוזר…" עם כן/לא: כתוב "חוזר" / "חדש", לא "כן" / "לא"
                  const text = tone === "repeat" && raw.trim() === "כן" ? t("st.toneRepeat") : tone === "new" && raw.trim() === "לא" ? t("st.toneNew") : valueText(raw);
                  return (
                    <div key={f.key} data-tone={tone || undefined} className={`min-w-0 rounded-xl border-2 px-3 py-2.5 ${TONE_BOX[tone]} ${wide(text) ? "col-span-2 sm:col-span-3" : ""}`}>
                      <dt className="text-sm font-semibold text-ink sm:text-base">{trait(centerId, f.key, f.label)}</dt>
                      <dd className={`mt-1 flex items-center gap-2 text-xl font-extrabold leading-snug break-words sm:text-2xl ${TONE_INK[tone]}`}>
                        {tone ? <ToneIcon tone={tone} /> : null}
                        <bdi>{text}</bdi>
                      </dd>
                    </div>
                  );
                })}
                {waiting.map((f) => (
                  <div key={f.key} className="min-w-0 rounded-xl border-2 border-dashed border-action px-3 py-2.5">
                    <dt className="text-sm font-semibold text-ink sm:text-base">{trait(centerId, f.key, f.label)}</dt>
                    <dd className="mt-1 text-lg font-semibold text-muted">{t("st.notFilled")}</dd>
                  </div>
                ))}
              </dl>
            ) : view.notes[centerId] || noted.length ? null : (
              <p className="text-sm text-muted">{t("st.noTraits")}</p>
            )
          ) : (
            <div className="grid gap-2.5">
              {/* שדה נעול וריק לא מראים (בעלים 10.11): ההוראות שכתובות נקברו מתחת לשורות של קווים */}
              {fields
                .filter((f) => editable.has(f.key) || shownValue(values[f.key]))
                .map((f) => {
                  const label = trait(centerId, f.key, f.label);
                  return editable.has(f.key) ? (
                    <div key={f.key} className="grid items-start gap-1 text-sm font-semibold sm:grid-cols-[10rem_1fr]">
                      <span className="pt-2.5">{label}</span>
                      <TraitInput field={f} label={label} value={draft[f.key] ?? ""} onChange={(value) => setDraft((cur) => ({ ...cur, [f.key]: value }))} siblings={draft} onSibling={(key, value) => setDraft((cur) => ({ ...cur, [key]: value }))} />
                    </div>
                  ) : (
                    <div key={f.key} className="grid items-center gap-1 text-sm sm:grid-cols-[10rem_1fr]" title={t("st.lockedField")}>
                      <span className="font-semibold text-muted">{label}</span>
                      <span className="flex items-center gap-1.5 text-title">
                        <Lock className="size-3.5 text-muted" aria-label={t("st.lockedField")} />
                        <bdi>{valueText(shownValue(values[f.key])) || "—"}</bdi>
                      </span>
                    </div>
                  );
                })}
              <LegacyTraitRows items={view.legacy?.[centerId] ?? []} drop={drop} onDrop={(key) => setDrop((cur) => [...cur, key])} canDrop={view.all} />
              {ask ? (
                <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert">
                  <PackAskText ask={ask} />
                  <div className="flex flex-wrap gap-2">
                    <BarButton disabled={busy} onClick={() => void save("dot")}>
                      {t("pk.allDot")}
                    </BarButton>
                    <BarButton tone="ghost" disabled={busy} onClick={() => void save("job")}>
                      {t("pk.onlyJobNext", { item: server(ask.itemLabel) })}
                    </BarButton>
                  </div>
                </div>
              ) : null}
              {note ? <p className="text-sm font-semibold text-hold-ink">{note}</p> : null}
              <div className="flex gap-2">
                <BarButton disabled={busy} onClick={() => void save()}>
                  {t("st.saveCenter")}
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => (setEditing(""), setDrop([]), setAsk(null), setNote(""), setUnsavedAt(""))}>
                  {t("common.cancel")}
                </BarButton>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  };

  return (
    <div className="grid gap-3">
      {view.scraps.length ? <ScrapLog entries={view.scraps} /> : null}
      {/* הלשוניות נגללות בתוך החלון, בלי פס גלילה (בטלפון גוררים באצבע); הלשונית הנבחרת נגללת לתוך התצוגה */}
      <div
        className="-mx-1 overflow-x-auto overflow-y-hidden border-b border-line px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="tablist"
        aria-label={t("st.stepsTabs")}
        ref={tabsRef}
      >
        <div className="flex w-max min-w-full gap-1">
          {tabs.map((id) => {
            const on = id === shown;
            const mine = id === current || (current === "pack" && id === view.packHost);
            return (
              <button
                key={id}
                type="button"
                role="tab"
                id={`instr-tab-${id}`}
                aria-selected={on}
                aria-controls="instr-panel"
                className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-[3px] px-3 py-2.5 text-base font-bold whitespace-nowrap transition ${on ? "border-action text-title" : "border-transparent text-muted hover:text-title"}`}
                onClick={() => setTab(id)}
              >
                {seqOf.get(id) ? <span className={`grid size-5 place-items-center rounded-full text-[11px] ${on ? "bg-header text-card" : "bg-wait text-muted"}`}>{seqOf.get(id)}</span> : null}
                <span>{center(id)}</span>
                {view.packHost === id ? <span className="text-xs font-semibold text-muted">+ {center("pack")}</span> : null}
                {mine ? <span className="rounded-full bg-action-tint px-1.5 py-0.5 text-[11px] font-bold text-action-ink">{t("st.yourStation")}</span> : null}
                {editing === id && !on ? <span className="size-2 rounded-full bg-action" aria-hidden /> : null}
              </button>
            );
          })}
        </div>
      </div>
      <p className="text-xs text-muted">{t("st.allInstrHint")}</p>
      {done ? (
        <p className="rounded-lg bg-run px-3 py-2 text-sm font-semibold text-run-ink" role="status">
          {done}
        </p>
      ) : null}
      <div id="instr-panel" role="tabpanel" aria-labelledby={shown ? `instr-tab-${shown}` : undefined} className="grid gap-3">
        {shown ? block(shown) : <p className="text-sm text-muted">{t("st.noTraits")}</p>}
        {/* פקע בלי תחנת אריזה: הוראות האריזה בלשונית של התחנה האחרונה */}
        {shown && view.packHost === shown ? block("pack") : null}
      </div>
    </div>
  );
}

const SCRAP_REASONS = ["נייר", "הדפסה", "צבע", "שטאנץ", "למינציה", "הדבקה", "אחר"] as const;
const isScrapReason = (r: string): r is (typeof SCRAP_REASONS)[number] => (SCRAP_REASONS as readonly string[]).includes(r);

/** יומן הפחת (בעלים 6.11): כל דיווחי הפחת של הפקע ושל הפקעות שממנה הגיעה — מתי, כמה, איפה, ממה נבע ומי דיווח */
function ScrapLog({ entries }: { entries: ScrapEntry[] }) {
  const { t, server } = useT();
  const [open, setOpen] = useState(false);
  const total = scrapTotals(entries).map((x) => `${heNum(x.qty)} ${server(x.unit)}`).join(" · ");
  return (
    <section className="rounded-xl border-2 border-hold-ink bg-hold" aria-label={t("st.scrapLog")}>
      <button type="button" className="flex w-full items-center gap-2 px-3 py-2.5 text-start" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex-1 font-bold text-hold-ink">{t("st.scrapLogHead", { n: entries.length, total })}</span>
        <span className="text-sm font-semibold text-action-ink">{open ? t("common.close") : t("st.scrapLogOpen")}</span>
      </button>
      {open ? (
        <div className="overflow-x-auto border-t border-hold-ink/30 bg-card">
          <table className="w-full text-sm">
            <thead className="text-muted">
              <tr>
                <th className="px-3 py-1.5 font-semibold">{t("st.scrapAt")}</th>
                <th className="px-3 py-1.5 font-semibold">{t("st.scrapQty")}</th>
                <th className="px-3 py-1.5 font-semibold">{t("st.scrapStation")}</th>
                <th className="px-3 py-1.5 font-semibold">{t("st.scrapFrom")}</th>
                <th className="px-3 py-1.5 font-semibold">{t("st.scrapBy")}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-t border-line">
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    {fmtDateTime(e.at)}
                    {e.woNo ? <span className="block text-xs text-muted">{e.woNo}</span> : null}
                  </td>
                  <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                    {heNum(e.qty)} {server(e.unit)}
                  </td>
                  <td className="px-3 py-1.5">{server(e.center)}</td>
                  <td className="px-3 py-1.5">{isScrapReason(e.reason) ? t(`scrap.${e.reason}`) : e.reason || "—"}</td>
                  <td className="px-3 py-1.5">{e.actor || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
