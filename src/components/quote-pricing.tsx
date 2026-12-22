/**
 * ניהול → תמחור: המחירון האחד של המפעל (בעלים, 24.10: "תאחד את הדפים למקום מנוהל אחד ... דף ניהול אחד שיהיה מסודר, קל
 * לתפעול, אלגנטי, אינטואיטיבי"). כל התמחור קורא ממנו — הצעות מחיר באתר, דף הסוכן ומפעלי הניסיון: אותן הכנות, ריצות, נייר
 * ובחירות. חלקים בלשוניות (תחנות ובחירות, נייר, צבע, סכינים, כללי, משלוח, סוכנים); תחנה מוצגת בשורת סיכום ונפתחת לעריכה;
 * שינוי שלא נשמר — פס שמירה למטה, בכל לשונית.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { BASIS, DIFFICULTIES, STEPS, type DifficultyId, type Grades, type StepId } from "@/lib/mes/quote";
import { getQuoteRules, saveQuoteRules } from "@/lib/mes/quote-api";
import type { InkRule, PaperRule, QuoteRuleView, RuleOption, StationRule, ZoneRule } from "@/lib/mes/quote-rules";
import { CENTERS, centerName } from "@/lib/mes/catalog";
import { DecimalInput } from "@/components/decimal-input";
import { safeLocal } from "@/lib/safe-storage";

function moneyInput(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
/** מחיר מהשדה העשרוני: שלילי — 0 */
const money = (n: number) => (n >= 0 ? n : 0);

const FIELD = "h-10 w-full rounded-lg border border-line bg-card px-2";
const CARD = "rounded-xl border border-line bg-card p-3";

/** מה כל תחנה סופרת — ההסבר בכרטיס */
const BASIS_NOTE: Record<string, string> = {
  over: "הכנה, ועוד ריצה לכל גיליון מעבר לכלולים בהכנה",
  run: "הכנה, ועוד ריצה לכל גיליון או יחידה",
  pallet: "תעריף למשטח: גיליונות ÷ גיליונות במשטח × תעריף",
  carton: "מחיר לקרטון: ⌈כמות ÷ יח׳ בקרטון⌉ × מחיר",
  fixed: "סכום קבוע לעבודה, לא תלוי בכמות",
};

type SectionId = "stations" | "paper" | "inks" | "dies" | "general" | "ship" | "agents";
const SECTIONS: { id: SectionId; label: string; hint: string }[] = [
  { id: "stations", label: "תחנות ובחירות", hint: "הכנה וריצה לכל תחנה בשלוש רמות קושי — בהצעה הרמה נקבעת לבד ואפשר לשנות אותה. בכל גימור — הבחירות שלו (UV מוגבה, סוגי למינציה …) עם המחיר שלהן." },
  { id: "paper", label: "נייר", hint: "מחיר לטון לכל סוג, ומחיר אחר לגרמאז׳ מסוים. מחיר גיליון = רוחב × אורך × גרמאז׳ × טון ÷ 10,000,000,000." },
  { id: "inks", label: "צבע", hint: "תוספת על מחיר ההדפסה לפי סוג הצבע: הכנה, ועוד לכל גיליון מעבר לכלולים בהכנה." },
  { id: "dies", label: "סכינים", hint: "מורכבות השטאנץ מהסידור, ומבלט חדש לפי מטר סכין — בהצעה עם סידור (קובץ סכין, המחולל, דף הסוכן)." },
  { id: "general", label: "כללי", hint: "פחת להצעה חדשה, גרמאז׳ גבוה, גיליונות במשטח והצמדה." },
  { id: "ship", label: "משלוח", hint: "משטח ראשון, וכל משטח נוסף, לפי אזור." },
  { id: "agents", label: "סוכנים", hint: "קישורים לדף התמחור של סוכן שטח. המחיר שם = העלות לפי המחירון הזה (אותו חישוב כמו הצעה באתר) + המרווח של הקישור." },
];

/** התחנות בקבוצות לפי סדר העבודה; תחנה שלא ברשימה — בקבוצה האחרונה */
const GROUPS: { label: string; steps: StepId[] }[] = [
  { label: "הדפסה וגימור", steps: ["print", "plates", "varnish", "lam", "uv", "foil", "emboss"] },
  { label: "עיבוד והדבקה", steps: ["mount", "die", "dieTool", "cut", "strip", "window", "glue", "assemble", "handle"] },
  { label: "אריזה", steps: ["pack"] },
];

const SECTION_KEY = "gf.pricing.section";

const num = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });
const grades = (g: Grades) => DIFFICULTIES.map((d) => num(g[d.id])).join(" / ");

