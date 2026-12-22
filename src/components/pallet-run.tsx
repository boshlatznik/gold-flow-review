/**
 * מדבקות לפי משטח במסך העובד (בעלים 6.11, הסקיצה: נתוני משטח · משטח חדש · משטח אחרון חלקי · עצירה · פחת).
 * כאן רק התצוגה והחלונות. מה שכל לחיצה עושה (מדבקות + משטח + שילוט, פחת, עצירה) — במסך התחנה.
 * החשבון: rules/pallet-run.ts.
 */
import { printerIn, printerOptionLabel, type StationPrinter } from "@/lib/mes/printer-api";
import { PackAskText } from "@/components/pack-ask-text";
import { Layers, Square, PencilRuler, Tags } from "lucide-react";
import { useState, type ReactNode } from "react";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { heNum } from "@/lib/mes/catalog";
import { lastQtyOk } from "@/lib/mes/rules/first-station";
import { labelRange, palletLabels, palletStep, shortfall, type PalletPlan } from "@/lib/mes/rules/pallet-run";
import { cartonsFor, cartonsSplit } from "@/lib/mes/rules/carton-count";
import type { PackAsk } from "@/lib/mes/api";
import type { BoxSticker } from "@/lib/mes/box-api";
import { BoxLabelSheet } from "@/components/box-label";
import { useT } from "@/lib/i18n";

const SCRAP_REASONS = ["נייר", "הדפסה", "צבע", "שטאנץ", "למינציה", "הדבקה", "אחר"] as const;
const digits = (v: string) => Number(v.replace(/\D/g, "")) || 0;

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t, dir } = useT();
  return (
    // מעל חלון השלט (z-50): "הכמות הסתיימה?" אחרי משטח אחרון לא מחכה שהשלט יצא מהמדפסת
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-4">
      <section className="max-h-[92vh] w-full max-w-xl overflow-auto rounded-md border border-line bg-card shadow-lg" dir={dir} role="dialog" aria-label={title}>
        <header className="flex items-center gap-2 border-b border-line px-3 py-3 text-title">
          <button type="button" aria-label={t("common.closeIcon")} className="grid size-9 place-items-center rounded-md text-xl text-muted hover:bg-paper hover:text-title" onClick={onClose}>
            ×
          </button>
          <h2 className="flex-1 text-center text-lg font-bold">{title}</h2>
          <span className="size-9" />
        </header>
        <div className="grid gap-3 p-4">{children}</div>
      </section>
    </div>
  );
}

/** "תווית לפי בקשת הלקוח": כפתור גדול בחלונות המדבקות, ומסומן כשיש תבנית ללקוח או לפריט */
export function CustomLabelButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { t } = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      className={`grid min-h-14 content-center justify-items-center gap-0.5 rounded-xl border-2 px-3 py-2 text-lg font-bold ${active ? "border-action bg-action/15 text-title" : "border-line bg-card text-title hover:border-action"}`}
    >
      <span className="flex items-center gap-2">
        <Tags className="size-5" aria-hidden />
        {t("cl.open")}
      </span>
      {active ? <span className="text-sm font-semibold">{t("cl.active")}</span> : null}
    </button>
  );
}

/**
 * תווית לפי בקשת הלקוח במשטח הבא (בעלים 6.11: "לפני אישור סופי העובד יראה תצוגה מקדימה של המדבקה"): המדבקה הראשונה של המשטח,
 * כמו שתודפס, ואישור. רק אחרי האישור נוצרות המדבקות, המשטח והשילוט.
 */
/** מה מדפיסים ואיפה בלחיצה על הכפתור הכהבעלים (בעלים 8.11): ברירת המחדל מדפסות התחנה */
export type PalletPrintChoice = { printLabels: boolean; labelPrinterId: string; printSign: boolean; signPrinterId: string };

