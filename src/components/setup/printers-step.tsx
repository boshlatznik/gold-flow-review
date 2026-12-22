/**
 * שלב "מדפסות" באשף הקמת מפעל (/start) ובניהול ← מדפסות (the owner 9.12: "צריך להקים את המדפסות, לבחור איפה מדפיסה כל תחנה,
 * איזה תחנות מדפיסות מדבקות. אני רוצה גם כמה אופציות של מדפסות מדבקות ... אחת האופציות זה מדפסת מדבקות A4").
 * מפעל חדש בלי תוכנה מותקנת: מדפסת A4 רגילה, גיליון מדבקות A4 (ברירת מחדל 8 בדף, 2×4 של 105×70), או מדפסת מדבקות
 * שמותקנת ב־Windows (גליל: Brother QL / TD עם גלילי DK, או מדבקה תרמית) — כולן מדפיסות מחלון ההדפסה של הדפדפן.
 * מדפסת דרך סוכן ההדפסה נשארת כמו היום. מדפסות שהשרת של המפעל מצא מופיעות לבחירה; ההדפסה הישירה דרכו — כשהשלב יושלם.
 * לכל מדפסת "הדפסת ניסיון" וכיול (the owner 9.12: "אם הדפסת הניסיון לא יוצאת טוב? צריך פתרון"): סרגל, מסגרת ממוספרת וצלב בכל פינה,
 * "האם יצא טוב?", הזזה / קנה מידה / רווח שנשמרים למדפסת וחלים על כל הדפסה ממנה, והגדרות חלון ההדפסה של Chrome בציור.
 * טבלת התחנות: מדפסת שלט לכל תחנה, ומדפסת מדבקות רק לתחנה שמדפיסה מדבקות קרטון (אותו סימון של שלב התחנות, plant_stages.box_labels).
 * תחנה בלי מדפסת לא עוצרת עבודה: המשטח נרשם, והשלט מודפס אחר כך משחזור שלט. בטלפון (360–412) הכול בעמודה אחת.
 *
 * הגדרות ← מדפסות (הבעלים 14.12.2026, חלופה A שלב 3): זה העורך היחיד של מדפסת לתחנה ושל הוספת מדפסת. הטופס הישן "ברירת מחדל לכל
 * תחנה" (שעבר על CENTERS הקבוע, לא על השלבים של המפעל) והטופס "הוספת מדפסת" ירדו; מה שרק הם ידעו עבר לכאן: מדפסת דרך הסוכן
 * (win:… / IP) עם סוג הנייר (A4 / מדבקות 62 מ״מ — לפיו היא ברשימת השלט או המדבקות), הסימון "לא מותקנת בסוכן", מדפסות שהוסרו
 * והחזרה לפעילות, ובהגדרות (notePrinter) — מדפסת תעודות המשלוח. אותן פונקציות שרת ואותן עמודות (savePrinter, setStationPrinter).
 *
 * הרשאה: הבעלים (listPrinterSetup / savePrinter). השרת בודק, המסך רק מציג.
 */
import { useEffect, useRef, useState } from "react";
import { BarButton, Note, TextInput } from "@/components/mes-ui";
import { listStageSetup, updateStage, type StageCard } from "@/lib/mes/api";
import { listPrinterSetup, listServerPrinters, printersFor, restorePrinter, retirePrinter, savePrinter, setStationPrinter, type PrinterCard, type PrinterPaper, type PrintKind, type ServerPrinter } from "@/lib/mes/printer-api";
import { SHIP_STAGE } from "@/lib/mes/catalog";
import { printTestPage, testPages, pageSize } from "@/lib/mes/browser-print-dom";
import {
  DEFAULT_ROLL,
  DEFAULT_SHEET,
  NATIVE,
  NO_CALIB,
  ROLL_PRESETS,
  SHEET_PRESETS,
  calibFromMeasure,
  isBrowserKind,
  labelSize,
  perSheet,
  qrModuleMm,
  fitScale,
  readCalib,
  readLayout,
  sheetProblem,
  MIN_MODULE_MM,
  type Calib,
  type PrintKindId,
  type PrintLayout,
  type RollLayout,
  type ServerRef,
  type SheetLayout,
} from "@/lib/mes/rules/browser-print";
import { useT } from "@/lib/i18n";

export type PrintersStepProps = {
  /** המפעל שבאשף (כבר נוצר). השרת לוקח את המפעל מהחיבור; השדה כאן רק כדי שהאשף יעביר אותו */
  plantId?: string;
  /** שפת האשף; המסך עצמו לפי שפת המסך (useT) */
  lang?: string;
  /** בכל טעינה / שמירה: כמה מדפסות פעילות ובכמה תחנות נקבעה מדפסת — האשף יכול להציג "הושלם" */
  onChange?: (summary: { printers: number; stationsWithSign: number; stationsWithLabels: number }) => void;
  /** בתוך כרטיס של האשף: בלי כותרת ראשית */
  embedded?: boolean;
  /** הגדרות ← מדפסות: גם מדפסת תעודות המשלוח (בהנפקת תעודה — מקור ועותק אליה) */
  notePrinter?: boolean;
};