/** שורת הסיכום של תחנה (כשהכרטיס סגור): המחירים בשלוש הרמות — קלה / רגילה / קשה — ומספר הבחירות */
function stationSummary(stepId: StepId, station: StationRule): string {
  const basis = BASIS[stepId];
  const parts: string[] = [];
  if (basis === "fixed") parts.push(stepId === "plates" && station.each > 0 ? `${num(station.each)} לפלטה` : `סכום קבוע ${grades(station.setup)}`);
  else if (basis === "pallet") parts.push(`למשטח ${grades(station.run)}`);
  else if (basis === "carton") parts.push(station.each > 0 ? `${num(station.each)} לקרטון` : `לקרטון ${grades(station.run)}`);
  else {
    if (station.hasSetup) parts.push(`הכנה ${grades(station.setup)}`);
    parts.push(`ריצה ${grades(station.run)} ${station.runUnit === "unit" ? "ליחידה" : "לגיליון"}`);
    if (DIFFICULTIES.some((d) => station.area[d.id] > 0)) parts.push(`למ״ר ${grades(station.area)}`);
  }
  if (station.options.length) parts.push(`${station.options.length} בחירות`);
  return parts.join(" · ");
}

function firstSection(hasAgents: boolean): SectionId {
  const ok = (v: string | null | undefined): v is SectionId => SECTIONS.some((s) => s.id === v) && (hasAgents || v !== "agents");
  if (typeof window === "undefined") return "stations";
  const fromUrl = new URLSearchParams(window.location.search).get("sec");
  if (ok(fromUrl)) return fromUrl;
  try {
    const saved = safeLocal.getItem(SECTION_KEY);
    if (ok(saved)) return saved;
  } catch {
    // אחסון חסום — מתחילים מהתחנות
  }
  return "stations";
}

