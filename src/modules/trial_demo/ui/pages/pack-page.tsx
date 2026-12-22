import { Link, getRouteApi } from "@tanstack/react-router";
import { Camera, ImagePlus, LayoutGrid, Loader2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Note } from "@/components/mes-ui";
import { count, ExampleMill, money, SheetSize, useTrial } from "@/modules/trial_demo/ui/trial-ui";
import { PdfButton, TrialQuoteSheet, trialDocText } from "@/modules/trial_demo/ui/trial-docs";
import { saveTrialQuote, trialAtlas, trialPackBox, trialPackPhoto, type TrialAtlasStyle } from "@/lib/mes/api";
import { applyLayout, GLUE_TYPES, PAPERS, STEPS, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { shrinkPhoto } from "@/lib/mes/read-file";
import { finishChoices, floorQuote, openingQuote, packLayoutOn, packName, pickFinish, pickMachine, priceTrial, sheetOfSize, SHEETS, stepOnFloor, TRIAL_MAX_TIERS, TRIAL_STEPS, TRIAL_TIERS, TRIAL_UPS, type TrialPack } from "@/modules/trial_demo/rules/trial";
import { AtlasPicker, ChoiceSheet, QtySheet, SheetOptions } from "@/components/pack-choices";
import { DIE_CSS } from "@/lib/mes/rules/pack";
import { AGENT_QTY_PRESETS } from "@/lib/mes/rules/agent";
import { GLUE_EN, PAPER_EN, STEP_EN, type TrialText } from "@/modules/trial_demo/rules/trial-text";

const routeApi = getRouteApi("/trial/pack");

/**
 * "Price a pack": צילום של מארז → זיהוי הקופסה של GOLD-NEST וסידור על הגיליון של המכונה (api/trial.ts trialPackPhoto) →
 * דוגמה על המכונה של הקונה (גם כשלא זוהתה קופסה). המספר: calcQuote עם המחירון של המפעל, רק על התחנות שיש לו ברצפה,
 * מחיר מכירה מהמרווח; מעל כל מספר — "Example mill. Not your price.". המסך המהיר: יחידות במבלט, כמויות, מבלט חדש;
 * השאר תחת "עוד". נשמר כהצעה. לא פותח הזמנה. ?quote=<id> — הצעה שנשמרה, נפתחת מהבית כמו שנשמרה (בעלים 24.10, סעיף 4).
 */

/** pack — מה שזוהה בצילום, עם הסידור האמיתי על הגיליון של כל מכונה דלוקה (null — הדוגמה) */
type Opened = { input: QuoteInput; fileId: string; note: string; error: string; svg: string; pack: TrialPack | null };

export function TrialPack() {
  const { state, t, lang } = useTrial();
  const { quote: fromHome } = routeApi.useSearch();
  const [opened, setOpened] = useState<Opened | null>(() => {
    const q = fromHome ? state.quotes.find((x) => x.id === fromHome) : undefined;
    return q ? { input: q.input, fileId: q.fileId, note: t.savedQuoteNote(q.quoteNo), error: "", svg: "", pack: null } : null;
  });
  if (!opened) {
    return (
      <>
        <Head t={t} />
        <PackPick
          onDone={(r) => {
            const pack = r.pack ?? undefined;
            const input = openingQuote(pickMachine(state.machines), pack ? { customer: "", orderNo: "", lines: [], pack } : null, {
              customer: t.exampleCustomer,
              description: t.examplePack,
              pack: pack ? packName(pack, lang) : undefined,
            });
            const note = pack ? (r.source === "atlas" ? t.atlasNote(packName(pack, lang)) : t.packRead(packName(pack, lang))) : r.fileId ? t.packNotRead : t.fromExample;
            setOpened({ input, fileId: pack ? r.fileId : "", note, error: pack || r.fileId ? "" : r.error, svg: r.svg, pack: pack ?? null });
          }}
        />
      </>
    );
  }
  return <PackQuote opened={opened} onAnother={() => setOpened(null)} />;
}

function Head({ t }: { t: TrialText }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-extrabold text-title">{t.packTitle}</h1>
      <Link to="/trial" className="text-sm font-semibold text-action-ink">
        {t.back}
      </Link>
    </div>
  );
}

/** source "atlas" — נבחר מהאטלס (בלי צילום, בלי קריאה) */
type PickResult = { fileId: string; pack: TrialPack | null; svg: string; error: string; source?: "atlas" };