const KINDS: PrintKindId[] = ["a4-label-sheet", "browser-roll", "browser-a4", ""];

/** paper — רק למדפסת דרך הסוכן: A4 (שלטים, תעודות) או מדבקות 62 מ״מ; בסוגי הדפדפן הנייר הולך עם הסוג */
type Draft = { id: string; name: string; location: string; queueName: string; kind: PrintKindId; paper: PrinterPaper; sheet: SheetLayout; roll: RollLayout; calib: Calib; server?: ServerRef };

function draftOf(p?: PrinterCard): Draft {
  const kind = p ? (p.kind ?? "") : "a4-label-sheet";
  return {
    id: p?.id ?? "",
    name: p?.name ?? "",
    location: p?.location ?? "",
    queueName: p && !isBrowserKind(p.kind) ? p.queueName : "",
    kind,
    paper: p?.paper ?? "a4",
    sheet: p?.layout?.sheet ?? { ...DEFAULT_SHEET },
    roll: p?.layout?.roll ?? { ...DEFAULT_ROLL },
    calib: readCalib(p?.layout?.calib),
    server: p?.layout?.server,
  };
}

/** מדפסת שהשרת מצא: Brother / מדבקות = גליל Brother 62 רציף, השאר A4 */
function draftFromServer(f: ServerPrinter): Draft {
  const label = /brother|\bql-|\btd-|zebra|label|מדבק/i.test(`${f.name} ${f.model} ${f.driver}`);
  return {
    ...draftOf(),
    name: f.name,
    location: f.ip ? `${f.serverName} · ${f.ip}` : f.serverName,
    kind: label ? "browser-roll" : "browser-a4",
    server: { serverId: f.serverId, name: f.name, ip: f.ip },
  };
}

function layoutOf(d: Draft): PrintLayout {
  return readLayout(d.kind, { sheet: d.sheet, roll: d.roll, calib: d.calib, server: d.server });
}

async function saveDraft(d: Draft) {
  return savePrinter({ data: { id: d.id, name: d.name, location: d.location, queueName: d.queueName, kind: d.kind, layout: layoutOf(d), ...(d.kind === "" ? { paper: d.paper } : {}) } });
}

/** מדפסת דרך הסוכן ל־A4 בלי win: — הסוכן מדפיס דף A4 דרך Windows, ובכתובת IP בלבד היא לא תדפיס */
const agentA4NoDriver = (p: { kind?: PrintKindId; paper: PrinterPaper; queueName: string }) => !isBrowserKind(p.kind) && p.paper !== "label" && !p.queueName.startsWith("win:");