export function LabelPreviewDialog(props: {
  /** תווית לפי בקשת הלקוח: התצוגה המקדימה. בלי — רק בחירת ההדפסה */
  sample: BoxSticker | null;
  sub: string;
  /** החלוקה לקרטונים כמו בשלט, ו"מתוך N" שעל התוויות */
  split?: string;
  busy: boolean;
  labelPrinters: StationPrinter[];
  signPrinters: StationPrinter[];
  defaultLabel: string;
  defaultSign: string;
  onGo: (choice: PalletPrintChoice) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [printLabels, setPrintLabels] = useState(true);
  const [printSign, setPrintSign] = useState(true);
  const [labelPrinterId, setLabelPrinterId] = useState(printerIn(props.labelPrinters, props.defaultLabel));
  const [signPrinterId, setSignPrinterId] = useState(printerIn(props.signPrinters, props.defaultSign));
  const missing = (printLabels && !labelPrinterId) || (printSign && !signPrinterId);
  const row = (label: string, on: boolean, setOn: (v: boolean) => void, value: string, setValue: (v: string) => void, list: StationPrinter[]) => (
    <div className="grid items-center gap-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
      <label className="flex min-h-12 cursor-pointer items-center gap-2 text-sm font-semibold">
        <input type="checkbox" className="size-5" checked={on} onChange={(e) => setOn(e.target.checked)} disabled={props.busy} />
        {label}
      </label>
      <select aria-label={label} className="h-12 w-full rounded-lg border border-line bg-card px-2 disabled:opacity-50" value={value} onChange={(e) => setValue(e.target.value)} disabled={props.busy || !on}>
        {list.length === 0 ? <option value="">{t("st.noPrinters")}</option> : null}
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {printerOptionLabel(p)}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <Dialog title={props.sample ? t("cl.confirmTitle") : t("pr.printTitle")} onClose={props.onClose}>
      <p className="text-base font-bold">{props.sub}</p>
      {props.split ? <p className="text-sm font-semibold">{props.split}</p> : null}
      {props.sample ? (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-paper p-2" translate="no">
            <div className="mx-auto w-fit shadow-sm">
              <BoxLabelSheet boxes={[props.sample]} />
            </div>
          </div>
          <p className="text-sm text-muted">{t("cl.confirmNote")}</p>
        </>
      ) : null}
      {row(t("pr.printLabels"), printLabels, setPrintLabels, labelPrinterId, setLabelPrinterId, props.labelPrinters)}
      {row(t("pr.printSign"), printSign, setPrintSign, signPrinterId, setSignPrinterId, props.signPrinters)}
      {!printLabels && !printSign ? <p className="text-sm font-semibold">{t("pr.noPrintNote")}</p> : null}
      <BarButton disabled={props.busy || missing} onClick={() => props.onGo({ printLabels, labelPrinterId, printSign, signPrinterId })}>
        {printLabels || printSign ? t("cl.confirmGo") : t("pr.confirmNoPrint")}
      </BarButton>
    </Dialog>
  );
}

/** הכפתור הגדול "משטח חדש · 2 מתוך 4", ההתקדמות, ושלושת הכפתורים שמתחתיו */
export function PalletRunBox(props: {
  plan: PalletPlan;
  here: number;
  out: { pallets: number; qty: number; labels: number };
  disabled: boolean;
  why: string;
  onNext: () => void;
  onLast: () => void;
  onStop: () => void;
  onEdit: () => void;
}) {
  const { t } = useT();
  const { plan, here, out } = props;
  const step = palletStep(plan, here, out.pallets);
  const range = labelRange(out.labels, step.qty, plan.perCarton);
  // אין יתרה למשטח מלא (בעלים 11.11): רק כפתור "משטח חלקי", גדול, בצבע מעט בהיר יותר
  const short = !step.empty && here < plan.perPallet;
  return (
    <section className="col-span-2 grid gap-2 rounded-xl border border-line bg-card p-3" aria-label={t("pr.run")}>
      <div className="flex justify-between text-sm font-bold">
        <span>{t("pr.progress", { out: heNum(out.pallets), total: heNum(Math.max(step.total, out.pallets)) })}</span>
        <span>{t("pr.hereNow", { qty: heNum(here) })}</span>
      </div>
      {step.total > 0 ? (
        <div className="flex gap-1" aria-hidden>
          {Array.from({ length: Math.min(step.total, 30) }, (_, i) => (
            <span key={i} className={`h-2.5 flex-1 rounded-full ${i < out.pallets ? "bg-action" : "bg-line"}`} />
          ))}
        </div>
      ) : null}
      {short ? (
        <button
          type="button"
          disabled={props.disabled}
          title={props.disabled ? props.why : undefined}
          onClick={props.onLast}
          className="grid min-h-24 content-center justify-items-center gap-1 rounded-xl bg-action/60 px-3 py-2 text-title hover:bg-action disabled:opacity-50"
        >
          <span className="flex items-center gap-2 text-2xl font-extrabold">
            <Layers className="size-6" aria-hidden />
            {t("pr.last")}
          </span>
          <span className="text-sm">{t("pr.lastDefault", { qty: heNum(here) })}</span>
          {props.disabled && props.why ? <span className="text-xs font-semibold">{props.why}</span> : null}
        </button>
      ) : (
      <button
        type="button"
        disabled={props.disabled || step.empty}
        title={props.disabled ? props.why : undefined}
        onClick={props.onNext}
        className="grid min-h-24 content-center justify-items-center gap-1 rounded-xl bg-action px-3 py-2 text-title hover:bg-action-deep disabled:opacity-50"
      >
        <span className="flex items-center gap-2 text-2xl font-extrabold">
          <Layers className="size-6" aria-hidden />
          {step.empty ? t("pr.nothingHere") : t("pr.next", { next: heNum(step.next), total: heNum(step.total) })}
        </span>
        {!step.empty ? <span className="text-sm">{t("pr.nextSub", { cartons: heNum(range.cartons), from: heNum(range.from), to: heNum(range.to), qty: heNum(step.qty) })}</span> : null}
        {props.disabled && props.why ? <span className="text-xs font-semibold">{props.why}</span> : null}
      </button>
      )}
      <div className={`grid gap-2 ${short ? "grid-cols-2" : "grid-cols-3"}`}>
        {short ? null : (
          <BarButton tone="ghost" disabled={props.disabled || step.empty} onClick={props.onLast}>
            {t("pr.last")}
          </BarButton>
        )}
        <BarButton tone="ghost" onClick={props.onStop}>
          <Square className="size-4" aria-hidden /> {t("pr.stop")}
        </BarButton>
        <BarButton tone="ghost" onClick={props.onEdit}>
          <PencilRuler className="size-4" aria-hidden /> {t("pr.edit")}
        </BarButton>
      </div>
    </section>
  );
}

/** נתוני המשטח: יח׳ בקרטון, קרטונים בקומה, קומות. נשמרים בנתוני האריזה של הפקע (אותה שאלה של ה־DOT כמו היום) */
export function PalletSetupDialog(props: {
  start: { perCarton: number; perLayer: number; layers: number };
  here: number;
  busy: boolean;
  error: string;
  ask: PackAsk | null;
  onSave: (values: { perCarton: number; perLayer: number; layers: number }, scope?: "dot" | "job") => void;
  onFree: () => void;
  onClose: () => void;
  /** תווית לפי בקשת הלקוח: שמורה ללקוח או לפריט, והחלון שלה */
  customActive: boolean;
  onCustom: () => void;
}) {
  const { t, server, value } = useT();
  const [perCarton, setPerCarton] = useState(props.start.perCarton);
  const [perLayer, setPerLayer] = useState(props.start.perLayer);
  const [layers, setLayers] = useState(props.start.layers);
  const cartons = perLayer * layers;
  const perPallet = perCarton * cartons;
  const pallets = perPallet > 0 ? Math.ceil(props.here / perPallet) : 0;
  const lastQty = perPallet > 0 ? props.here - (pallets - 1) * perPallet : 0;
  const ready = perCarton > 0 && perLayer > 0 && layers > 0;
  const values = { perCarton, perLayer, layers };
  const field = (label: string, v: number, set: (n: number) => void, strong = false) => (
    <label className="grid gap-1 text-sm font-semibold">
      {label}
      <TextInput className={strong ? "border-2 border-action" : ""} inputMode="numeric" value={v || ""} onFocus={(e) => e.target.select()} onChange={(e) => set(digits(e.target.value))} />
    </label>
  );
  return (
    <Dialog title={t("pr.title")} onClose={props.onClose}>
      <div className="grid grid-cols-3 gap-2">
        {field(t("pr.perCarton"), perCarton, setPerCarton)}
        {field(t("pr.perLayer"), perLayer, setPerLayer, true)}
        {field(t("pr.layers"), layers, setLayers, true)}
      </div>
      {ready ? (
        <div className="grid gap-1 rounded-lg bg-setup/60 px-3 py-2">
          <p className="text-lg font-bold">{t("pr.full", { cartons: heNum(cartons), qty: heNum(perPallet) })}</p>
          {props.here > 0 ? (
            <p className="text-sm">
              {t("pr.plan", { qty: heNum(props.here), n: heNum(pallets) })}
              {lastQty > 0 && lastQty < perPallet ? t("pr.planLast", { qty: heNum(lastQty), cartons: heNum(Math.ceil(lastQty / perCarton)) }) : ""}
            </p>
          ) : null}
        </div>
      ) : null}
      <p className="text-sm text-muted">{t("pr.note")}</p>
      <Note text={props.error} />
      {props.ask ? (
        <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert">
          <PackAskText ask={props.ask} />
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={props.busy} onClick={() => props.onSave(values, "dot")}>
              {t("pk.allDot")}
            </BarButton>
            <BarButton tone="ghost" disabled={props.busy} onClick={() => props.onSave(values, "job")}>
              {t("pk.onlyJobNext", { item: server(props.ask.itemLabel) })}
            </BarButton>
          </div>
        </div>
      ) : null}
      <BarButton disabled={props.busy || !ready || Boolean(props.ask)} onClick={() => props.onSave(values)}>
        {t("pr.save")}
      </BarButton>
      <CustomLabelButton active={props.customActive} onClick={props.onCustom} />
      <button type="button" className="justify-self-start text-sm font-semibold text-action-ink" onClick={props.onFree}>
        {t("pr.free")}
      </button>
    </Dialog>
  );
}

/**
 * משטח חלקי (בעלים 11.11: "יהיה רשום משטח חלקי לא - ראשון או אחרון"): כמות לבחירה, ברירת המחדל — כל מה שנשאר.
 * מעל מה שיש בתחנה מותר: אותו כלל דיווח־יתר של משטח מלא (overrunCheck): עד 10% בלי שאלה, מעל — שאלה בתחנה. השרת בודק שוב
 */
export function PalletLastDialog(props: { plan: PalletPlan; here: number; boxed: number; labelsSoFar: number; busy: boolean; onPrint: (qty: number) => void; onClose: () => void }) {
  const { t } = useT();
  const [qty, setQty] = useState(props.here);
  // התוויות של כמות המשטח שהוקלדה — גם מעל מה שבתחנה (אחרי אישור), באותה חלוקה של השלט (the owner 8.12, 191728/1)
  const range = palletLabels({ take: qty, boxed: props.boxed, qty: props.here - props.boxed, labelsSoFar: props.labelsSoFar, perCarton: props.plan.perCarton });
  const split = cartonsFor(qty, props.plan.perCarton);
  return (
    <Dialog title={t("pr.last")} onClose={props.onClose}>
      <label className="grid gap-1 text-sm font-semibold">
        {t("pr.lastQty")}
        <TextInput className="border-2 border-action text-xl" inputMode="numeric" value={qty || ""} onFocus={(e) => e.target.select()} onChange={(e) => setQty(digits(e.target.value))} autoFocus />
      </label>
      <p className="text-sm text-muted">{t("pr.lastDefault", { qty: heNum(props.here) })}</p>
      {qty > 0 ? (
        <div className="grid gap-1 rounded-lg bg-setup/60 px-3 py-2">
          <p className="font-bold">{t("pr.lastCartons", { cartons: heNum(range.cartons), from: heNum(range.from), to: heNum(range.to) })}</p>
          {split ? (
            <p className="text-sm">
              <bdi dir="ltr">{cartonsSplit(split)}</bdi>
            </p>
          ) : null}
          {qty < props.here ? <p className="text-sm">{t("pr.lastLeft", { qty: heNum(props.here - qty) })}</p> : null}
          {qty > props.here ? <p className="text-sm font-semibold">{t("pr.lastOver", { qty: heNum(qty - props.here), here: heNum(props.here) })}</p> : null}
        </div>
      ) : null}
      <BarButton disabled={props.busy || !lastQtyOk(qty)} onClick={() => props.onPrint(qty)}>
        {t("pr.lastPrint")}
      </BarButton>
    </Dialog>
  );
}

/** עצירה: הכמות הסתיימה, או ממשיכים בכניסה הבאה מאותו משטח ומאותה מדבקה */
export function PalletStopDialog(props: { woNo: string; plan: PalletPlan | null; here: number; out: { pallets: number; qty: number; labels: number }; busy: boolean; onContinue: () => void; onFinished: () => void; onClose: () => void }) {
  const { t } = useT();
  const step = props.plan ? palletStep(props.plan, props.here, props.out.pallets) : null;
  return (
    <Dialog title={t("pr.stopTitle", { no: props.woNo })} onClose={props.onClose}>
      <p>{t("pr.stopSummary", { pallets: heNum(props.out.pallets), qty: heNum(props.out.qty), left: heNum(props.here) })}</p>
      <p className="text-xl font-bold">{t("pr.finished")}</p>
      <button type="button" disabled={props.busy} onClick={props.onContinue} className="grid min-h-16 content-center justify-items-center gap-0.5 rounded-xl bg-action px-3 py-2 text-title hover:bg-action-deep disabled:opacity-50">
        <span className="text-lg font-bold">{t("pr.continue")}</span>
        {step && !step.empty ? <span className="text-sm">{t("pr.continueSub", { next: heNum(step.next), total: heNum(step.total), label: heNum(props.out.labels + 1) })}</span> : null}
      </button>
      <button type="button" disabled={props.busy} onClick={props.onFinished} className="grid min-h-16 content-center justify-items-center gap-0.5 rounded-xl border-2 border-line bg-card px-3 py-2 text-title disabled:opacity-50">
        <span className="text-lg font-bold">{t("pr.done")}</span>
        {props.here > 0 ? <span className="text-sm text-muted">{t("pr.doneSub")}</span> : null}
      </button>
    </Dialog>
  );
}

/** הכמות הסתיימה וחסר: לדווח את מה שנשאר בתחנה כפחת (והפקע נסגרת), או להשאיר אותו בתחנה */
export function PalletScrapDialog(props: { arrived: number; packed: number; left: number; ordered: number; busy: boolean; onScrap: (reason: string) => void; onKeep: () => void; onClose: () => void }) {
  const { t } = useT();
  const [reason, setReason] = useState<string>("אחר");
  const s = shortfall(props);
  const box = (label: string, v: number) => (
    <div className="rounded-lg bg-paper px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className="text-lg font-bold">{heNum(v)}</p>
    </div>
  );
  return (
    <Dialog title={t("pr.scrapTitle", { qty: heNum(s.scrap) })} onClose={props.onClose}>
      <div className="grid grid-cols-3 gap-2">
        {box(t("pr.arrived"), props.arrived)}
        {box(t("pr.packed"), props.packed)}
        {box(t("pr.ordered"), props.ordered)}
      </div>
      <p className="text-lg font-bold">{t("pr.scrapAsk", { qty: heNum(s.scrap) })}</p>
      <label className="grid gap-1 text-sm font-semibold">
        {t("st.scrapFrom")}
        <select className="h-12 rounded-lg border border-line bg-card px-3" value={reason} onChange={(e) => setReason(e.target.value)}>
          {SCRAP_REASONS.map((r) => (
            <option key={r} value={r}>
              {t(`scrap.${r}`)}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <BarButton disabled={props.busy} onClick={() => props.onScrap(reason)}>
          {t("pr.scrapYes", { qty: heNum(s.scrap) })}
        </BarButton>
        <BarButton tone="ghost" disabled={props.busy} onClick={props.onKeep}>
          {t("pr.scrapNo", { qty: heNum(s.scrap) })}
        </BarButton>
      </div>
      {s.belowOrder > 0 ? <p className="text-sm text-muted">{t("pr.belowOrder", { qty: heNum(s.belowOrder), ordered: heNum(props.ordered) })}</p> : null}
    </Dialog>
  );
}