/**
 * הצילום: "Photograph a pack" (בטלפון — המצלמה), "Upload a photo", או "Use a sample pack". כל צילום הוא קריאה אחת מתוך 8;
 * כשלא זוהתה קופסה — הדוגמה נפתחת בכל זאת.
 */
function PackPick({ onDone }: { onDone: (r: PickResult) => void }) {
  const { state, t, patch, reload } = useTrial();
  const [busy, setBusy] = useState(false);
  const left = Math.max(0, state.readings.limit - state.readings.used);
  // נעול, או שהמייל עוד לא אושר — אין קריאה (השרת דוחה גם הוא); הדוגמה פתוחה תמיד
  const closed = state.locked || !state.emailVerified || left <= 0;
  // האטלס — כמו בדף הסוכן: סוג מצלמית ומידות → אותו קו סכין וסידור; בלי AI ובלי קריאה
  const [atlas, setAtlas] = useState<TrialAtlasStyle[] | null>(null);
  const [atlasOpen, setAtlasOpen] = useState(false);
  const [picked, setPicked] = useState<TrialAtlasStyle | null>(null);
  const [dims, setDims] = useState<Record<string, string>>({});
  const [atlasError, setAtlasError] = useState("");

  async function openAtlas() {
    setAtlasError("");
    if (!atlas) {
      const res = await trialAtlas();
      if (!res.ok) return setAtlasError(res.error);
      setAtlas(res.data);
    }
    setAtlasOpen(true);
  }

  async function priceAtlas() {
    if (!picked) return;
    setBusy(true);
    setAtlasError("");
    const n = (key: string) => Number((dims[key] ?? "").replace(",", ".")) || 0;
    const res = await trialPackBox({ data: { style: picked.id, L: n("L"), W: n("W"), D: n("D"), machineId: pickMachine(state.machines).id } }).catch(() => null);
    setBusy(false);
    if (!res) return setAtlasError(t.tryAgain);
    if (!res.ok) return setAtlasError(res.error);
    onDone({ fileId: "", pack: res.data.pack, svg: res.data.svg, error: "", source: "atlas" });
  }
  const sized = picked ? picked.params.every((p) => Number((dims[p.key] ?? "").replace(",", ".")) > 0) : false;

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) return onDone({ fileId: "", pack: null, svg: "", error: t.packNoPhoto });
    if (file.size > 15_000_000) return onDone({ fileId: "", pack: null, svg: "", error: t.tooBig });
    setBusy(true);
    try {
      const prepared = await shrinkPhoto(file);
      const res = await trialPackPhoto({ data: { images: [{ type: prepared.mime, data: prepared.data }], machineId: pickMachine(state.machines).id } });
      if (!res.ok) return onDone({ fileId: "", pack: null, svg: "", error: res.error });
      patch({ readings: { used: res.data.used, limit: res.data.limit } });
      onDone({ fileId: res.data.fileId, pack: res.data.pack, svg: res.data.svg, error: res.data.error });
    } catch {
      onDone({ fileId: "", pack: null, svg: "", error: t.tryAgain });
    } finally {
      setBusy(false);
      void reload();
    }
  }

  const pickLabel = (icon: ReactNode, text: string, camera: boolean) => (
    <label className={`inline-flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-lg px-4 font-semibold ${camera ? "bg-action text-title hover:bg-action-deep" : "border border-line bg-card text-title hover:bg-paper"} ${closed ? "pointer-events-none opacity-50" : ""}`}>
      {icon}
      {text}
      <input
        type="file"
        accept="image/*"
        {...(camera ? { capture: "environment" as const } : {})}
        className="sr-only"
        disabled={closed}
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </label>
  );

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4">
      <p className="text-sm leading-relaxed">{t.packPick}</p>
      {busy ? (
        <div className="flex items-center gap-3" role="status">
          <Loader2 className="size-5 animate-spin text-action-ink" aria-hidden />
          <span className="font-semibold">{t.readingPack}</span>
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {pickLabel(<Camera className="size-5" aria-hidden />, t.photoPack, true)}
          {pickLabel(<ImagePlus className="size-5" aria-hidden />, t.uploadPhoto, false)}
          <button type="button" disabled={state.locked} className="inline-flex min-h-14 items-center justify-center gap-2 rounded-lg border border-line bg-card px-4 font-semibold text-title hover:bg-paper disabled:opacity-50" onClick={() => void openAtlas()}>
            <LayoutGrid className="size-5" aria-hidden />
            {t.fromAtlas}
          </button>
          <button type="button" className="min-h-14 rounded-lg px-4 text-sm font-semibold text-action-ink hover:underline" onClick={() => onDone({ fileId: "", pack: null, svg: "", error: "" })}>
            {t.samplePack}
          </button>
        </div>
      )}
      {picked && !busy ? (
        <div className="die grid gap-3 rounded-lg border border-action/50 bg-action-tint p-3" role="group" aria-label={t.fromAtlas}>
          <style>{DIE_CSS}</style>
          <div className="flex items-center gap-3">
            <span className="thumb grid size-20 shrink-0 place-items-center overflow-hidden rounded-lg bg-card p-1" dangerouslySetInnerHTML={{ __html: picked.svg }} />
            <div className="min-w-0 flex-1">
              <b className="block leading-tight text-title">{picked.name}</b>
              <button type="button" className="text-sm font-semibold text-action-ink underline" onClick={() => void openAtlas()}>
                {t.atlasChange}
              </button>
            </div>
          </div>
          <p className="text-xs font-semibold text-muted">{t.atlasSizesMm}</p>
          <div className="grid grid-cols-3 gap-2">
            {picked.params.map((p) => (
              <label key={p.key} className="grid min-w-0 gap-0.5 text-xs text-muted">
                {t.dim[p.key] ?? p.key}
                <input
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={t.dim[p.key] ?? p.key}
                  placeholder={p.def != null ? String(p.def) : ""}
                  className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-base text-ink"
                  value={dims[p.key] ?? ""}
                  onChange={(e) => setDims((cur) => ({ ...cur, [p.key]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          <button type="button" disabled={!sized} className="min-h-12 rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep disabled:opacity-50" onClick={() => void priceAtlas()}>
            {t.atlasGo}
          </button>
        </div>
      ) : null}
      <Note text={atlasError} />
      <span className="text-sm text-muted">{state.locked ? t.readOnly : !state.emailVerified ? t.verifyFirst(state.email) : left <= 0 ? t.noReadings : t.readingsLeft(left, state.readings.limit)}</span>
      {atlasOpen && atlas ? (
        <AtlasPicker
          text={{ title: t.fromAtlas, hint: t.atlasHint, close: t.close }}
          styles={atlas.map((s) => ({ id: s.id, name: s.name, short: s.name, svg: s.svg }))}
          onClose={() => setAtlasOpen(false)}
          onPick={(id) => {
            setPicked(atlas.find((s) => s.id === id) ?? null);
            setDims({});
            setAtlasOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

const input = "h-11 w-full min-w-0 rounded-lg border border-line bg-card px-3 text-ink outline-none focus:ring-2 focus:ring-action disabled:opacity-60";
const GSMS = [230, 250, 280, 300, 350, 400, 450];

function Chip({ on, label, disabled, onClick }: { on: boolean; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick} className={`min-h-11 rounded-full px-4 text-sm font-semibold tabular-nums disabled:opacity-60 ${on ? "bg-header text-card" : "border border-line bg-card text-title"}`}>
      {label}
    </button>
  );
}

function PackQuote({ opened, onAnother }: { opened: Opened; onAnother: () => void }) {
  const { state, t, lang, reload } = useTrial();
  const machines = state.machines.filter((m) => m.on);
  const [form, setForm] = useState<QuoteInput>(opened.input);
  // חלון בחירה — כמו בדף הסוכן: גימור (הבחירות שלו מהמחירון) או הכמויות
  const [choose, setChoose] = useState<{ kind: "finish"; id: StepId } | { kind: "qty" } | null>(null);
  const [machineId, setMachineId] = useState(opened.input.machines.print || machines[0]?.id || "m1");
  const [saved, setSaved] = useState("");
  // מספר ההצעה שנשמרה — ממנו מכתב ההצעה להורדה (PDF, בשפת הקונה)
  const [quoteNo, setQuoteNo] = useState("");
  const [error, setError] = useState(opened.error);
  const [busy, setBusy] = useState(false);
  const closed = state.locked;
  // רק התחנות שיש לו ברצפה; מה שנבחר / נראה ואין לו תחנה — "Seen on the pack. Not on your floor."
  const floor = useMemo(() => floorQuote(form, state.stations), [form, state.stations]);
  const priced = useMemo(() => priceTrial(floor.input, state.book), [floor.input, state.book]);
  const first = priced.calc.tiers[0];
  const set = <K extends keyof QuoteInput>(key: K, value: QuoteInput[K]) => {
    setForm((cur) => ({ ...cur, [key]: value }));
    setSaved("");
  };
  const label = (id: string, he: string) => (lang === "he" ? he : (STEP_EN[id] ?? he));
  const stepLabel = (id: StepId) => label(id, STEPS.find((s) => s.id === id)?.label ?? id);
  const paperName = (id: string) => {
    const p = PAPERS.find((x) => x.id === id);
    return p ? (lang === "he" ? p.name : (PAPER_EN[p.id] ?? p.name)) : id;
  };

  function applyTiers(list: number[]) {
    const clean = [...new Set(list.filter((n) => n > 0))].sort((a, b) => a - b).slice(0, TRIAL_MAX_TIERS);
    setForm((cur) => ({ ...cur, tiers: clean, qty: clean[0] ?? 0 }));
    setSaved("");
  }
  /** גימור: עם בחירה מהחלון, או בלי (null) */
  function finish(id: StepId, choice: string | null) {
    setForm((cur) => pickFinish(cur, id, choice));
    setSaved("");
  }
  const choiceName = (id: StepId) => (form.steps[id] && form.picks[id] ? finishChoices(state.book, id, lang).find((c) => c.id === form.picks[id])?.name : undefined);
  const finishLabel = (id: StepId) => [stepLabel(id), choiceName(id)].filter(Boolean).join(" · ");
  function toggleTier(qty: number) {
    const on = form.tiers.includes(qty);
    const list = on ? form.tiers.filter((n) => n !== qty) : [...form.tiers, qty].sort((a, b) => a - b);
    if (list.length) applyTiers(list);
  }
  const atMax = form.tiers.length >= TRIAL_MAX_TIERS;

  function changeMachine(id: string) {
    const machine = machines.find((m) => m.id === id);
    if (!machine) return;
    setMachineId(id);
    const layout = packLayoutOn(opened.pack, machine.sheet);
    setForm((cur) => {
      const next = { ...cur, sheetW: SHEETS[machine.sheet].w, sheetL: SHEETS[machine.sheet].l, machines: { ...cur.machines, print: machine.id } };
      // הסידור האמיתי של המארז על הגיליון של המכונה הזו (כמו בדף הסוכן) — יחידות במבלט, רמת השטאנץ, מבלט חדש
      if (layout) return applyLayout(next, layout);
      // בלי סידור (הדוגמה): היחידות במבלט לפי היחס בין השטחים — הערכה, הקונה מתקן בלחיצה
      const before = sheetOfSize(cur.sheetW, cur.sheetL);
      const area = (s: { w: number; l: number }) => s.w * s.l;
      const ups = before && before !== machine.sheet ? Math.max(1, Math.round((cur.ups * area(SHEETS[machine.sheet])) / area(SHEETS[before]))) : cur.ups;
      return { ...next, ups, layout: null };
    });
    setSaved("");
  }

  async function save() {
    setBusy(true);
    setError("");
    const res = await saveTrialQuote({ data: { input: form, fileId: opened.fileId, machineId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setSaved(t.savedQuote(res.data.quoteNo));
    setQuoteNo(res.data.quoteNo);
    void reload();
  }

  const machine = machines.find((m) => m.id === machineId) ?? machines[0];
  const layoutUps = machine ? (packLayoutOn(opened.pack, machine.sheet)?.ups ?? 0) : 0;
  const upsChoices = [...new Set([layoutUps, ...TRIAL_UPS, form.ups].filter((n) => n > 0))].sort((a, b) => a - b);
  const finishes = TRIAL_STEPS.filter((id) => stepOnFloor(id, state.stations));

  return (
    <>
      <Head t={t} />
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line border-s-4 border-s-action bg-card px-3 py-2 text-sm" role="status">
        <span>{opened.note}</span>
        <button type="button" className="font-semibold text-action-ink" onClick={onAnother}>
          {t.replacePhoto}
        </button>
      </div>
      <Note text={error} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,24rem)_1fr] lg:items-start">
        <section className="grid min-w-0 gap-4 rounded-xl border border-line bg-card p-4" aria-label={t.packTitle}>
          {opened.svg ? (
            <div className="grid gap-1">
              {/* קו הסכין שנבנה מהצילום — הציור כולו בתוך המסגרת */}
              <div className="h-40 w-full rounded-lg bg-paper p-2 [&_svg]:h-full [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: opened.svg }} />
              <p className="truncate text-sm font-semibold text-title">{form.description}</p>
            </div>
          ) : null}
          {machines.length > 1 ? (
            <Field label={t.machine}>
              <select className={input} value={machineId} disabled={closed} onChange={(e) => changeMachine(e.target.value)}>
                {machines.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || t.machineN(state.machines.indexOf(m) + 1)} · {t[m.sheet]}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <div role="group" aria-label={t.ups} className="grid gap-2">
            <p className="text-sm font-semibold text-title">
              {t.assuming(form.ups)}
              {layoutUps > 0 && form.ups === layoutUps ? <span className="font-normal text-muted"> · {t.upsFromLayout}</span> : null}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {upsChoices.map((n) => (
                <Chip key={n} on={form.ups === n} label={String(n)} disabled={closed} onClick={() => set("ups", n)} />
              ))}
            </div>
            <span className="text-xs text-muted">
              {machine ? `${machine.name || t.machineN(state.machines.indexOf(machine) + 1)} · ` : ""}
              <SheetSize sheet={sheetOfSize(form.sheetW, form.sheetL) ?? "full"} t={t} />
            </span>
          </div>
          <div role="group" aria-label={t.quantities} className="grid gap-2">
            <p className="text-sm font-semibold text-title">{t.quantities}</p>
            <div className="flex flex-wrap gap-1.5">
              {[...new Set([...TRIAL_TIERS, ...form.tiers])].sort((a, b) => a - b).map((n) => (
                <Chip key={n} on={form.tiers.includes(n)} label={count(n, lang)} disabled={closed || (!form.tiers.includes(n) && atMax)} onClick={() => toggleTier(n)} />
              ))}
              <button type="button" disabled={closed} onClick={() => setChoose({ kind: "qty" })} className="min-h-11 rounded-full px-3 text-sm font-semibold text-action-ink hover:underline disabled:opacity-60">
                {t.otherQtys}
              </button>
            </div>
          </div>
          <div role="group" aria-label={t.finishes} className="grid gap-2">
            <p className="text-sm font-semibold text-title">{t.finishes}</p>
            <div className="flex flex-wrap gap-1.5">
              {finishes.map((id) => {
                const on = Boolean(form.steps[id]);
                const choices = finishChoices(state.book, id, lang);
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={on}
                    disabled={closed}
                    onClick={() => (choices.length > 1 ? setChoose({ kind: "finish", id }) : finish(id, on ? null : (choices[0]?.id ?? "")))}
                    className={`min-h-10 rounded-full px-3 text-sm font-semibold ${on ? "bg-header text-card" : "border border-line bg-card text-muted"}`}
                  >
                    {finishLabel(id)}
                  </button>
                );
              })}
            </div>
          </div>
          {/* מבלט חדש — רק כשיש שטאנץ ברצפה (בעלים 24.10, סעיף 6: בלי שטאנץ אין כפתור) */}
          {stepOnFloor("die", state.stations) ? (
            <button
              type="button"
              aria-pressed={Boolean(form.newDie)}
              disabled={closed}
              onClick={() => set("newDie", !form.newDie)}
              className={`min-h-11 rounded-lg px-3 text-start text-sm font-semibold disabled:opacity-60 ${form.newDie ? "bg-header text-card" : "border border-line bg-card text-title"}`}
            >
              {form.newDie ? t.newDieOn : t.newDieOff}
            </button>
          ) : null}
          <p className="text-xs text-muted">{t.exampleStock(paperName(form.paperId), form.gsm)}</p>
          <details className="group rounded-lg border border-line">
            <summary className="min-h-11 cursor-pointer px-3 py-2.5 text-sm font-semibold text-action-ink">{t.more}</summary>
            <div className="grid gap-3 border-t border-line p-3">
              <Field label={t.customer}>
                <input className={input} value={form.customer} disabled={closed} onChange={(e) => set("customer", e.target.value)} />
              </Field>
              <Field label={t.description}>
                <input className={input} value={form.description} disabled={closed} onChange={(e) => set("description", e.target.value)} />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label={t.ups}>
                  <input className={input} inputMode="numeric" dir="ltr" value={form.ups || ""} disabled={closed} onChange={(e) => set("ups", Math.max(1, Number(e.target.value.replace(/[^\d]/g, "")) || 1))} />
                </Field>
                <Field label={t.colors}>
                  <select className={input} value={form.colors} disabled={closed} onChange={(e) => set("colors", Number(e.target.value))}>
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-[1fr_7rem] gap-2">
                <Field label={t.boardType}>
                  <select className={input} value={form.paperId} disabled={closed} onChange={(e) => set("paperId", e.target.value)}>
                    {PAPERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {paperName(p.id)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t.gsm}>
                  <select className={input} value={form.gsm} disabled={closed} onChange={(e) => set("gsm", Number(e.target.value))}>
                    {GSMS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              {floor.input.steps.glue ? (
                <Field label={t.glueType}>
                  <select className={input} value={form.glueType} disabled={closed} onChange={(e) => set("glueType", e.target.value)}>
                    {GLUE_TYPES.map((g) => (
                      <option key={g.id} value={g.id}>
                        {lang === "he" ? g.name : (GLUE_EN[g.id] ?? g.name)}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
              <Field label={t.margin}>
                <input className={input} inputMode="numeric" dir="ltr" value={String(form.marginPct)} disabled={closed} onChange={(e) => set("marginPct", Math.min(300, Number(e.target.value.replace(/[^\d]/g, "")) || 0))} />
              </Field>
            </div>
          </details>
        </section>
        <section className="grid min-w-0 gap-4" aria-label={t.priceTotal}>
          {priced.calc.tiers.length ? (
            <div className="grid gap-3 sm:grid-cols-3">
              {priced.calc.tiers.map((tier) => (
                <div key={tier.qty} className="grid gap-1 rounded-xl border border-line bg-card p-4">
                  <p className="text-sm font-semibold text-muted">{count(tier.qty, lang)}</p>
                  <ExampleMill t={t} />
                  <p className="text-2xl font-extrabold tabular-nums text-title">
                    {money(tier.sale, lang, 3)} <span className="text-sm font-semibold text-muted">{t.unitPrice}</span>
                  </p>
                  <ExampleMill t={t} />
                  <p className="tabular-nums">
                    {t.total} {money(tier.saleTotal, lang)}
                  </p>
                  <p className="text-xs text-muted">
                    {count(tier.sheets, lang)} {t.sheets}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <Note text={t.needQty} />
          )}
          {/* שורה אחת למה המספר כזה: נייר, המכונה, ורק התחנות שדלוקות (בעלים 24.10) */}
          <p className="text-sm text-title" role="note">
            {t.whyLine(
              `${paperName(form.paperId)} ${form.gsm} ${lang === "he" ? "גר׳" : "g/m²"}`,
              `${machine ? machine.name || t.machineN(state.machines.indexOf(machine) + 1) : ""} ${SHEETS[sheetOfSize(form.sheetW, form.sheetL) ?? "full"].mm} ${t.mm}`,
              STEPS.filter((s) => floor.input.steps[s.id] && s.id !== "plates" && s.id !== "dieTool")
                .map((s) => stepLabel(s.id))
                .join(", "),
            )}
          </p>
          {first ? (
            <div className="min-w-0 rounded-xl border border-line bg-card p-4">
              <h2 className="text-sm font-bold text-title">{t.breakdown(count(first.qty, lang))}</h2>
              <ExampleMill t={t} />
              <table className="mt-2 w-full text-sm">
                <tbody>
                  {first.lines
                    .filter((line) => line.amount > 0 || line.missing)
                    .map((line) => (
                      <tr key={line.id} className="border-b border-line last:border-0">
                        <td className="py-1.5">{label(line.id, line.label)}</td>
                        <td className="py-1.5 text-end tabular-nums">{line.missing ? "—" : money(line.amount, lang)}</td>
                      </tr>
                    ))}
                  {floor.off.map((id) => (
                    <tr key={`off-${id}`} className="border-b border-line text-muted last:border-0">
                      <td className="py-1.5">{stepLabel(id)}</td>
                      <td className="py-1.5 text-end text-xs">{t.seenNotOnFloor}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-line font-semibold">
                    <td className="py-1.5">{t.costTotal}</td>
                    <td className="py-1.5 text-end tabular-nums">{money(first.cost, lang)}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5">{t.marginLine(form.marginPct)}</td>
                    <td className="py-1.5 text-end tabular-nums">{money(Math.max(0, first.saleTotal - first.cost), lang)}</td>
                  </tr>
                  <tr className="font-bold text-title">
                    <td className="py-1.5">{t.priceTotal}</td>
                    <td className="py-1.5 text-end tabular-nums">{money(first.saleTotal, lang)}</td>
                  </tr>
                </tbody>
              </table>
              {priced.calc.missing.length ? (
                <p className="mt-2 text-xs text-risk-ink">
                  {t.missing} {priced.calc.missing.join(" · ")}
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy || closed || !priced.calc.tiers.length} onClick={() => void save()} className="min-h-12 rounded-lg bg-action px-5 font-semibold text-title hover:bg-action-deep disabled:opacity-50">
              {busy ? t.wait : t.saveQuote}
            </button>
            {saved ? (
              <span className="font-semibold text-run-ink" role="status">
                {saved}
              </span>
            ) : null}
            {saved && quoteNo ? (
              <PdfButton
                label={trialDocText(lang).downloadQuote}
                making={trialDocText(lang).making}
                fileName={`${lang === "he" ? "הצעה" : "Quote"} ${quoteNo.replace(/\//g, "-")}.pdf`}
                selector=".trial-doc"
                render={() => (
                  <TrialQuoteSheet
                    lang={lang}
                    plant={state.plantName}
                    doc={{
                      quoteNo,
                      date: new Date().toISOString(),
                      customer: form.customer,
                      description: form.description,
                      spec: [
                        paperName(form.paperId),
                        `${form.gsm} ${lang === "he" ? "גר׳" : "g/m²"}`,
                        `${form.colors} ${lang === "he" ? "צבעים" : "colors"}`,
                        `${form.ups} ${lang === "he" ? "בגיליון" : "up"}`,
                        ...TRIAL_STEPS.filter((id) => floor.input.steps[id]).map(finishLabel),
                        ...(floor.input.newDie && floor.input.steps.die ? [stepLabel("dieTool")] : []),
                      ],
                      tiers: priced.calc.tiers.map((tier) => ({ qty: tier.qty, unit: tier.sale, total: tier.saleTotal })),
                    }}
                  />
                )}
              />
            ) : null}
          </div>
        </section>
      </div>
      {choose?.kind === "qty" ? (
        <QtySheet
          text={{ title: t.quantities, hint: t.qtyHint, suggested: t.qtySuggested, other: t.qtyOther, add: t.qtyAdd, done: t.qtyDone, close: t.close }}
          presets={AGENT_QTY_PRESETS}
          tiers={form.tiers}
          max={TRIAL_MAX_TIERS}
          format={(n) => count(n, lang)}
          onChange={applyTiers}
          onClose={() => setChoose(null)}
        />
      ) : null}
      {choose?.kind === "finish" ? (
        <ChoiceSheet title={stepLabel(choose.id)} onClose={() => setChoose(null)} closeLabel={t.close}>
          <SheetOptions
            label={t.finishType(stepLabel(choose.id))}
            options={finishChoices(state.book, choose.id, lang)}
            value={form.steps[choose.id] ? (form.picks[choose.id] ?? "") : ""}
            onPick={(v) => {
              finish(choose.id, v);
              setChoose(null);
            }}
          />
          {form.steps[choose.id] ? (
            <button
              type="button"
              className="mt-3 h-12 w-full rounded-2xl border-[1.5px] border-[#ddd] bg-white text-[16px]"
              onClick={() => {
                finish(choose.id, null);
                setChoose(null);
              }}
            >
              {t.noFinish(stepLabel(choose.id))}
            </button>
          ) : null}
        </ChoiceSheet>
      ) : null}
    </>
  );
}

/** שדה אחד (label); group — כמה שדות או כפתורים, בלי label שיעביר לחיצה לראשון */
function Field({ label, group, children }: { label: string; group?: boolean; children: ReactNode }) {
  if (group) {
    return (
      <div role="group" aria-label={label} className="grid min-w-0 gap-1 text-sm">
        <span className="font-semibold text-title">{label}</span>
        {children}
      </div>
    );
  }
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      <span className="font-semibold text-title">{label}</span>
      {children}
    </label>
  );
}