export function PrintersStep({ onChange, embedded = false, notePrinter = false }: PrintersStepProps) {
  const { t, server } = useT();
  const [printers, setPrinters] = useState<PrinterCard[]>([]);
  const [retired, setRetired] = useState<PrinterCard[]>([]);
  const [defaults, setDefaults] = useState<{ centerId: string; printerId: string; kind: PrintKind }[]>([]);
  const [stages, setStages] = useState<StageCard[]>([]);
  const [found, setFound] = useState<ServerPrinter[]>([]);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [note, setNote] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [calibrating, setCalibrating] = useState<string>("");

  async function load() {
    const [pr, st, sv] = await Promise.all([listPrinterSetup(), listStageSetup(), listServerPrinters().catch(() => null)]);
    if (!pr.ok) return setNote(server(pr.error));
    if (!st.ok) return setNote(server(st.error));
    const active = pr.data.printers.filter((p) => p.active);
    setPrinters(active);
    setRetired(pr.data.printers.filter((p) => !p.active && !p.remote));
    setDefaults(pr.data.defaults);
    const live = st.data.stages.filter((s) => s.active);
    setStages(live);
    setFound(sv?.ok ? sv.data : []);
    setLoaded(true);
    onChange?.({
      printers: active.length,
      stationsWithSign: live.filter((s) => pr.data.defaults.some((d) => d.centerId === s.id && d.kind === "sign")).length,
      stationsWithLabels: live.filter((s) => s.boxLabels && pr.data.defaults.some((d) => d.centerId === s.id && d.kind === "label")).length,
    });
  }

  useEffect(() => {
    void load().catch(() => setNote(t("prs.loadFail")));
  }, []);

  async function save(d: Draft) {
    setNote("");
    const res = await saveDraft(d);
    if (!res.ok) return setNote(server(res.error));
    setEdit(null);
    setNote(t("prs.saved", { name: d.name }));
    await load();
  }

  async function retire(p: PrinterCard) {
    const res = await retirePrinter({ data: p.id });
    if (!res.ok) return setNote(server(res.error));
    await load();
  }

  async function restore(p: PrinterCard) {
    const res = await restorePrinter({ data: p.id });
    if (!res.ok) return setNote(server(res.error));
    await load();
  }

  async function setStation(centerId: string, kind: PrintKind, printerId: string) {
    const res = await setStationPrinter({ data: { centerId, kind, printerId } });
    if (!res.ok) return setNote(server(res.error));
    await load();
  }

  async function setLabels(stage: StageCard, on: boolean) {
    const res = await updateStage({ data: { id: stage.id, boxLabels: on } });
    if (!res.ok) return setNote(server(res.error));
    await load();
  }

  const signPrinters = printersFor(printers, "sign");
  const labelPrinters = printersFor(printers, "label");
  const def = (centerId: string, kind: PrintKind) => defaults.find((d) => d.centerId === centerId && d.kind === kind)?.printerId ?? "";
  // מדפסות שהשרת מצא ועוד לא נוספו (לפי השם והשרת)
  const fresh = found.filter((f) => !printers.some((p) => p.layout?.server?.serverId === f.serverId && p.layout.server.name === f.name));

  return (
    <section className="grid min-w-0 gap-4" aria-label={t("prs.title")}>
      {embedded ? null : <h2 className="text-lg font-bold">{t("prs.title")}</h2>}
      <p className="text-sm text-muted">{t("prs.intro")}</p>
      <Note text={note} />

      <div className="grid gap-2" role="list" aria-label={t("prs.printers")}>
        {printers.map((p) => (
          <div key={p.id} role="listitem" data-printer={p.id} className="grid gap-2 rounded-lg border border-line bg-card p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <KindIcon kind={p.kind ?? ""} />
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate font-semibold">{p.name}</p>
                <p className="text-sm text-muted">{kindText(t, p.kind ?? "", p.layout ?? {}, p.paper)}</p>
                {!isBrowserKind(p.kind) && p.queueName ? (
                  <p className="truncate text-xs text-muted">
                    <code dir="ltr">{p.queueName}</code>
                    {p.location ? ` · ${p.location}` : ""}
                  </p>
                ) : null}
                {agentA4NoDriver(p) ? <p className="text-sm font-semibold text-hold-ink">{t("prs.noDriver")}</p> : null}
                {p.layout?.server ? <p className="text-sm text-muted">{t("prs.serverLater")}</p> : null}
                {lowQr(p) ? <p className="text-sm font-semibold text-late-ink">{t("prs.lowQr", { mm: lowQr(p) })}</p> : null}
              </div>
              <div className="flex flex-wrap gap-2">
                {isBrowserKind(p.kind) ? (
                  <BarButton tone="ghost" onClick={() => setCalibrating(calibrating === p.id ? "" : p.id)}>
                    {t("prs.test")}
                  </BarButton>
                ) : null}
                <BarButton tone="ghost" onClick={() => setEdit(draftOf(p))}>
                  {t("prs.edit")}
                </BarButton>
                <BarButton tone="ghost" onClick={() => void retire(p)}>
                  {t("prs.remove")}
                </BarButton>
              </div>
            </div>
            {calibrating === p.id ? (
              <Calibration
                printer={p}
                onSaved={async (text) => {
                  setNote(text);
                  await load();
                }}
                onKind={() => {
                  setCalibrating("");
                  setEdit(draftOf(p));
                }}
                onClose={() => setCalibrating("")}
              />
            ) : null}
          </div>
        ))}
        {loaded && printers.length === 0 ? <p className="text-sm text-muted">{t("prs.none")}</p> : null}
      </div>

      {edit ? (
        <PrinterEditor draft={edit} onCancel={() => setEdit(null)} onSave={(d) => void save(d)} />
      ) : (
        <div>
          <BarButton onClick={() => setEdit(draftOf())}>{t("prs.add")}</BarButton>
        </div>
      )}

      <div className="grid gap-2 rounded-lg border border-line bg-paper p-3" aria-label={t("prs.serverTitle")}>
        <h3 className="text-base font-bold">{t("prs.serverTitle")}</h3>
        {fresh.length === 0 ? <p className="text-sm text-muted">{found.length ? t("prs.serverAllAdded") : t("prs.serverNone")}</p> : null}
        {fresh.map((f) => (
          <div key={`${f.serverId}|${f.name}|${f.ip}`} data-found={f.name} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-line bg-card p-2">
            <div className="min-w-0 flex-1 basis-48">
              <p className="truncate font-semibold">{f.name}</p>
              <p className="truncate text-sm text-muted" dir="auto">
                {[f.model || f.driver, f.ip, f.serverName].filter(Boolean).join(" · ")}
              </p>
            </div>
            <BarButton tone="ghost" onClick={() => setEdit(draftFromServer(f))}>
              {t("prs.serverUse")}
            </BarButton>
          </div>
        ))}
        <p className="text-sm text-muted">{t("prs.serverLater")}</p>
      </div>

      <div className="grid gap-2">
        <h3 className="text-base font-bold">{t("prs.stations")}</h3>
        <p className="text-sm text-muted">{t("prs.stationsHint")}</p>
        {/* מחשב: טבלה. טלפון: כרטיס לכל תחנה, עם הכותרת בכל שורה */}
        <div className="grid gap-2" role="table" aria-label={t("prs.stations")}>
          <div role="row" className="hidden gap-2 px-2 text-sm font-semibold text-muted md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_9rem_minmax(0,1.4fr)]">
            <span role="columnheader">{t("prs.station")}</span>
            <span role="columnheader">{t("prs.signPrinter")}</span>
            <span role="columnheader">{t("prs.cartonLabels")}</span>
            <span role="columnheader">{t("prs.labelPrinter")}</span>
          </div>
          {stages.map((s) => (
            <div key={s.id} role="row" data-stage={s.id} className="grid min-w-0 gap-2 rounded-lg border border-line bg-card p-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_9rem_minmax(0,1.4fr)] md:items-center">
              <span role="cell" className="font-semibold">
                {server(s.name)}
              </span>
              <label role="cell" className="grid min-w-0 gap-1 text-sm">
                <span className="font-semibold md:hidden">{t("prs.signPrinter")}</span>
                <select aria-label={t("prs.signFor", { station: s.name })} className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2" value={def(s.id, "sign")} onChange={(e) => void setStation(s.id, "sign", e.target.value)}>
                  <option value="">{t("prs.noneLater")}</option>
                  {signPrinters.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label role="cell" className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-6" checked={s.boxLabels} onChange={(e) => void setLabels(s, e.target.checked)} aria-label={t("prs.labelsFor", { station: s.name })} />
                <span>
                  <span className="font-semibold md:hidden">{t("prs.cartonLabels")}: </span>
                  {s.boxLabels ? t("prs.yes") : t("prs.no")}
                </span>
              </label>
              <div role="cell" className="min-w-0">
                {s.boxLabels ? (
                  <label className="grid min-w-0 gap-1 text-sm">
                    <span className="font-semibold md:hidden">{t("prs.labelPrinter")}</span>
                    <select aria-label={t("prs.labelFor", { station: s.name })} className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2" value={def(s.id, "label")} onChange={(e) => void setStation(s.id, "label", e.target.value)}>
                      <option value="">{t("prs.noneLater")}</option>
                      {labelPrinters.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="text-sm text-muted max-md:hidden">—</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {notePrinter ? (
        // בעלים 1.11: "בהפקת תעודה צריכה לצאת הדפסה אוטומטית - למשרד" — מקור והעתק כל אחד על דף משלו
        <label className="grid max-w-xl gap-1 text-sm">
          <span className="text-base font-bold">{t("prs.noteTitle")}</span>
          <span className="text-muted">{t("prs.noteHint")}</span>
          <select aria-label={t("prs.noteTitle")} className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2" value={def(SHIP_STAGE, "note")} onChange={(e) => void setStation(SHIP_STAGE, "note", e.target.value)}>
            <option value="">{t("prs.noteNone")}</option>
            {printersFor(printers, "note").map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {retired.length ? (
        <details className="rounded-lg border border-line bg-card px-3 py-2 text-sm">
          <summary className="cursor-pointer text-muted">{t("prs.retired", { n: retired.length })}</summary>
          <ul className="mt-2 grid gap-1">
            {retired.map((p) => (
              <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate">{p.name}</span>
                <BarButton tone="ghost" onClick={() => void restore(p)}>
                  {t("prs.restore")}
                </BarButton>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

type TFn = ReturnType<typeof useT>["t"];

function kindText(t: TFn, kind: PrintKindId, layout: PrintLayout, paper?: PrinterPaper): string {
  if (kind === "a4-label-sheet") {
    const s = layout.sheet ?? DEFAULT_SHEET;
    return t("prs.kindSheetText", { n: perSheet(s), cols: s.cols, rows: s.rows, w: s.labelW, h: s.labelH });
  }
  if (kind === "browser-roll") return `${t("prs.kind.browser-roll")} · ${rollText(t, layout.roll ?? DEFAULT_ROLL)}`;
  if (kind === "browser-a4") return t("prs.kind.browser-a4");
  return paper ? `${t("prs.kind.agent")} · ${t(paper === "label" ? "prs.paper.label" : "prs.paper.a4")}` : t("prs.kind.agent");
}

function rollText(t: TFn, r: RollLayout): string {
  if (r.preset.startsWith("dk")) return t(`prs.roll.${r.preset}` as "prs.roll.dk62");
  return t("prs.rollOption", { w: r.w, h: r.h });
}

/** תווית מיכל במדפסת הזו: גודל מודול ה־QR אחרי ההקטנה, כשהוא קטן מהמינימום לסריקה ("" = תקין) */
function lowQr(p: { kind?: PrintKindId; layout?: PrintLayout }): string {
  if (p.kind !== "a4-label-sheet" && p.kind !== "browser-roll") return "";
  const size = labelSize(p.kind, p.layout ?? {}, NATIVE.boxLabel);
  const mm = qrModuleMm(NATIVE.boxLabel.qrMm, fitScale(NATIVE.boxLabel, size).scale);
  return mm < MIN_MODULE_MM ? mm.toFixed(2) : "";
}

/** סמל לכל סוג: גיליון = רשת 2×4 (ברירת המחדל, 8 בדף), גליל, דף A4, מחשב עם סוכן */
function KindIcon({ kind }: { kind: PrintKindId }) {
  const box = "size-11 shrink-0 text-title";
  if (kind === "a4-label-sheet")
    return (
      <svg viewBox="0 0 30 40" className={box} fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true" data-icon="sheet-2x4">
        <rect x="1" y="1" width="28" height="38" rx="1.5" />
        {[0, 1, 2, 3].map((r) => [0, 1].map((c) => <rect key={`${r}${c}`} x={3 + c * 12.5} y={3.5 + r * 8.8} width="11.5" height="7.6" rx="0.8" />))}
      </svg>
    );
  if (kind === "browser-roll")
    return (
      <svg viewBox="0 0 40 30" className={box} fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <circle cx="10" cy="15" r="8" />
        <circle cx="10" cy="15" r="3" />
        <path d="M10 7h26v16H10" />
        <path d="M24 7v16" strokeDasharray="2 2" />
      </svg>
    );
  if (kind === "browser-a4")
    return (
      <svg viewBox="0 0 30 40" className={box} fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <path d="M1 1h20l8 8v30H1z" />
        <path d="M21 1v8h8M6 16h18M6 22h18M6 28h12" />
      </svg>
    );
  return (
    <svg viewBox="0 0 40 30" className={box} fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="4" y="2" width="32" height="20" rx="2" />
      <path d="M14 28h12M20 22v6" />
    </svg>
  );
}

function NumField({ label, value, onChange, step = 1 }: { label: string; value: number; onChange: (n: number) => void; step?: number }) {
  return (
    <label className="grid gap-1 text-sm font-semibold">
      {label}
      <TextInput type="number" inputMode="decimal" step={step} value={String(value)} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

/** מספר עם − / + בצעדים (כיול): כפתורים של 44 */
function Stepper({ label, value, step, onChange, unit, name }: { label: string; value: number; step: number; onChange: (n: number) => void; unit: string; name: string }) {
  const { t } = useT();
  return (
    <div className="grid gap-1 text-sm font-semibold" data-stepper={name}>
      <span>{label}</span>
      <div className="flex items-center gap-1">
        <button type="button" className="size-11 shrink-0 rounded-lg border border-line bg-card text-lg font-bold" aria-label={t("prs.minus", { what: label })} onClick={() => onChange(Math.round((value - step) * 100) / 100)}>
          −
        </button>
        <input type="number" inputMode="decimal" step={step} className="h-11 w-20 min-w-0 rounded-lg border border-line bg-card px-2 text-center" aria-label={label} value={String(value)} onChange={(e) => onChange(Number(e.target.value))} />
        <button type="button" className="size-11 shrink-0 rounded-lg border border-line bg-card text-lg font-bold" aria-label={t("prs.plus", { what: label })} onClick={() => onChange(Math.round((value + step) * 100) / 100)}>
          +
        </button>
        <span className="text-muted">{unit}</span>
      </div>
    </div>
  );
}

function PrinterEditor({ draft, onSave, onCancel }: { draft: Draft; onSave: (d: Draft) => void; onCancel: () => void }) {
  const { t, server } = useT();
  const [d, setD] = useState(draft);
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }));
  const sheetWhy = d.kind === "a4-label-sheet" ? sheetProblem(d.sheet) : "";
  const low = lowQr({ kind: d.kind, layout: layoutOf(d) });
  const can = d.name.trim().length > 0 && !sheetWhy && (isBrowserKind(d.kind) || d.queueName.trim().length > 0);
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-action bg-card p-3" role="form" aria-label={t("prs.editor")}>
      <div className="grid gap-2 md:grid-cols-2">
        <label className="grid gap-1 text-sm font-semibold">
          {t("prs.name")}
          <TextInput value={d.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          {t("prs.location")}
          <TextInput value={d.location} onChange={(e) => set({ location: e.target.value })} />
        </label>
      </div>
      {d.server ? <p className="text-sm text-muted">{t("prs.serverLater")}</p> : null}
      <fieldset className="grid gap-2">
        <legend className="text-sm font-semibold">{t("prs.kind")}</legend>
        <div className="grid gap-2 md:grid-cols-2">
          {KINDS.map((k) => (
            <label key={k || "agent"} className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${d.kind === k ? "border-action bg-action-tint font-semibold" : "border-line"}`}>
              <input type="radio" name="prs-kind" className="size-5" checked={d.kind === k} onChange={() => set({ kind: k })} />
              <KindIcon kind={k} />
              <span className="min-w-0">
                {t(`prs.kind.${k || "agent"}` as "prs.kind.agent")}
                <span className="block text-xs font-normal text-muted">{t(`prs.kindHint.${k || "agent"}` as "prs.kindHint.agent")}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {d.kind === "" ? (
        <div className="grid gap-2 md:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">
            {t("prs.queue")}
            <TextInput dir="ltr" value={d.queueName} onChange={(e) => set({ queueName: e.target.value })} />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            {t("prs.paper")}
            <select className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2" value={d.paper} onChange={(e) => set({ paper: e.target.value === "label" ? "label" : "a4" })}>
              <option value="a4">{t("prs.paper.a4")}</option>
              <option value="label">{t("prs.paper.label")}</option>
            </select>
          </label>
          {agentA4NoDriver({ kind: d.kind, paper: d.paper, queueName: d.queueName }) && d.queueName.trim() ? <p className="text-sm font-semibold text-hold-ink md:col-span-2">{t("prs.noDriver")}</p> : null}
        </div>
      ) : null}
      {d.kind === "a4-label-sheet" ? (
        <div className="grid gap-2">
          <label className="grid gap-1 text-sm font-semibold">
            {t("prs.sheetPreset")}
            <select
              className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2"
              value={d.sheet.preset}
              onChange={(e) => set({ sheet: e.target.value === "custom" ? { ...d.sheet, preset: "custom" } : { ...(SHEET_PRESETS.find((p) => p.preset === e.target.value) ?? DEFAULT_SHEET) } })}
            >
              {SHEET_PRESETS.map((p) => (
                <option key={p.preset} value={p.preset}>
                  {t("prs.sheetOption", { n: perSheet(p), cols: p.cols, rows: p.rows, w: p.labelW, h: p.labelH })}
                </option>
              ))}
              <option value="custom">{t("prs.custom")}</option>
            </select>
          </label>
          {d.sheet.preset === "custom" ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
              <NumField label={t("prs.cols")} value={d.sheet.cols} onChange={(n) => set({ sheet: { ...d.sheet, cols: n } })} />
              <NumField label={t("prs.rows")} value={d.sheet.rows} onChange={(n) => set({ sheet: { ...d.sheet, rows: n } })} />
              <NumField label={t("prs.labelW")} value={d.sheet.labelW} step={0.5} onChange={(n) => set({ sheet: { ...d.sheet, labelW: n } })} />
              <NumField label={t("prs.labelH")} value={d.sheet.labelH} step={0.5} onChange={(n) => set({ sheet: { ...d.sheet, labelH: n } })} />
              <NumField label={t("prs.top")} value={d.sheet.top} step={0.5} onChange={(n) => set({ sheet: { ...d.sheet, top: n } })} />
              <NumField label={t("prs.left")} value={d.sheet.left} step={0.5} onChange={(n) => set({ sheet: { ...d.sheet, left: n } })} />
              <NumField label={t("prs.gapX")} value={d.sheet.gapX} step={0.5} onChange={(n) => set({ sheet: { ...d.sheet, gapX: n } })} />
              <NumField label={t("prs.gapY")} value={d.sheet.gapY} step={0.5} onChange={(n) => set({ sheet: { ...d.sheet, gapY: n } })} />
            </div>
          ) : null}
          {sheetWhy ? <p className="text-sm font-semibold text-late-ink">{server(sheetWhy)}</p> : null}
        </div>
      ) : null}
      {d.kind === "browser-roll" ? (
        <div className="grid gap-2">
          <label className="grid gap-1 text-sm font-semibold">
            {t("prs.rollPreset")}
            <select
              className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2"
              value={d.roll.preset}
              onChange={(e) => set({ roll: e.target.value === "custom" ? { preset: "custom", w: d.roll.w, h: d.roll.h } : { ...(ROLL_PRESETS.find((p) => p.preset === e.target.value) ?? DEFAULT_ROLL) } })}
            >
              {ROLL_PRESETS.map((p) => (
                <option key={p.preset} value={p.preset}>
                  {rollText(t, p)}
                </option>
              ))}
              <option value="custom">{t("prs.custom")}</option>
            </select>
          </label>
          {d.roll.preset === "custom" ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <NumField label={t("prs.labelW")} value={d.roll.w} step={0.5} onChange={(n) => set({ roll: { ...d.roll, w: n } })} />
              <NumField label={t("prs.labelH")} value={d.roll.h} step={0.5} onChange={(n) => set({ roll: { ...d.roll, h: n } })} />
            </div>
          ) : null}
          <p className="text-sm text-muted">{t("prs.rollHint")}</p>
          <p className="text-sm text-muted">{t("prs.brotherHint")}</p>
        </div>
      ) : null}
      {low ? <p className="text-sm font-semibold text-late-ink">{t("prs.lowQr", { mm: low })}</p> : null}
      <div className="flex flex-wrap gap-2">
        <BarButton disabled={!can} onClick={() => onSave(d)}>
          {t("prs.save")}
        </BarButton>
        <BarButton tone="ghost" onClick={onCancel}>
          {t("prs.cancel")}
        </BarButton>
      </div>
    </div>
  );
}

type Symptom = "shift" | "size" | "drift" | "edge";

/**
 * כיול: דף ניסיון → "האם יצא טוב?". לא → מה ראיתם (הכול זז / קטן או גדול / זוחל לאורך הגיליון / נחתך או דפים ריקים),
 * הזזה וקנה מידה עם ± (0.5 מ״מ), תצוגה שמתעדכנת מיד, "הדפסה שוב". אחרי 3 ניסיונות — הצעה לסוג אחר ושורת עזרה.
 * מה שנמדד ("הצלב יצא N מ״מ ימינה") נכנס הפוך להזזה. נשמר למדפסת (print_layout.calib) וחל על כל הדפסה ממנה
 */
function Calibration({ printer, onSaved, onKind, onClose }: { printer: PrinterCard; onSaved: (text: string) => Promise<void>; onKind: () => void; onClose: () => void }) {
  const { t, server } = useT();
  const kind = printer.kind ?? "";
  const [calib, setCalib] = useState<Calib>(readCalib(printer.layout?.calib));
  const [stage, setStage] = useState<"print" | "ask" | "fix" | "ok">("print");
  const [symptom, setSymptom] = useState<Symptom | "">("");
  const [tries, setTries] = useState(0);
  const [right, setRight] = useState(0);
  const [down, setDown] = useState(0);
  const [note, setNote] = useState("");
  const layout: PrintLayout = { ...(printer.layout ?? {}), calib };
  const sheet = kind === "a4-label-sheet";

  async function printIt() {
    setNote("");
    const pages = await printTestPage(kind, layout);
    if (!pages) return setNote(t("prs.testFail"));
    setTries((n) => n + 1);
    setStage("ask");
  }

  async function persist(next: Calib) {
    const d = { ...draftOf(printer), calib: next };
    const res = await saveDraft(d);
    if (!res.ok) {
      setNote(server(res.error));
      return false;
    }
    return true;
  }

  async function good() {
    if (!(await persist(calib))) return;
    setStage("ok");
    await onSaved(t("prs.calibSaved", { name: printer.name }));
  }

  /** מה שנמדד על הנייר → הזזה הפוכה, ואז דף חדש */
  async function applyAndPrint() {
    const next = calibFromMeasure(calib, right, down);
    setCalib(next);
    setRight(0);
    setDown(0);
    if (!(await persist(next))) return;
    const pages = await printTestPage(kind, { ...layout, calib: next });
    if (!pages) return setNote(t("prs.testFail"));
    setTries((n) => n + 1);
    setStage("ask");
  }

  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-line bg-paper p-3" role="region" aria-label={t("prs.calibTitle", { name: printer.name })}>
      <div className="grid gap-3 md:grid-cols-[auto_minmax(0,1fr)]">
        <TestPreview kind={kind} layout={layout} />
        <div className="grid min-w-0 content-start gap-2">
          <p className="text-sm">{t(sheet ? "prs.testGuideSheet" : "prs.testGuide")}</p>
          {stage === "print" ? (
            <div className="flex flex-wrap gap-2">
              <BarButton onClick={() => void printIt()}>{t("prs.testPrint")}</BarButton>
              <BarButton tone="ghost" onClick={onClose}>
                {t("prs.close")}
              </BarButton>
            </div>
          ) : null}
          {stage === "ask" ? (
            <div className="grid gap-2" role="group" aria-label={t("prs.goodQ")}>
              <p className="font-semibold">{t("prs.goodQ")}</p>
              <div className="flex flex-wrap gap-2">
                <BarButton onClick={() => void good()}>{t("prs.goodYes")}</BarButton>
                <BarButton tone="ghost" onClick={() => setStage("fix")}>
                  {t("prs.goodNo")}
                </BarButton>
              </div>
            </div>
          ) : null}
          {stage === "ok" ? <p className="font-semibold" role="status">{t("prs.calibSaved", { name: printer.name })}</p> : null}
        </div>
      </div>

      {stage === "fix" ? (
        <div className="grid gap-3">
          <fieldset className="grid gap-2">
            <legend className="text-sm font-semibold">{t("prs.whatSeen")}</legend>
            <div className="grid gap-2 md:grid-cols-2">
              {(["shift", "size", ...(sheet ? (["drift"] as const) : []), "edge"] as Symptom[]).map((s) => (
                <label key={s} className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${symptom === s ? "border-action bg-action-tint font-semibold" : "border-line bg-card"}`}>
                  <input type="radio" name={`seen-${printer.id}`} className="size-5" checked={symptom === s} onChange={() => setSymptom(s)} />
                  {t(`prs.seen.${s}` as "prs.seen.shift")}
                </label>
              ))}
            </div>
          </fieldset>

          {symptom === "shift" || symptom === "drift" || symptom === "" ? (
            <div className="grid gap-2">
              <p className="text-sm">{t("prs.measureGuide")}</p>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <Stepper name="right" label={t("prs.measureRight")} value={right} step={0.5} unit={t("prs.mm")} onChange={setRight} />
                <Stepper name="down" label={t("prs.measureDown")} value={down} step={0.5} unit={t("prs.mm")} onChange={setDown} />
              </div>
            </div>
          ) : null}
          {symptom === "size" ? (
            <div className="grid gap-2">
              <p className="text-sm">{t("prs.sizeGuide")}</p>
              <Stepper name="scale" label={t("prs.scale")} value={calib.scale} step={0.5} unit="%" onChange={(n) => setCalib(readCalib({ ...calib, scale: n }))} />
            </div>
          ) : null}
          {symptom === "drift" ? (
            <div className="grid gap-2">
              <p className="text-sm">{t("prs.driftGuide")}</p>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <Stepper name="gx" label={t("prs.gapFixX")} value={calib.gx} step={0.5} unit={t("prs.mm")} onChange={(n) => setCalib(readCalib({ ...calib, gx: n }))} />
                <Stepper name="gy" label={t("prs.gapFixY")} value={calib.gy} step={0.5} unit={t("prs.mm")} onChange={(n) => setCalib(readCalib({ ...calib, gy: n }))} />
              </div>
            </div>
          ) : null}
          {symptom === "size" || symptom === "edge" ? <ChromeGuide kind={kind} /> : null}

          <p className="text-sm text-muted" data-calib>
            {t("prs.calibNow", { dx: calib.dx, dy: calib.dy, scale: calib.scale, gx: calib.gx, gy: calib.gy })}
          </p>
          <div className="flex flex-wrap gap-2">
            <BarButton onClick={() => void applyAndPrint()}>{t("prs.printAgain")}</BarButton>
            <BarButton
              tone="ghost"
              onClick={() => {
                setCalib({ ...NO_CALIB });
                setRight(0);
                setDown(0);
              }}
            >
              {t("prs.calibReset")}
            </BarButton>
            <BarButton tone="ghost" onClick={onClose}>
              {t("prs.close")}
            </BarButton>
          </div>
          {tries >= 3 ? (
            <div className="grid gap-2 rounded-lg border border-late-ink/40 bg-card p-3" role="alert">
              <p className="font-semibold">{t("prs.stillBad")}</p>
              <p className="text-sm">{t(sheet ? "prs.otherKindsSheet" : "prs.otherKinds")}</p>
              <div>
                <BarButton tone="ghost" onClick={onKind}>
                  {t("prs.changeKind")}
                </BarButton>
              </div>
              <p className="text-sm text-muted">{t("prs.helpLine")}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      <Note text={note} />
    </div>
  );
}

/** התצוגה של דף הניסיון במקום שהכיול הנוכחי שם אותו (אותו דף שיודפס) */
function TestPreview({ kind, layout }: { kind: PrintKindId; layout: PrintLayout }) {
  const { t } = useT();
  const box = useRef<HTMLDivElement>(null);
  const size = pageSize(kind, layout, NATIVE.boxLabel);
  const width = size.w >= size.h ? 260 : 180;
  const scale = width / ((size.w * 96) / 25.4);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const [page] = testPages(document, kind, layout);
    if (!page) return;
    page.style.outline = "1px solid #d1d5db";
    el.replaceChildren(page);
  });
  return (
    <div className="overflow-hidden rounded-md border border-line bg-white" aria-label={t("prs.testPreview")} translate="no" style={{ width, height: ((size.h * 96) / 25.4) * scale }}>
      <div ref={box} dir="ltr" data-test-preview style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }} />
    </div>
  );
}

/**
 * הגדרות חלון ההדפסה של Chrome, מצוירות (לא צילום מסך): יעד = המדפסת, גודל נייר נכון, שוליים "ללא", קנה מידה "ברירת מחדל" / 100
 * (לא "התאמה לדף"), בלי כותרות עליונות ותחתונות. גליל Brother: גודל הנייר במנהל ההתקן כמו הגליל (62 מ״מ / DK)
 */
function ChromeGuide({ kind }: { kind: PrintKindId }) {
  const { t, dir } = useT();
  const rows: [string, string][] = [
    [t("prs.chrome.dest"), t("prs.chrome.destValue")],
    [t("prs.chrome.paper"), kind === "browser-roll" ? t("prs.chrome.paperRoll") : t("prs.chrome.paperA4")],
    [t("prs.chrome.margins"), t("prs.chrome.marginsValue")],
    [t("prs.chrome.scale"), t("prs.chrome.scaleValue")],
    [t("prs.chrome.headers"), t("prs.chrome.headersValue")],
  ];
  const rtl = dir === "rtl";
  return (
    <figure className="grid min-w-0 gap-2" aria-label={t("prs.chrome.title")}>
      <figcaption className="text-sm font-semibold">{t("prs.chrome.title")}</figcaption>
      <svg viewBox="0 0 320 214" className="w-full max-w-[420px]" role="img" aria-label={t("prs.chrome.title")}>
        <rect x="1" y="1" width="318" height="212" rx="8" fill="#fff" stroke="#9ca3af" />
        <rect x="1" y="1" width="318" height="28" rx="8" fill="#f3f4f6" stroke="#9ca3af" />
        <text x={rtl ? 306 : 14} y="20" fontSize="12" fontWeight="700" textAnchor={rtl ? "end" : "start"} fill="#111827">
          {t("prs.chrome.window")}
        </text>
        {rows.map(([k, v], i) => {
          const y = 42 + i * 32;
          return (
            <g key={k}>
              <text x={rtl ? 306 : 14} y={y + 15} fontSize="11" textAnchor={rtl ? "end" : "start"} fill="#374151">
                {k}
              </text>
              <rect x={rtl ? 14 : 150} y={y} width="156" height="24" rx="5" fill="#fff8e6" stroke="#b08a4e" strokeWidth="1.6" />
              <text x={rtl ? 162 : 158} y={y + 16} fontSize="11" fontWeight="700" textAnchor={rtl ? "end" : "start"} fill="#111827">
                {v}
              </text>
            </g>
          );
        })}
      </svg>
      {kind === "browser-roll" ? <p className="text-sm text-muted">{t("prs.brotherHint")}</p> : null}
      <p className="text-sm text-muted">{t("prs.chrome.more")}</p>
    </figure>
  );
}