/** agents — קישורי הסוכנים (בעלים בלבד): לשונית "סוכנים" באותו דף */
export function QuotePricing({ agents }: { agents?: ReactNode } = {}) {
  const [view, setView] = useState<QuoteRuleView | null>(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<SectionId>("stations");
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setSection(firstSection(Boolean(agents)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let live = true;
    void getQuoteRules().then((res) => {
      if (!live) return;
      if (!res.ok) setError(res.error);
      else {
        setView(res.data);
        setSaved(JSON.stringify(res.data));
      }
    });
    return () => {
      live = false;
    };
  }, []);

  const dirty = useMemo(() => Boolean(view) && JSON.stringify(view) !== saved, [view, saved]);

  // יציאה מהדף עם שינויים שלא נשמרו — הדפדפן שואל
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function pick(id: SectionId) {
    setSection(id);
    try {
      safeLocal.setItem(SECTION_KEY, id);
    } catch {
      // אחסון חסום — הלשונית לא נזכרת
    }
  }

  function toggle(stepId: string) {
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  }

  function patch(partial: Partial<QuoteRuleView>) {
    setInfo("");
    setView((cur) => cur && { ...cur, ...partial });
  }

  function patchStation(stepId: string, partial: Partial<StationRule>) {
    patch({});
    setView((cur) => cur && { ...cur, stations: cur.stations.map((station) => (station.stepId === stepId ? { ...station, ...partial } : station)) });
  }

  function patchGrade(stepId: string, field: "setup" | "run" | "area", level: DifficultyId, price: number) {
    patch({});
    setView((cur) => cur && { ...cur, stations: cur.stations.map((station) => (station.stepId === stepId ? { ...station, [field]: { ...station[field], [level]: price } } : station)) });
  }

  function patchOption(stepId: string, id: string, partial: Partial<RuleOption>) {
    patch({});
    setView((cur) => cur && { ...cur, stations: cur.stations.map((station) => (station.stepId === stepId ? { ...station, options: station.options.map((option) => (option.id === id ? { ...option, ...partial } : option)) } : station)) });
  }

  /** מחיר של בחירה ברמה אחת. בחירה שנשמרה עם מחיר אחד מקבלת אותו בשלוש הרמות, ומכאן — לכל רמה */
  function patchOptionLevel(stepId: string, id: string, field: "setupBy" | "runBy", level: DifficultyId, price: number) {
    patch({});
    const same = (n: number) => ({ easy: n, normal: n, hard: n });
    setView((cur) => cur && {
      ...cur,
      stations: cur.stations.map((station) =>
        station.stepId !== stepId
          ? station
          : {
              ...station,
              options: station.options.map((option) => {
                if (option.id !== id) return option;
                const setupBy = { ...(option.setupBy ?? same(option.setup)) };
                const runBy = { ...(option.runBy ?? same(option.run)) };
                (field === "setupBy" ? setupBy : runBy)[level] = price;
                return { ...option, setupBy, runBy, setup: setupBy.normal, run: runBy.normal };
              }),
            },
      ),
    });
  }

  function addOption(stepId: string) {
    const option: RuleOption = { id: crypto.randomUUID(), name: "", setup: 0, run: 0, setupBy: { easy: 0, normal: 0, hard: 0 }, runBy: { easy: 0, normal: 0, hard: 0 } };
    patch({});
    setView((cur) => cur && { ...cur, stations: cur.stations.map((station) => (station.stepId === stepId ? { ...station, options: [...station.options, option] } : station)) });
  }

  function removeOption(stepId: string, id: string) {
    patch({});
    setView((cur) => cur && { ...cur, stations: cur.stations.map((station) => (station.stepId === stepId ? { ...station, options: station.options.filter((option) => option.id !== id) } : station)) });
  }

  function patchPaper(id: string, partial: Partial<PaperRule>) {
    patch({});
    setView((cur) => cur && { ...cur, papers: cur.papers.map((paper) => (paper.id === id ? { ...paper, ...partial } : paper)) });
  }

  /** סוג נייר חדש (בעלים 31.10: "חסר הוספה או הסרה של סוגים"): שם ומחיר לטון; המזהה קבוע, כך שהצעות שבחרו בו נשארות קשורות */
  function addPaper() {
    patch({});
    setView((cur) => cur && { ...cur, papers: [...cur.papers, { id: `paper-${crypto.randomUUID().slice(0, 8)}`, name: "", ton: 0, byGsm: [] }] });
  }

  function removePaper(id: string) {
    patch({});
    setView((cur) => cur && { ...cur, papers: cur.papers.filter((paper) => paper.id !== id) });
  }

  function patchInk(id: string, partial: Partial<InkRule>) {
    patch({});
    setView((cur) => cur && { ...cur, inks: cur.inks.map((ink) => (ink.id === id ? { ...ink, ...partial } : ink)) });
  }

  function patchZone(id: string, partial: Partial<ZoneRule>) {
    patch({});
    setView((cur) => cur && { ...cur, zones: cur.zones.map((zone) => (zone.id === id ? { ...zone, ...partial } : zone)) });
  }

  async function save() {
    if (!view) return;
    const paperProblem = !view.papers.length ? "צריך לפחות סוג נייר אחד" : view.papers.some((paper) => !paper.name.trim()) ? "לכל סוג נייר צריך שם" : view.papers.some((paper) => !(paper.ton > 0)) ? "לכל סוג נייר צריך מחיר לטון" : "";
    if (paperProblem) {
      setError(paperProblem);
      pick("paper");
      return;
    }
    const unnamed = view.stations.find((station) => station.options.some((option) => !option.name.trim()));
    if (unnamed) {
      setError(`לכל בחירה ברשימה צריך שם (${STEPS.find((s) => s.id === unnamed.stepId)?.label ?? unnamed.stepId})`);
      pick("stations");
      setOpen((cur) => new Set(cur).add(unnamed.stepId));
      return;
    }
    setBusy(true);
    setError("");
    setInfo("");
    const res = await saveQuoteRules({ data: view });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSaved(JSON.stringify(view));
    setInfo("המחירון נשמר. טיוטות מחושבות לפיו; הצעה שנשלחה נשארת עם המחירון שנשלחה איתו");
  }

  function discard() {
    if (!saved) return;
    setView(JSON.parse(saved) as QuoteRuleView);
    setError("");
    setInfo("");
  }

  if (!view) return <p className="text-sm text-muted">{error || "טוען מחירון…"}</p>;

  const sections = SECTIONS.filter((s) => s.id !== "agents" || agents);
  const current = sections.find((s) => s.id === section) ?? sections[0]!;
  const listed = new Set(GROUPS.flatMap((g) => g.steps));
  const groups = GROUPS.map((g, i) => ({
    ...g,
    steps: [...g.steps, ...(i === GROUPS.length - 1 ? STEPS.map((s) => s.id).filter((id) => id !== "ship" && !listed.has(id)) : [])],
  }));

  return (
    <section className="grid min-w-0 grid-cols-1 gap-3" aria-label="מחירון">
      <div>
        <h2 className="text-xl font-bold text-title">מחירון ותמחור</h2>
        <p className="max-w-3xl text-sm text-muted">מחירון אחד לכל התמחור במפעל: הצעות מחיר באתר, דף הסוכן ומפעלי הניסיון — אותן הכנות, ריצות, נייר ובחירות.</p>
      </div>

      <div role="tablist" aria-label="חלקי המחירון" className="sticky top-0 z-10 -mx-3 flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-line bg-paper/95 px-3 py-2 backdrop-blur">
        {sections.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={s.id === current.id}
            className={`min-h-10 shrink-0 rounded-full px-4 text-sm font-semibold transition-colors ${s.id === current.id ? "bg-header text-card" : "border border-line bg-card text-ink hover:bg-action-tint"}`}
            onClick={() => pick(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-label={current.label} className="grid grid-cols-1 gap-3">
        <p className="max-w-3xl text-sm text-muted">{current.hint}</p>
        <Note text={error} />
        {info ? (
          <p className="text-sm font-semibold text-run-ink" role="status">
            {info}
          </p>
        ) : null}

        {current.id === "stations" ? (
          <div className="grid grid-cols-1 gap-4">
            <p className="text-xs text-muted">בסיכום של כל תחנה — המחירים לפי הרמה: קלה / רגילה / קשה. לחיצה על תחנה פותחת אותה לעריכה.</p>
            {groups.map((group) => (
              <div key={group.label} className="grid grid-cols-1 gap-2">
                <h3 className="text-sm font-bold text-title">{group.label}</h3>
                {group.steps.map((stepId) => {
                  const step = STEPS.find((s) => s.id === stepId);
                  const station = view.stations.find((row) => row.stepId === stepId);
                  if (!step || !station) return null;
                  return (
                    <StationCard
                      key={stepId}
                      stepId={stepId}
                      label={step.label}
                      station={station}
                      expanded={open.has(stepId)}
                      onToggle={() => toggle(stepId)}
                      patchStation={patchStation}
                      patchGrade={patchGrade}
                      patchOption={patchOption}
                      patchOptionLevel={patchOptionLevel}
                      addOption={addOption}
                      removeOption={removeOption}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}

        {current.id === "paper" ? (
          <article className={CARD} aria-label="מחירון נייר">
            <div className="grid gap-3">
              {view.papers.map((paper) => (
                <div key={paper.id} className="grid gap-2 border-b border-line/60 pb-3 last:border-0 last:pb-0">
                  <div className="grid grid-cols-[1fr_8rem_2.5rem] items-end gap-2">
                    <input value={paper.name} placeholder="שם הסוג" aria-label="שם סוג הנייר" className={`${FIELD} font-semibold`} onChange={(e) => patchPaper(paper.id, { name: e.target.value })} />
                    <label className="text-xs text-muted">
                      לטון
                      <DecimalInput aria-label={`מחיר לטון ${paper.name}`} className={FIELD} value={paper.ton} onValue={(n) => patchPaper(paper.id, { ton: money(n) })} />
                    </label>
                    <button type="button" aria-label={`הסרת ${paper.name || "הסוג"}`} title="הסרה" className="grid size-10 place-items-center rounded-lg text-muted hover:bg-hold hover:text-hold-ink" onClick={() => removePaper(paper.id)}>
                      ✕
                    </button>
                  </div>
                  {paper.byGsm.map((row, i) => (
                    <div key={i} className="grid grid-cols-[1fr_7rem_7rem_auto] items-center gap-2 text-sm">
                      <span className="text-muted">גרמאז׳ מסוים</span>
                      <input
                        inputMode="numeric"
                        aria-label="גרמאז׳"
                        placeholder="גר׳"
                        className={FIELD}
                        value={row.gsm || ""}
                        onChange={(e) => patchPaper(paper.id, { byGsm: paper.byGsm.map((r, j) => (j === i ? { ...r, gsm: Math.round(moneyInput(e.target.value)) } : r)) })}
                      />
                      <DecimalInput
                        aria-label="מחיר לטון לגרמאז׳"
                        placeholder="לטון"
                        className={FIELD}
                        value={row.ton}
                        blankZero
                        onValue={(n) => patchPaper(paper.id, { byGsm: paper.byGsm.map((r, j) => (j === i ? { ...r, ton: money(n) } : r)) })}
                      />
                      <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => patchPaper(paper.id, { byGsm: paper.byGsm.filter((_, j) => j !== i) })}>
                        מחיקה
                      </button>
                    </div>
                  ))}
                  <button type="button" className="justify-self-start text-sm font-semibold text-action-ink" onClick={() => patchPaper(paper.id, { byGsm: [...paper.byGsm, { gsm: 0, ton: paper.ton }] })}>
                    + מחיר לגרמאז׳
                  </button>
                </div>
              ))}
              <button type="button" className="justify-self-start text-sm font-semibold text-action-ink" onClick={addPaper}>
                + הוספת סוג נייר
              </button>
            </div>
          </article>
        ) : null}

        {current.id === "inks" ? (
          <article className={CARD} aria-label="הדפסה — סוג צבע">
            <div className="grid gap-2">
              <div className="grid grid-cols-[1fr_7rem_7rem] gap-2 text-xs text-muted">
                <span>צבע</span>
                <span>תוספת הכנה</span>
                <span>תוספת לגיליון</span>
              </div>
              {view.inks.map((ink) => (
                <div key={ink.id} className="grid grid-cols-[1fr_7rem_7rem] items-center gap-2 text-sm">
                  <span>{ink.name}</span>
                  <DecimalInput aria-label={`תוספת הכנה ${ink.name}`} className={FIELD} value={ink.setup} onValue={(n) => patchInk(ink.id, { setup: money(n) })} />
                  <DecimalInput aria-label={`תוספת לגיליון ${ink.name}`} className={FIELD} value={ink.run} onValue={(n) => patchInk(ink.id, { run: money(n) })} />
                </div>
              ))}
              {/* פנטון: לכל צבע ספוט, כפול מספר הפנטונים בהצעה */}
              <div className="grid grid-cols-[1fr_7rem_7rem] items-center gap-2 text-sm">
                <span>פנטון — לכל צבע</span>
                <DecimalInput aria-label="הכנה לכל פנטון" className={FIELD} value={view.pantone.setup} onValue={(n) => patch({ pantone: { ...view.pantone, setup: money(n) } })} />
                <DecimalInput aria-label="לגיליון לכל פנטון" className={FIELD} value={view.pantone.run} onValue={(n) => patch({ pantone: { ...view.pantone, run: money(n) } })} />
              </div>
            </div>
          </article>
        ) : null}

        {current.id === "dies" ? (
          <article className={`${CARD} grid gap-4`} aria-label="סידור סכינים">
            <p className="text-sm text-muted">
              קשה — מעל מטר הסכין, מהאאוטים, מספר החיתוכים הפנימיים או הרדיוסים הקטנים, או פרפורציה / ריץ. קל — עד מטר הסכין והאאוטים של "קל", בלי חיתוכים פנימיים. מבלט חדש = בסיס + מטרים ×
              מחיר למטר. ערכי הפתיחה — הנחה לכיול מול חשבוניות הסכינאי.
            </p>
            {(
              [
                [
                  "מורכבות השטאנץ",
                  [
                    ["easyKnifeM", "קל — עד מטר סכין לגיליון"],
                    ["hardKnifeM", "קשה — מעל מטר סכין לגיליון"],
                    ["easyUps", "קל — עד אאוטים"],
                    ["hardUps", "קשה — מאאוטים"],
                    ["hardInterior", "קשה — מחיתוכים פנימיים ליחידה"],
                    ["hardSmallRadii", "קשה — מרדיוסים קטנים ליחידה"],
                  ],
                ],
                [
                  "מבלט חדש",
                  [
                    ["dieBase", "בסיס ₪"],
                    ["cutPerM", "חיתוך — ₪ למטר"],
                    ["creasePerM", "ביג — ₪ למטר"],
                    ["perfPerM", "פרפורציה — ₪ למטר"],
                    ["partialPerM", "ריץ — ₪ למטר"],
                  ],
                ],
              ] as const
            ).map(([title, fields]) => (
              <div key={title} className="grid gap-2">
                <h3 className="text-sm font-bold text-title">{title}</h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  {fields.map(([key, label]) => (
                    <label key={key} className="text-sm">
                      {label}
                      <DecimalInput className={`mt-1 ${FIELD}`} value={view.dieLayout[key]} onValue={(n) => patch({ dieLayout: { ...view.dieLayout, [key]: money(n) } })} />
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </article>
        ) : null}

        {current.id === "general" ? (
          <article className={`${CARD} grid gap-3 sm:grid-cols-2`} aria-label="כללי">
            <label className="text-sm">
              פחת בגיליונות (ברירת מחדל להצעה חדשה ולדף הסוכן)
              <input inputMode="numeric" className={`mt-1 ${FIELD}`} value={view.waste} onChange={(e) => patch({ waste: Math.round(moneyInput(e.target.value)) })} />
            </label>
            <label className="text-sm">
              גרמאז׳ גבוה — מכאן הדפסה ושטאנץ קשים
              <input inputMode="numeric" className={`mt-1 ${FIELD}`} value={view.heavyGsm} onChange={(e) => patch({ heavyGsm: Math.round(moneyInput(e.target.value)) })} />
            </label>
            <p className="text-sm text-muted sm:col-span-2">גיליונות במשטח, כשאין אריזה שמורה: גובה הערימה ÷ עובי הגיליון. העובי = משקל מרחבי × מיקרון לגרם, והצמדה מוסיפה את עובי הגלי.</p>
            <label className="text-sm">
              גובה ערימת גיליונות (ס״מ)
              <DecimalInput className={`mt-1 ${FIELD}`} value={view.palletHeightCm} onValue={(n) => patch({ palletHeightCm: money(n) })} />
            </label>
            <label className="text-sm">
              עובי לכל גרם (מיקרון)
              <DecimalInput className={`mt-1 ${FIELD}`} value={view.micronsPerGsm} onValue={(n) => patch({ micronsPerGsm: money(n) })} />
            </label>
            <label className="text-sm">
              תוספת עובי בהצמדה (מ״מ, גל E; גל B — פי 2)
              <DecimalInput className={`mt-1 ${FIELD}`} value={view.mountMm} onValue={(n) => patch({ mountMm: money(n) })} />
            </label>
            <label className="text-sm">
              גל B בהצמדה — תוספת ₪ למ״ר
              <DecimalInput className={`mt-1 ${FIELD}`} value={view.fluteBArea} onValue={(n) => patch({ fluteBArea: money(n) })} />
            </label>
            <p className="text-sm text-muted sm:col-span-2">יח׳ בקרטון, כשאין אריזת מאסטר שמורה ולא נרשם ביד: נפח הקרטון × 78% ÷ נפח קופסה מודבקת שטוחה (שטח היחידה, עובי, סוג ההדבקה).</p>
            <div className="grid grid-cols-3 gap-2 text-sm sm:col-span-2">
              {(["l", "w", "h"] as const).map((k) => (
                <label key={k}>
                  קרטון מאסטר — {k === "l" ? "אורך" : k === "w" ? "רוחב" : "גובה"} (ס״מ)
                  <DecimalInput className={`mt-1 ${FIELD}`} value={view.cartonCm[k]} onValue={(n) => patch({ cartonCm: { ...view.cartonCm, [k]: money(n) } })} />
                </label>
              ))}
            </div>
            <label className="text-sm">
              תוקף הצעת מחיר במכתב (ימים)
              <input inputMode="numeric" className={`mt-1 ${FIELD}`} value={view.quoteValidDays} onChange={(e) => patch({ quoteValidDays: Math.round(moneyInput(e.target.value)) })} />
            </label>
            <label className="text-sm">
              קרטון גדול אוטומטי — עד כך קרטונים במשטח (0 = כבוי, בוחרים בהצעה)
              <input inputMode="numeric" className={`mt-1 ${FIELD}`} value={view.bigCartonPallet} onChange={(e) => patch({ bigCartonPallet: Math.round(moneyInput(e.target.value)) })} />
            </label>
          </article>
        ) : null}

        {current.id === "ship" ? (
          <article className={CARD} aria-label="משלוח לפי אזור">
            <p className="text-sm text-muted">מספר המשטחים: מאריזת המאסטר, אחרת מגיליונות במשטח, אחרת הערכה לפי משקל.</p>
            <div className="mt-3 grid gap-2">
              <div className="grid grid-cols-[1fr_7rem_7rem] gap-2 text-xs text-muted">
                <span>אזור</span>
                <span>משטח ראשון</span>
                <span>כל נוסף</span>
              </div>
              {view.zones.map((zone) => (
                <div key={zone.id} className="grid grid-cols-[1fr_7rem_7rem] items-center gap-2 text-sm">
                  <span>{zone.name}</span>
                  <DecimalInput aria-label={`משטח ראשון ${zone.name}`} className={FIELD} value={zone.first} onValue={(n) => patchZone(zone.id, { first: money(n) })} />
                  <DecimalInput aria-label={`כל משטח נוסף ${zone.name}`} className={FIELD} value={zone.next} onValue={(n) => patchZone(zone.id, { next: money(n) })} />
                </div>
              ))}
            </div>
          </article>
        ) : null}

        {current.id === "agents" ? agents : null}
      </div>

      {dirty ? (
        <div className="sticky bottom-0 z-10 -mx-3 flex flex-wrap items-center justify-between gap-2 border-t border-action bg-action-tint/95 px-3 py-2 backdrop-blur" role="region" aria-label="שינויים שלא נשמרו">
          <p className="text-sm font-semibold text-title">יש שינויים במחירון שלא נשמרו</p>
          <div className="flex gap-2">
            <BarButton tone="ghost" disabled={busy} onClick={discard}>
              ביטול השינויים
            </BarButton>
            <BarButton disabled={busy} onClick={() => void save()}>
              שמירה
            </BarButton>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function StationCard({
  stepId,
  label,
  station,
  expanded,
  onToggle,
  patchStation,
  patchGrade,
  patchOption,
  patchOptionLevel,
  addOption,
  removeOption,
}: {
  stepId: StepId;
  label: string;
  station: StationRule;
  expanded: boolean;
  onToggle: () => void;
  patchStation: (stepId: string, partial: Partial<StationRule>) => void;
  patchGrade: (stepId: string, field: "setup" | "run" | "area", level: DifficultyId, price: number) => void;
  patchOption: (stepId: string, id: string, partial: Partial<RuleOption>) => void;
  patchOptionLevel: (stepId: string, id: string, field: "setupBy" | "runBy", level: DifficultyId, price: number) => void;
  addOption: (stepId: string) => void;
  removeOption: (stepId: string, id: string) => void;
}) {
  const basis = BASIS[stepId];
  const perUnit = station.runUnit === "unit";
  const stageKnown = !station.stage || CENTERS.some((center) => center.id === station.stage);
  const fixed = basis === "fixed";
  const pallet = basis === "pallet" || basis === "carton";
  const showArea = (basis === "run" || basis === "over") && !perUnit && (stepId === "lam" || stepId === "mount" || stepId === "varnish" || DIFFICULTIES.some((g) => station.area[g.id] > 0));
  const showSetup = !fixed && !pallet && station.hasSetup;
  const cols = ["4.5rem", ...(fixed ? ["1fr"] : []), ...(showSetup ? ["1fr"] : []), ...(fixed ? [] : ["1fr"]), ...(showArea ? ["1fr"] : [])].join("_");
  const grid = { gridTemplateColumns: cols.replace(/_/g, " ") };
  // בחירה בשורה: שם · הכנה · ריצה (· למ״ר בהצמדה) · ✕; הצמדה בטלפון — השם בשורה משלו
  // שורה אחת לכל בחירה: שם, ולכל רמה הכנה וריצה (בטלפון — גלילה לצד בתוך הרשימה)
  const optionCols = stepId === "mount" ? "grid-cols-[minmax(8rem,1fr)_repeat(7,5.5rem)_2.5rem]" : "grid-cols-[minmax(8rem,1fr)_repeat(6,5.5rem)_2.5rem]";
  return (
    <article className={`rounded-xl border bg-card ${expanded ? "border-action/60 shadow-sm" : "border-line"}`} aria-label={label}>
      <button type="button" aria-expanded={expanded} className="flex w-full items-center gap-3 px-3 py-2.5 text-start" onClick={onToggle}>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-title">{label}</span>
          <span className="block truncate text-xs text-muted">{stationSummary(stepId, station)}</span>
        </span>
        {!stageKnown ? <span className="shrink-0 text-xs font-semibold text-hold-ink">תחנה לא פעילה</span> : null}
        <span aria-hidden="true" className={`shrink-0 text-muted transition-transform ${expanded ? "rotate-180" : ""}`}>
          ▾
        </span>
      </button>
      {expanded ? (
        <div className="border-t border-line px-3 pb-3 pt-2">
          <p className="text-sm text-muted">{BASIS_NOTE[basis] ?? ""}</p>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className={`flex items-center gap-2 text-sm ${stageKnown ? "" : "font-semibold text-hold-ink"}`}>
              תחנה בייצור
              <select aria-label={`תחנה בייצור ל${label}`} className="h-10 rounded-lg border border-line bg-card px-2" value={station.stage} onChange={(e) => patchStation(stepId, { stage: e.target.value })}>
                <option value="">עלות בלבד — לא במסלול</option>
                {CENTERS.map((center) => (
                  <option key={center.id} value={center.id}>
                    {center.name}
                  </option>
                ))}
                {!stageKnown ? <option value={station.stage}>{`${centerName(station.stage)} — לא פעילה במפעל`}</option> : null}
              </select>
            </label>
            {basis === "over" || basis === "run" ? (
              <>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-5" checked={station.hasSetup} onChange={(e) => patchStation(stepId, { hasSetup: e.target.checked })} />
                  יש הכנה
                </label>
                <label className="text-sm">
                  יחידת ריצה
                  <select className="mr-2 h-10 rounded-lg border border-line bg-card px-3" value={station.runUnit} onChange={(e) => patchStation(stepId, { runUnit: e.target.value === "unit" ? "unit" : "sheet" })}>
                    <option value="sheet">גיליון</option>
                    <option value="unit">יחידה, אחרי פירוק ושטאנץ</option>
                  </select>
                </label>
                <label className="text-sm">
                  כלולים בהכנה ({perUnit ? "יחידות" : "גיליונות"})
                  <input inputMode="numeric" className="mr-2 h-10 w-28 rounded-lg border border-line bg-card px-2" value={station.included} onChange={(e) => patchStation(stepId, { included: Math.round(moneyInput(e.target.value)) })} />
                </label>
              </>
            ) : null}
          </div>
          {basis === "carton" ? <p className="mt-2 text-sm text-muted">רגילה לקרטון רגיל; קשה לקרטון גדול — בוחרים בהצעה. יח׳ בקרטון מאריזת המאסטר, או שהמשתמש רושם.</p> : null}
          {basis === "carton" && station.each > 0 ? (
            <label className="mt-3 block max-w-xs text-sm">
              מחיר אחד לקרטון (נשמר במחירון הקודם; 0 = לפי רמה)
              <DecimalInput className={`mt-1 ${FIELD}`} value={station.each} onValue={(n) => patchStation(stepId, { each: money(n) })} />
            </label>
          ) : null}
          {stepId === "plates" ? (
            <label className="mt-3 block max-w-xs text-sm">
              מחיר לפלטה (אם מולא — במקום הסכום הקבוע, לפי מספר הצבעים)
              <DecimalInput className={`mt-1 ${FIELD}`} value={station.each} onValue={(n) => patchStation(stepId, { each: money(n) })} />
            </label>
          ) : null}
          <div className="mt-3 grid gap-2">
            <div className="grid gap-2 text-xs text-muted" style={grid}>
              <span>דרגה</span>
              {fixed ? <span>סכום קבוע</span> : null}
              {showSetup ? <span>הכנה</span> : null}
              {fixed ? null : <span>{basis === "carton" ? "לקרטון" : pallet ? "למשטח" : `ריצה ${perUnit ? "ליחידה" : "לגיליון"}`}</span>}
              {showArea ? <span>למ״ר של גיליון</span> : null}
            </div>
            {DIFFICULTIES.map((level) => (
              <div key={level.id} className="grid gap-2" style={grid}>
                <span className="flex items-center text-sm font-semibold">{level.name}</span>
                {fixed || showSetup ? (
                  <DecimalInput aria-label={`${fixed ? "סכום" : "הכנה"} ${level.name}`} className={FIELD} value={station.setup[level.id]} onValue={(n) => patchGrade(stepId, "setup", level.id, money(n))} />
                ) : null}
                {fixed ? null : <DecimalInput aria-label={`ריצה ${level.name}`} className={FIELD} value={station.run[level.id]} onValue={(n) => patchGrade(stepId, "run", level.id, money(n))} />}
                {showArea ? (
                  <DecimalInput aria-label={`למ״ר ${level.name}`} className={FIELD} value={station.area[level.id]} onValue={(n) => patchGrade(stepId, "area", level.id, money(n))} />
                ) : null}
              </div>
            ))}
          </div>
          {basis === "over" || basis === "run" ? (
            <div className="mt-4 rounded-lg bg-paper p-2.5">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold">בחירות</p>
                <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => addOption(stepId)}>
                  הוספת בחירה
                </button>
              </div>
              {station.options.length === 0 ? (
                <p className="mt-1 text-sm text-muted">בלי רשימה. בהצעה נשארת דרגת הקושי.</p>
              ) : (
                <div className="mt-2 overflow-x-auto">
                <ul className="grid min-w-max gap-2">
                  {/* כותרות העמודות — גם בטלפון, שיהיה ברור מה כל מספר: לכל רמה הכנה וריצה */}
                  <li aria-hidden="true" className={`grid gap-2 text-xs text-muted ${optionCols}`}>
                    <span>בחירה</span>
                    {DIFFICULTIES.map((level) => (
                      <span key={level.id} className="col-span-2 text-center font-semibold text-ink">
                        {level.name}
                      </span>
                    ))}
                    {stepId === "mount" ? <span /> : null}
                    <span />
                  </li>
                  <li aria-hidden="true" className={`grid gap-2 text-xs text-muted ${optionCols}`}>
                    <span />
                    {DIFFICULTIES.map((level) => (
                      <Fragment key={level.id}>
                        <span>הכנה</span>
                        <span>{perUnit ? "ליחידה" : "לגיליון"}</span>
                      </Fragment>
                    ))}
                    {stepId === "mount" ? <span>למ״ר</span> : null}
                    <span />
                  </li>
                  {station.options.map((option) => (
                    <li key={option.id} className={`grid items-center gap-2 ${optionCols}`}>
                      <input value={option.name} placeholder="שם הבחירה" aria-label="שם הבחירה" className={FIELD} onChange={(e) => patchOption(stepId, option.id, { name: e.target.value })} />
                      {DIFFICULTIES.map((level) => (
                        <Fragment key={level.id}>
                          <DecimalInput aria-label={`${option.name || "בחירה"}: הכנה ${level.name}`} placeholder="הכנה" value={option.setupBy?.[level.id] ?? option.setup} className={FIELD} onValue={(n) => patchOptionLevel(stepId, option.id, "setupBy", level.id, money(n))} />
                          <DecimalInput aria-label={`${option.name || "בחירה"}: ${perUnit ? "ריצה ליחידה" : "ריצה לגיליון"} ${level.name}`} placeholder={perUnit ? "ליחידה" : "לגיליון"} value={option.runBy?.[level.id] ?? option.run} className={FIELD} onValue={(n) => patchOptionLevel(stepId, option.id, "runBy", level.id, money(n))} />
                        </Fragment>
                      ))}
                      {stepId === "mount" ? <DecimalInput aria-label="תעריף למ״ר" placeholder="למ״ר" value={option.area} className={FIELD} onValue={(n) => patchOption(stepId, option.id, { area: money(n) })} /> : null}
                      <button type="button" aria-label={`מחיקת ${option.name || "הבחירה"}`} title="מחיקה" className="grid size-10 place-items-center rounded-lg text-muted hover:bg-hold hover:text-hold-ink" onClick={() => removeOption(stepId, option.id)}>
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
                </div>
              )}
              {station.options.length > 0 ? <p className="mt-1 text-xs text-muted">בחירה מהרשימה: המחיר שלה ברמת הקושי של העבודה — גם כשהרמה שונתה ידנית בהצעה. 0 בהכנה או בריצה = המחיר של התחנה באותה רמה.</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
