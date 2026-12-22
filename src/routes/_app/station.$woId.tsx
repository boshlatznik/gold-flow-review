import { customerOrderText } from "@/lib/mes/rules/customer-order";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Cog, Combine, FileText, Layers, Link2, Printer, Search, Tag, Trash2, Unplug, Wrench, X, type LucideIcon } from "lucide-react";
import { PackAskText } from "@/components/pack-ask-text";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { SignPrintDialog } from "@/components/sign-print-dialog";
import { showToast } from "@/components/toast";
import { StickerPrintDialog } from "@/components/sticker-print";
import { BarButton, Note, Shell, TextInput, useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import { getDieAsks, jobPantones, returnPantones, type DieAsks, type JobPantone, type PackCopyOption } from "@/lib/mes/api";
import { DieLocationDialog, KnifeAskBox } from "@/components/die-ask-box";
import { JobInstructions } from "@/components/all-traits";
import { CustomLabelButton, LabelPreviewDialog, type PalletPrintChoice, PalletLastDialog, PalletRunBox, PalletScrapDialog, PalletSetupDialog, PalletStopDialog } from "@/components/pallet-run";
import { CustomLabelDialog } from "@/components/custom-label-dialog";
import { palletLabels, palletPlan, palletStep } from "@/lib/mes/rules/pallet-run";
import { partialTake, previewTake } from "@/lib/mes/rules/first-station";
import { clearRun, finishStep, getJobCard, getStation, passPrepress, prepressTool, reportScrap, resolvePack, savePackData, startRun, stationWorkers, startSetup, type FoilInfo, type HeadInfo, type JobCard, type PackAsk, type PackCheck, type PrepressView, type StationView } from "@/lib/mes/api";
import { JobCardView } from "@/components/job-card";
import { PantoneBox, PantoneReturnDialog } from "@/components/pantone-box";
import { createBoxLabels, labelTemplate, type BoxSticker, type LabelTemplateView } from "@/lib/mes/box-api";
import { stageHasBoxLabels } from "@/lib/mes/catalog";
import { heNum } from "@/lib/mes/catalog";
import { CENTER_TRAITS } from "@/lib/mes/traits";
import { isSideLot, sideOf } from "@/lib/mes/rules/two-sided";
import { askMergeSteps } from "@/lib/mes/rules/pallet-merge";
import { unitsOut } from "@/lib/mes/rules/combo-out";
import { cartonsFor, cartonsSplit, perCartonOf } from "@/lib/mes/rules/carton-count";
import { createPallet, listPallets, mergePallets, palletMergeOptions, samePalletAtStation, signMergedPallet, type PalletLabel } from "@/lib/mes/pallet-api";
import { listFloorPrinters, printerIn, printerOptionLabel, printersFor, type StationPrinter, cancelLabelPrints } from "@/lib/mes/printer-api";
import { fmtDate, fmtDateTime, fmtTime } from "@/lib/mes/rules/dates";
import { answerBreak, type BreakPlan } from "@/lib/mes/api/machine-break";
import { dueBreak, type BreakAnswer, type BreakKind } from "@/lib/mes/rules/machine-break";
import { cutMultipliesAt, cutStepOf, splitStepOf } from "@/lib/mes/rules/rework";
import { qtyShown, stepUnit, unitJobOf } from "@/lib/mes/rules/qty-unit";
import { asksSinceWhen, reportOnly, shipWait, SINCE_BACK_DEFAULT, SINCE_BACK_MAX, SINCE_STEP, sinceAt, sinceBack, sinceHeld, sinceSlider } from "@/lib/mes/rules/station-print";
import { wakePrintAgents } from "@/lib/mes/print-agent";
import { useT } from "@/lib/i18n";
import { getOffset, serverNow, skewParts, skewWarn, startServerClock, subscribe, runElapsed } from "@/lib/server-clock";
import { detailsText } from "@/lib/i18n/details";
import { TimeInput } from "@/components/date-input";

/** התחנה שאחרי השלב הפעיל; undefined: תחנה אחרונה */
function nextStepCenter(wo: { steps: { seq: number; centerId: string }[] } | null | undefined, step: { seq: number } | null | undefined): string | undefined {
  return wo && step ? wo.steps.find((s) => s.seq === step.seq + 1)?.centerId : undefined;
}

export const Route = createFileRoute("/_app/station/$woId")({
  // מה שלא בכתובת לא נוסף אליה: בלי זה כל פתיחה ישירה עברה הפניה (307) וסיבוב נוסף לשרת
  validateSearch: (search: Record<string, unknown>): { machineId?: string; center?: string } => ({
    ...(typeof search.machineId === "string" ? { machineId: search.machineId } : {}),
    // התחנה שנכנסים ממנה (מהתור): פקע שעומדת בכמה תחנות נפתחת בחלק של התחנה הזו
    ...(typeof search.center === "string" && search.center ? { center: search.center } : {}),
  }),
  component: StationPage,
});

/** הרגע לפי שעון השרת (lib/server-clock.ts), לא שעון ה־PC: תחנות ישנות עם שעון לא מכוון */
function useNow() {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const t = window.setInterval(() => setNow(serverNow()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/** הפרש שעון המחשב מהשרת (מתעדכן אחרי כל מדידה) */
function useClockSkew(): number {
  const [skew, setSkew] = useState(getOffset());
  useEffect(() => {
    const stop = startServerClock();
    const off = subscribe(() => setSkew(getOffset()));
    return () => {
      off();
      stop();
    };
  }, []);
  return skew;
}

/**
 * זמן הפעולה והשעה: רק החלק הזה מתעדכן כל שנייה. קודם השעון היה במסך כולו, וכל המסך (כ־1,500 שורות) צויר מחדש כל שנייה —
 * מורגש בטאבלטים הישנים ברצפה (ביצועים, בעלים 7.11)
 */
function RunClock({ startedAt }: { startedAt?: string }) {
  const now = useNow();
  const run = startedAt ? runElapsed(new Date(startedAt).getTime(), now) : null;
  return (
    <>
      <p className="font-mono text-3xl font-bold">{run ? run.text : "0:00:00"}{run?.odd ? <span title="⚠" className="ms-2 text-risk-ink"> ⚠</span> : null}</p>
      <p className="mt-1 text-sm text-muted">{clock(now)}</p>
    </>
  );
}

function clock(now: number) {
  return fmtDateTime(new Date(now));
}

/** שעון המחשב רחוק מהשרת (מעל 2 דקות): הזמנים באתר לפי השרת, וגם ה־QR של שעון הנוכחות תלוי בשעון המחשב */
function ClockSkewWarning() {
  const { t } = useT();
  const skew = useClockSkew();
  if (!skewWarn(skew)) return null;
  const { n, unit } = skewParts(skew);
  return (
    <p role="alert" className="rounded border border-line bg-risk p-2 text-sm font-bold text-risk-ink">
      ⚠ {t("st.clockSkew", { diff: t(`st.skew.${unit}`, { n }) })}
    </p>
  );
}

/** הדפסה בתחנה: מה נפתח מהכפתור */
/** palletRun: משטח לפי נתוני המשטח — המדבקות, המשטח והשילוט בלחיצה אחת (בעלים 6.11) */
type PrintFor = "pallet" | "labels" | "palletRun";

/** יח׳ בקרטון שרשומות בנתוני האריזה של הפקע. 0 = לא רשום */
function packedOf(view: StationView | null) {
  return perCartonOf(view?.pack?.fields.perCarton || view?.wo.centerTraits.pack?.perCarton || view?.wo.centerTraits.glue?.perCarton);
}

function StationPage() {
  /** מנהל רואה בשאילתא את "ביטול צעד אחורה" על התנועה האחרונה (מה שאפשר לבטל) */
  const profile = useProfile();
  const manager = profile.role === "manager";
  // ביטול מדבקות שממתינות: אדמיניסטרציה, ייצור, בעלים (בעלים 8.11)
  const canCancelPrint = hasRole(profile, "admin", "production");
  const { woId } = Route.useParams();
  const { machineId: pickedMachine = "", center: enteredAt = "" } = Route.useSearch();
  const navigate = useNavigate();
  const { t, center: centerLabel, server, value, dir } = useT();
  const unitLabel = (u: string) => t(u === "sheets" ? "unit.sheets" : "unit.units");
  const [view, setView] = useState<StationView | null>(null);
  const [error, setError] = useState("");
  const [machineId, setMachineId] = useState("");
  const [busy, setBusy] = useState(false);
  const [palletOpen, setPalletOpen] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);
  const [scrapOpen, setScrapOpen] = useState(false);
  /** איחוד משטח: המשטחים האחרים של הפקע שממתינים בתחנה, ומה שסומן בחלון */
  const [mergeHere, setMergeHere] = useState<{ id: string; woNo: string; qty: number; onMachine: boolean; blocked: string }[]>([]);
  const [mergePick, setMergePick] = useState<string[] | null>(null);
  // "שלט נוסף על אותו משטח" (the owner 13.12): a pallet of this job and another job's pallet on one physical pallet
  const [sameOpen, setSameOpen] = useState(false);
  const [transferQty, setTransferQty] = useState(0);
  const [copies, setCopies] = useState(1);
  const [printerId, setPrinterId] = useState("");
  const [printers, setPrinters] = useState<StationPrinter[]>([]);
  /** "ממתי בעבודה": הדפסה בלי SETUP — מה לפתוח אחרי שעונים (משטח / מדבקות) */
  const [sinceFor, setSinceFor] = useState<"" | PrintFor>("");
  /** חלון התווית: הסיבה שלא הופק (בתוך החלון, לא מאחוריו), ואישור מנהל לדווח מעל היתרה */
  const [labelError, setLabelError] = useState("");
  /** משטח שרוקן את התחנה: כמה חלונות עוד פתוחים (שלט, מיקום המבלט) לפני שחוזרים לרשימת הפקעות של התחנה */
  const leaveAfter = useRef(0);
  /** שלט הפקע של קדם־דפוס בהדפסה: כשהחלון נסגר — חוזרים לתור */
  const afterSign = useRef(false);
  /** תוויות מיכל ידניות הופקו: כשחלון המדבקות נסגר — "לקדם את המתויגים?" (בעלים 17.11, 1003380/1/1) */
  const askAdvance = useRef(false);
  /** שליחה שנכשלה פותחת שוב את חלון המדבקות: השאלה נסגרת, ועולה אחרי הניסיון הבא */
  const labelsRetry = useRef(false);
  /** המדבקות האחרונות הן ידניות ("מדבקות בלי משטח"), לא של משטח לפי נתוני המשטח */
  const labelsManual = useRef(false);
  const advanceCancel = useRef<null | (() => void)>(null);
  const [palletError, setPalletError] = useState("");
  const [boxQty, setBoxQty] = useState(0);
  const [boxTotal, setBoxTotal] = useState(0);
  /** היח׳ בקופסה שונות מאריזת ה־DOT (או של המק״ט): לכל ה־DOT, או רק לפקע הזו */
  const [labelAsk, setLabelAsk] = useState<PackAsk | null>(null);
  const [boxed, setBoxed] = useState(0);
  /** auto: מדבקות של משטח לפי נתוני המשטח — נשלחות מיד למדפסת של התחנה */
  const [stickers, setStickers] = useState<{ boxes: BoxSticker[]; why?: string; auto?: boolean; printerId?: string } | null>(null);
  /** מדבקות לפי משטח: החלון הפתוח (נתוני משטח / אחרון חלקי / עצירה / פחת), והשאלה של ה־DOT על יח׳ בקרטון */
  const [palletDlg, setPalletDlg] = useState<"" | "setup" | "last" | "stop" | "scrap">("");
  const [setupAsk, setSetupAsk] = useState<PackAsk | null>(null);
  const [setupError, setSetupError] = useState("");
  /** תווית לפי בקשת הלקוח (בעלים 6.11): התבנית השמורה ללקוח / לפריט, והחלון שלה */
  const [labelTpl, setLabelTpl] = useState<LabelTemplateView | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  /** משטח עם תווית לפי בקשת הלקוח מחכה לאישור אחרי תצוגה מקדימה. qty: משטח אחרון חלקי */
  const [confirmRun, setConfirmRun] = useState<{ qty?: number } | null>(null);
  /** מה קורה עם המדבקות שנשלחו: שורה משלה, שלא דורסת הודעות אחרות ולא נמחקת בפעולה הבאה */
  const [printNote, setPrintNote] = useState("");
  const printDone = useRef<ReturnType<typeof setTimeout> | null>(null);
  function notePrint(text: string, finished = false) {
    if (printDone.current) clearTimeout(printDone.current);
    setPrintNote(text);
    if (finished) printDone.current = setTimeout(() => setPrintNote(""), 8000);
  }
  const [panel, setPanel] = useState<"" | "job" | "ask">("");
  /** פנטונים של הפקע (בתחנת ההדפסה): פורמולות, יתרה, ושאלת "כמה חזר" בסיום */
  const [pantones, setPantones] = useState<JobPantone[]>([]);
  const [returnAsk, setReturnAsk] = useState(false);
  /** שאילתא: כרטיס הפריט המלא (זהות, יח׳ במבלט, פקע מקושרת, כמויות, תחנות), והתנועות בתוכו */
  const [card, setCard] = useState<JobCard | null>(null);
  const [scrapReason, setScrapReason] = useState("הדפסה");
  const [scrapAdd, setScrapAdd] = useState(0);
  const [pallets, setPallets] = useState<PalletLabel[]>([]);
  /** חלון הדפסת השלט: שחזור (בחירה מהרשימה) או משטח שנוצר עכשיו */
  /** next: עוד שלטים אחרי זה (בנים של קומבינציה שיצאה מהשטאנץ). leave: אחרי האחרון יוצאים מהפקע */
  const [signs, setSigns] = useState<null | { fresh?: { pallet: PalletLabel; copies: number; printerId: string }; next?: PalletLabel[]; leave?: boolean }>(null);
  /** שאלת איחוד משטחים שמחכה לתשובת העובד */
  const [mergeAsk, setMergeAsk] = useState<null | { text: string; title: string; yes: string; no: string; cancel?: string; resolve: (yes: boolean | null) => void }>(null);
  /** yes ריק: בלי הכפתור הזה. cancel: כפתור שלישי, והתשובה null */
  const askThree = (text: string, labels: { title: string; yes: string; no: string; cancel: string }) => new Promise<boolean | null>((resolve) => setMergeAsk({ text, ...labels, resolve }));
  const askMerge = (text: string, labels: { title: string; yes: string; no: string } = { title: t("st.mergeTitle"), yes: t("st.mergeYes"), no: t("st.mergeNoBtn") }) =>
    new Promise<boolean>((resolve) => setMergeAsk({ text, ...labels, resolve: (yes) => resolve(Boolean(yes)) }));
  function answerMerge(yes: boolean | null) {
    mergeAsk?.resolve(yes);
    setMergeAsk(null);
  }

  function chooseMachine(data: StationView, current = "") {
    return (
      data.wo.activeRun?.machineId ||
      current ||
      (pickedMachine && data.machines.some((m) => m.id === pickedMachine) ? pickedMachine : data.machines[0]?.id || "")
    );
  }

  /** פקע שעמדה בכמה תחנות ופוצלה: עוברים לחלק של התחנה הזו (חזרה אחורה לא מחזירה לכאן) */
  function moveTo(id: string) {
    void navigate({ to: "/station/$woId", params: { woId: id }, search: pickedMachine ? { machineId: pickedMachine } : {}, replace: true });
  }

  /** הפקע כמו שהיא עכשיו בשרת. null: לא נקראה (ההודעה כבר על המסך), או שהמסך עובר לחלק אחר שלה */
  async function readView(): Promise<StationView | null> {
    const res = await getStation({ data: { woId, center: enteredAt } });
    if (!res.ok) {
      setError(server(res.error));
      return null;
    }
    if (res.data.goTo) {
      moveTo(res.data.goTo);
      return null;
    }
    setView(res.data);
    setError("");
    setMachineId((cur) => chooseMachine(res.data, cur));
    return res.data;
  }

  async function load() {
    // הכל מגיע עם getStation: קריאה אחת אחרי כל פעולה, לא ארבע (ביצועים, בעלים 7.11)
    const fresh = await readView();
    if (!fresh) return null;
    setPallets(fresh.pallets);
    setBoxed(fresh.boxed);
    setMergeHere(fresh.mergeHere);
    return fresh;
  }

  async function doMerge() {
    if (!mergePick?.length) return;
    // משטח שעל מכונה — אליו מתחברים (הוא ממשיך לרוץ); הפתוח במסך נסגר לתוכו וחוזרים לרשימת התחנה
    const onMachine = mergeHere.find((m) => mergePick.includes(m.id) && m.onMachine);
    const target = onMachine ? onMachine.id : woId;
    const from = onMachine ? [woId, ...mergePick.filter((id) => id !== onMachine.id)] : mergePick;
    setBusy(true);
    const res = await mergePallets({ data: { woId: target, from } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    setMergePick(null);
    // משטח קומבינציה: הכמות השתנתה, והעובד בוחר אם צריך שלט חדש (בעלים 10.11: "לא תמיד צריך")
    if (res.data.combo) {
      const print = await askThree(t("st.mergeSignAsk", { qty: heNum(res.data.qty) }), { title: t("st.mergeSignTitle"), yes: t("st.mergeSignYes"), no: t("st.mergeSignNo"), cancel: t("common.cancel") });
      if (print) {
        const made = await signMergedPallet({ data: target });
        if (!made.ok) setError(server(made.error));
        else {
          if (onMachine) afterSign.current = true;
          else await load();
          setSigns({ fresh: { pallet: made.data.sign, copies: 1, printerId: made.data.printerId } });
          if (!onMachine) setError(t("st.mergeDone", { list: res.data.merged.map((m) => `${heNum(m.qty)} ← ${m.woNo}`).join(", "), qty: heNum(res.data.qty) }));
          return;
        }
      }
    }
    if (onMachine) return stayOnMachine();
    await load();
    setError(t("st.mergeDone", { list: res.data.merged.map((m) => `${heNum(m.qty)} ← ${m.woNo}`).join(", "), qty: heNum(res.data.qty) }));
  }

  useEffect(() => {
    let live = true;
    getStation({ data: { woId, center: enteredAt } })
      .then((res) => {
        if (!live) return;
        if (!res.ok) {
          setError(server(res.error));
          return;
        }
        if (res.data.goTo) return moveTo(res.data.goTo);
        setView(res.data);
        setMachineId(chooseMachine(res.data));
        setPallets(res.data.pallets);
        setMergeHere(res.data.mergeHere);
        setBoxed(res.data.boxed);
        void listFloorPrinters().then((list) => {
          if (live && list.ok) {
            setPrinters(list.data);
            setPrinterId((cur) => printerIn(printersFor(list.data, "sign"), cur, res.data.machinePrinters[chooseMachine(res.data)]?.sign?.id ?? res.data.printer?.id));
          }
        });
      })
      .catch(() => {
        if (live) setError(t("st.loadFail"));
      });
    return () => {
      live = false;
    };
  }, [woId]);

  const wo = view?.wo;
  const step = wo?.steps.find((s) => s.status === "active");
  const run = wo?.activeRun;
  const lastStep = wo && step ? step.seq === Math.max(...wo.steps.map((s) => s.seq)) : false;
  const atPrint = step?.centerId === "print";
  const loadPantones = () => {
    if (!atPrint) return setPantones([]);
    void jobPantones({ data: woId }).then((res) => (res.ok ? setPantones(res.data) : setPantones([])));
  };
  useEffect(loadPantones, [woId, atPrint]);
  /** שטאנץ: שאלות המבלט — מידה סכין שונה בפקעות עם ה־DOT, ומיקום (נשאל בסיום) */
  const atDie = step?.centerId === "die";
  const [dieAsks, setDieAsks] = useState<DieAsks | null>(null);
  const loadDieAsks = () => {
    if (!atDie) return setDieAsks(null);
    void getDieAsks({ data: woId }).then((res) => setDieAsks(res.ok ? res.data : null));
  };
  useEffect(loadDieAsks, [woId, atDie]);
  /** חלון "איפה המבלט" בסיום השטאנץ; then — מה קורה אחרי תשובה / "אחר כך" (סיום השלב, או כלום כשהשלב כבר נסגר) */
  /** closed: הפקע כבר נסגרה (משטח עם כל היתרה), ו"ביטול" רק מדלג על השאלה */
  const [locAsk, setLocAsk] = useState<null | { then: () => void; closed?: boolean }>(null);
  /** סיום בשטאנץ: שאלת המיקום נבדקת ברגע הסיום (אולי בינתיים נקבע מקום במחסן המבלטים) */
  async function askLocationThen(then: () => void, closed = false, onlyMissing = false) {
    const res = await getDieAsks({ data: woId });
    const asks = res.ok ? res.data : null;
    setDieAsks(asks);
    if (asks?.location && (!onlyMissing || asks.location.missing)) setLocAsk({ then, closed });
    else then();
  }
  /** לפני יציאה מהשטאנץ או מהתחנה האחרונה למשלוח: בלי מיקום למבלט לא ממשיכים (בעלים 10.11; השרת בודק גם, diePlaceGate) */
  // פקע בלי שטאנץ במסלול: אין מבלט לשמור (בעלים 18.11, 1003445: "לפקע זו אין שטאנץ! מבלט לא רלוונטי")
  const placeRequired = atDie || (Boolean(view?.dieRoute) &&step?.centerId !== "ship" && (!nextStepCenter(wo, step) || nextStepCenter(wo, step) === "ship"));
  const placeFirst = (then: () => void) => (placeRequired ? void askLocationThen(then, false, true) : then());

  /** קידום יתרה / למחסן. בהדפסה עם פנטון — קודם "כמה קילו חזר" (returned), ונרשם אחרי שהשלב נסגר */
  async function finishNow(returned: { label: string; kg: number; took: boolean }[] = []) {
    setBusy(true);
    setError("");
    const res = await finishStep({ data: { woId } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    if (returned.length) {
      const back = await returnPantones({ data: { woId, items: returned } });
      if (!back.ok) setError(t("st.pantoneNotSaved", { error: server(back.error) }));
    }
    setReturnAsk(false);
    // קידום יתרה מוציא שלט (בעלים 8.11): מודפס מיד, וכשנסגר — חוזרים לתור. כמו ביציאה מקדם־דפוס
    if (res.data.sign) {
      afterSign.current = true;
      setSigns({ fresh: { pallet: res.data.sign, copies: 1, printerId: res.data.printerId } });
      return;
    }
    if (res.data.signNote) showToast(server(res.data.signNote), "error");
    stayOnMachine();
  }
  const nextStep = wo && step ? wo.steps.find((s) => s.seq === step.seq + 1) : undefined;
  // קומבינציה בשטאנץ: המשטח מתחלק לבנים, ולכל בן תחנה משלו
  const comboAtDie = Boolean(wo && step && wo.parts.length > 0 && splitStepOf(wo.steps)?.id === step.id);
  const palletTo = (comboAtDie ? wo?.parts.find((p) => p.after.length)?.after[0] : undefined) ?? nextStep?.centerId;
  // בנים לתחנות שונות: אי אפשר לנקוב בתחנה אחת
  const kidsApart = comboAtDie && new Set(wo?.parts.map((p) => p.after[0] ?? palletTo)).size > 1;
  // מה שכל בן יקבל מהכמות שהוקלדה: אותו כלל כמו בשרת
  const kidsOut = comboAtDie && wo ? wo.parts.filter((p) => p.childNo) : [];
  const kidsUnits = wo ? unitsOut({ sheetUps: wo.sheetUps, sheetCut: wo.sheetCut, cutDone: Boolean(wo.cutStepId) || cutStepOf(wo.steps)?.status === "done", parts: kidsOut.map((p) => ({ childQty: p.childQty, ups: p.ups, item: p.itemCode })) }, transferQty, wo.qty + wo.boxedHere) : [];
  /** קדם־דפוס: בלי מכונה, פחת ומשטחים — כפתור אחד, והתראות על מבלט / גלופות / ראש הקמה חדשים */
  const prep = step?.centerId === "prepress";
  /** מדפסת השילוט (שלט משטח) ומדפסת המדבקות (תווית מיכל) של התחנה */
  /** מדפסת של המכונה שהעובד עליה קודמת למדפסת של השלב */
  const ownPrinter = view ? view.machinePrinters[chooseMachine(view)] : undefined;
  const printer = ownPrinter?.sign ?? view?.printer;
  const labelPrinter = ownPrinter?.label ?? view?.labelPrinter ?? null;
  /** הדפסה בלי SETUP / ריצה — רק בתחנה שדורשת SETUP; אז שואלים "ממתי בעבודה" */
  const sinceAsk = Boolean(step && asksSinceWhen(step.centerId, Boolean(run)));
  /** אריזה: בלי SETUP, הדיווח פותח את העבודה. ממתין למשלוח: לא עובדים ולא סוגרים כאן, רק משטח חדש (rules/station-print) */
  const reportHere = Boolean(step && reportOnly(step.centerId));
  const shipHere = Boolean(step && shipWait(step.centerId));
  /** משטח / מדבקות פתוחים: יש עבודה, או ש"ממתי" ישאל, או שהדיווח יפתח אותה */
  const canReport = Boolean(run) || sinceAsk || reportHere || shipHere;
  const canBox = Boolean(step && stageHasBoxLabels(step.centerId));
  useEffect(() => {
    if (!canBox) return setLabelTpl(null);
    void labelTemplate({ data: woId }).then((res) => setLabelTpl(res.ok ? res.data : null));
  }, [woId, canBox]);
  const customActive = Boolean(labelTpl?.template);
  /** מדבקה לדוגמה לחלון התבנית: הפקע הזו, קרטון אחד */
  const sampleBox = (): BoxSticker | null =>
    wo && step
      ? {
          id: "sample",
          code: "BXSAMPLE",
          boxNo: 1,
          boxCount: 10,
          qty: packedOf(view) || 100,
          unitsPerBox: packedOf(view) || 100,
          customer: wo.customer,
          orderNo: wo.orderNo,
          itemCode: wo.combCode || wo.itemCode,
          description: wo.description,
          woNo: wo.woNo,
          center: centerLabel(step.centerId),
          date: fmtDate(new Date(serverNow())),
          // כמו התווית עצמה: פרטי השורה (orders.lot), לא תקציר ההזמנה
          details: wo.lot ?? "",
          printedAt: fmtDateTime(new Date(serverNow())),
          operator: "",
          qr: wo.woNo,
          carton: view?.pack?.fields.carton && view.pack.fields.carton !== "לא" ? view.pack.fields.carton : "",
        }
      : null;
  // גיליונות עד שלב הפיצול בשטאנץ, יחידות אחריו (פקע רגילה עם יותר מיחידה בגיליון)
  // הבעלים 2.12 (COMB/0066 בשטאנץ הוצג ביח׳): היחידה רק מהכלל המשותף (rules/qty-unit.ts), גם לקומבינציה של כמה פקעות
  const unit = wo && step ? stepUnit(unitJobOf(wo), step.seq) : "units";
  const shownQty = (n: number) => {
    if (!wo || !step) return heNum(n);
    const q = qtyShown(unitJobOf(wo), step.seq, n);
    return q.approxUnits != null ? t("st.qtyWithApprox", { qty: heNum(q.qty), unit: unitLabel(q.unit), approx: heNum(q.approxUnits) }) : `${heNum(q.qty)} ${unitLabel(q.unit)}`;
  };
  const labelCount = boxQty > 0 ? Math.ceil(boxTotal / boxQty) : 0;
  const packedPer = packedOf(view);

  function openBoxes(current: StationView) {
    void wakePrintAgents().catch(() => undefined);
    setBoxTotal(0);
    // בעלים 3.11, 190437: "ברירת המחדל צריך להיות מה שרשום ולא - 1"
    setBoxQty(packedOf(current));
    setLabelAsk(null);
    setLabelError("");
    setLabelOpen(true);
  }

  async function openInquiry(id = woId) {
    setPanel("ask");
    setCard(null);
    const res = await getJobCard({ data: id });
    if (!res.ok) setError(server(res.error));
    else setCard(res.data);
  }

  async function restoreLabel() {
    setError("");
    // הרשימה עדכנית: גם משטח שנוצר הרגע
    const list = await listPallets({ data: woId });
    if (list.ok) setPallets(list.data);
    setSigns({});
  }

  function openPallet(current: StationView) {
    void wakePrintAgents().catch(() => undefined);
    setTransferQty(0);
    setCopies(1);
    setPrinterId((cur) => printerIn(printersFor(printers, "sign"), cur, current.printer?.id));
    setPalletError("");
    setPalletOpen(true);
    setError("");
  }

  /**
   * משטח / מדבקות, לפי הפקע כמו שנקראה עכשיו: אין דיווח — שואלים "ממתי בעבודה"; יש — הזמנים מדווחים, והטופס נפתח (בעלים 4.11).
   * הפקע כבר בתחנה אחרת: לא פותחים כלום, המסך כבר מראה איפה היא.
   */
  function printOrAsk(what: PrintFor, fresh: StationView) {
    const at = fresh.wo.steps.find((s) => s.status === "active");
    const here = at?.id === step?.id;
    const hasRun = Boolean(fresh.wo.activeRun);
    setSinceFor(at && here && asksSinceWhen(at.centerId, hasRun) ? what : "");
    // ממתין למשלוח: משטח חדש בלי לעבוד על הפקע (פקע ישנה שעומדת כולה במשלוח), בלי SETUP
    if (here && !hasRun && at && shipWait(at.centerId) && what === "pallet") return openPallet(fresh);
    if (!here || !hasRun) return;
    if (what === "pallet") openPallet(fresh);
    else if (what === "palletRun") askPallet(fresh);
    else openBoxes(fresh);
  }

  /** תווית לפי בקשת הלקוח: קודם תצוגה מקדימה ואישור (בעלים 6.11). אחרת — משטח מיד */
  function askPallet(_current: StationView, qty?: number) {
    setPalletDlg("");
    // בכל לחיצה: להדפיס או לא ובאיזו מדפסת (בעלים 8.11, אחרי מדבקות שנשלחו בטעות). ברירת המחדל מדפסות התחנה
    setConfirmRun({ qty });
  }

  /**
   * משטח לפי נתוני המשטח (בעלים 6.11): "כל לחיצה תוציא את סט המדבקות הבא ואת שילוט המשטח - אין צורך להכניס כמות".
   * המדבקות של המשטח (המספור ממשיך), המשטח עצמו לשלב הבא, והשילוט שלו. qty: משטח אחרון חלקי; בלי — משטח מלא, או מה שנשאר.
   */
  async function runPallet(current: StationView, qty?: number, choice?: PalletPrintChoice) {
    const plan = palletPlan(current.pack?.fields);
    const here = current.wo.qty + current.wo.boxedHere;
    if (!plan || here < 1) return;
    // משטח חלקי שהוקלד: הכמות שהוקלדה היא מה שנרשם. מעל מה שבתחנה — אותה שאלת דיווח־יתר כמו משטח מלא; לא מקצצים בשקט
    let take = Math.min(qty ?? plan.perPallet, here);
    let over: { overOk: boolean; overReject: boolean } = { overOk: false, overReject: false };
    if (qty !== undefined && qty > here) {
      setBusy(true);
      const opt = await palletMergeOptions({ data: { woId, qty } });
      setBusy(false);
      if (!opt.ok) return setError(server(opt.error));
      const o = opt.data.overrun;
      // a later station (pack) over-reports against what arrived, like the first station against what was opened. This flow does not merge
      if (!o || opt.data.takes.length) return setError(t("st.noMergeJobs", { qty: heNum(here) }));
      const vars = { qty: heNum(qty), opened: heNum(o.opened), over: heNum(o.over), pct: o.pct, capped: heNum(o.capped), drop: heNum(o.over) };
      const answer = o.ask ? await askThree(t(o.first ? "st.overText" : "st.overTextHere", vars), { title: t(o.first ? "st.overTitle" : "st.overTitleHere"), yes: t("st.overYes"), no: t("st.overNo", { qty: heNum(o.capped) }), cancel: t("common.cancel") }) : true;
      if (answer === null) return;
      const pick = partialTake(qty, here, current.wo.boxedHere, o, answer);
      over = { overOk: answer, overReject: pick.reject };
      take = pick.take;
      if (take < 1) return setError(server("לא נשארה כמות עד הכמות שנפתחה"));
    }
    // לחיצה אחת, בלי חלון: המדפסת של המכונה שעובדים עליה עכשיו. מה שנבחר בפתיחת הדף היה של מכונה אחרת (בעלים 8.11, 191892/1: השלט יצא במדפסת הקמה)
    const signPrinter = printerIn(printersFor(printers, "sign"), choice?.signPrinterId, current.machinePrinters[chooseMachine(current)]?.sign?.id, current.printer?.id, printerId);
    const printLabels = choice?.printLabels ?? true;
    const printSign = choice?.printSign ?? true;
    if ((printLabels && !labelPrinter && !choice?.labelPrinterId) || (printSign && !signPrinter)) return setError(t("pr.missingPrinter"));
    void wakePrintAgents().catch(() => undefined);
    setPalletDlg("");
    setBusy(true);
    setError("");
    try {
      // מה שכבר קיבל מדבקה (לחיצה קודמת שהמשטח שלה לא נוצר) לא מקבל שוב: המשטח לוקח קודם ממנו
      // מדבקות מיכל לפי כמות המשטח שנרשמת, גם מעל מה שבתחנה אחרי אישור (palletLabels; the owner 8.12, 191728/1: 6,130 = 24 × 250 + 130, לא 5,100)
      // השרת מחשב מה מתייגים מכמות המשטח (palletQty) ומה שמתויג במסד עכשיו: מסך שלא התרענן אחרי ביטול משטח לא מתייג שוב (1003511/1, 13.12)
      const toLabel = palletLabels({ take, boxed: current.wo.boxedHere, qty: current.wo.qty, labelsSoFar: current.outHere.labels, perCarton: plan.perCarton }).qty;
      if (toLabel > 0) {
        const made = await createBoxLabels({ data: { woId, totalQty: toLabel, palletQty: take, unitsPerBox: plan.perCarton, spool: false, series: true, overOk: take > here } });
        if (!made.ok) return setError(server(made.error));
        labelsManual.current = false;
        if (printLabels && made.data.boxes.length) setStickers({ boxes: made.data.boxes, auto: true, printerId: choice?.labelPrinterId });
      }
      // labelled: השרת מוודא שהתוויות שבתחנה מכסות את כל המשטח, אחרת לא נרשם משטח שהשלט והתוויות שלו לא מסכימים
      const res = await createPallet({ data: { woId, qty: take, copies: 1, withLogo: true, print: printSign, kind: "split", printerId: signPrinter, labelled: true, ...over } });
      if (!res.ok) return setError(server(res.error));
      await afterPallet(res, printSign, [], signPrinter);
      // משטח אחרון חלקי שהשאיר כמות בתחנה: "הכמות הסתיימה?"
      if (qty !== undefined && res.data.remain > 0) setPalletDlg("stop");
    } finally {
      setBusy(false);
    }
  }

  async function savePalletPlan(values: { perCarton: number; perLayer: number; layers: number }, scope?: "dot" | "job") {
    setBusy(true);
    setSetupError("");
    const res = await savePackData({
      data: { woId, values: { perCarton: String(values.perCarton), perLayer: String(values.perLayer), layers: String(values.layers), cartonsPerPallet: String(values.perLayer * values.layers) }, scope },
    });
    setBusy(false);
    if (!res.ok) return setSetupError(server(res.error));
    if (res.data.ask) return setSetupAsk(res.data.ask);
    setSetupAsk(null);
    setPalletDlg("");
    await load();
  }

  /** עצירה, ממשיכים בכניסה הבאה: המכונה מתפנה, ההתקדמות נגזרת ממה שכבר יצא */
  async function stopForNow(text = t("pr.continued")) {
    setPalletDlg("");
    if (run) {
      setBusy(true);
      const res = await clearRun({ data: woId });
      setBusy(false);
      if (!res.ok) return setError(server(res.error));
    }
    setError(text);
    stayOnMachine();
  }

  /** הכמות הסתיימה: מה שנשאר בתחנה כפחת — הפקע נסגרת (reportScrap) */
  async function scrapRest(reason: string) {
    if (!wo) return;
    setBusy(true);
    const res = await reportScrap({ data: { woId, qty: wo.qty + wo.boxedHere, reason, closeRest: true } });
    setBusy(false);
    // החלון נסגר גם בכישלון: הסיבה כתובה על המסך שמאחוריו
    setPalletDlg("");
    if (!res.ok) return setError(server(res.error));
    if (res.data.closed) return stayOnMachine();
    await load();
  }

  /**
   * המסך לא מתרענן לבד, ודיווח נפתח גם ממכשיר אחר: לפני ששואלים "ממתי בעבודה" קוראים מהשרת מה יש עכשיו.
   * דיווח פתוח כבר על המסך: הטופס נפתח מיד, בלי קריאה. זו הפעולה הכי תכופה ברצפה (בעלים 3.11: "יש איטיות בהדפסה של המדבקות").
   */
  /**
   * אריזה (בעלים 17.11: "אין מכונות - לא צריך SETUP וכו - רק דיווחים"): הדיווח הראשון פותח את העבודה לבד, בלי SETUP ובלי "ממתי".
   * מחזיר את הפקע כמו שהיא אחרי הפתיחה; null — לא נפתחה (ההודעה כבר על המסך)
   */
  async function openReport(current: StationView): Promise<StationView | null> {
    if (current.wo.activeRun) return current;
    const res = await startSetup({ data: { woId, machineId: chooseMachine(current, machineId), report: true } });
    if (!res.ok) {
      setError(server(res.error));
      return null;
    }
    return load();
  }

  /** פעולה שצריכה עבודה פתוחה: באריזה נפתחת לבד, בכל תחנה אחרת — כמו קודם */
  async function withReport(then: () => void) {
    if (run || !reportHere || !view) return then();
    setBusy(true);
    setError("");
    try {
      if (await openReport(view)) then();
    } finally {
      setBusy(false);
    }
  }

  async function printFrom(what: PrintFor) {
    if (view?.wo.activeRun) return printOrAsk(what, view);
    setBusy(true);
    setError("");
    try {
      let fresh = await readView();
      const at = fresh?.wo.steps.find((s) => s.status === "active");
      if (fresh && at && !fresh.wo.activeRun && reportOnly(at.centerId)) fresh = await openReport(fresh);
      if (fresh) printOrAsk(what, fresh);
    } catch {
      setError(t("st.loadFail"));
    } finally {
      setBusy(false);
    }
  }

  async function submitPallet(print: boolean, logo: boolean) {
    if (!wo) return;
    if (transferQty < 1) {
      setPalletError(t("st.enterQty"));
      return;
    }
    if (print && !printerId) {
      setPalletError(t("st.choosePrinter"));
      return;
    }
    setPalletError("");
    setError("");
    // משטח גדול מהמשטח שנקלט: ההפרש מהתת־פק״עות הבאות בתחנה. שאלה על כל אחת; דחייה עוצרת שם
    let qty = transferQty;
    const merge: string[] = [];
    const from: string[] = [];
    let overOk = false;
    // מה שיש בתחנה: היתרה, ועוד מה שכבר קיבל תווית מיכל
    const here = wo.qty + wo.boxedHere;
    if (transferQty > here) {
      setBusy(true);
      const opt = await palletMergeOptions({ data: { woId, qty: transferQty } });
      setBusy(false);
      if (!opt.ok) {
        setPalletError(server(opt.error));
        return;
      }
      // התחנה הראשונה: לא איחוד — תקרה של הכמות שנפתחה. עד 10% מעליה עובר בלי שאלה; מעל — מאשרים, דחייה = בגובה הכמות שנפתחה
      const over = opt.data.overrun;
      if (over && !opt.data.takes.length) {
        // דחייה לא מבטלת את הדיווח: נוצר משטח בגובה הכמות שנפתחה ועובר לתחנה הבאה; רק מה שמעליה נזרק
        // מעל 10%: אזהרה, ומי שבתחנה מאשר — עובד או מנהל (בעלים 16.11: "גם עובד יכול, תתן אזהרה לפני")
        const overVars = { qty: heNum(transferQty), opened: heNum(over.opened), over: heNum(over.over), pct: over.pct, capped: heNum(over.capped), drop: heNum(over.over) };
        const answer = over.ask
          ? await askThree(t(over.first ? "st.overText" : "st.overTextHere", overVars), { title: t(over.first ? "st.overTitle" : "st.overTitleHere"), yes: t("st.overYes"), no: t("st.overNo", { qty: heNum(over.capped) }), cancel: t("common.cancel") })
          : false;
        if (answer === null) return;
        const overOk = answer;
        setBusy(true);
        const res = await createPallet({
          data: { woId, qty: transferQty, copies, withLogo: logo, print, kind: "split", printerId, overOk, overReject: over.ask && !overOk },
        });
        setBusy(false);
        await afterPallet(res, print, []);
        return;
      }
      if (!opt.data.takes.length) {
        setPalletError(t("st.noMergeJobs", { qty: heNum(here) }));
        return;
      }
      // שאלה על כל תת־פק״ע בנפרד, לפי הסדר; על הבאה רק אחרי אישור הקודמת. דחייה עוצרת שם — משטח ממה שכבר אושר
      const steps = await askMergeSteps(here, transferQty, opt.data.takes, opt.data.short, (q) =>
        askMerge(
          (q.index === 0 ? t("st.mergeFirst", { qty: heNum(transferQty), need: heNum(q.need), no: wo.woNo, have: heNum(here) }) : t("st.mergeMore", { need: heNum(q.need) })) +
            t("st.mergeAsk", { take: heNum(q.take.take), from: q.take.woNo, has: heNum(q.take.qty) }) +
            (q.lastShort ? t("st.mergeShort", { short: heNum(q.lastShort), qty: heNum(transferQty - q.lastShort) }) : "") +
            t("st.mergeNo", { qty: heNum(transferQty - q.need) }),
        ),
      );
      qty = steps.qty;
      merge.push(...steps.merge);
      from.push(...steps.taken.map((x) => t("st.mergeFrom", { take: heNum(x.take), from: x.woNo })));
      // every donor taken and still short: the rest is an over-report against what arrived (+ the donors), same question
      if (over && steps.merge.length === opt.data.takes.length && qty < transferQty) {
        const overVars = { qty: heNum(transferQty), opened: heNum(over.opened), over: heNum(over.over), pct: over.pct, capped: heNum(over.capped), drop: heNum(over.over) };
        const answer = over.ask ? await askThree(t("st.overTextHere", overVars), { title: t("st.overTitleHere"), yes: t("st.overYes"), no: t("st.overNo", { qty: heNum(over.capped) }), cancel: t("common.cancel") }) : true;
        if (answer === null) return;
        if (answer) {
          qty = transferQty;
          overOk = true;
        }
      }
    }
    setBusy(true);
    const res = await createPallet({
      data: { woId, qty, copies, withLogo: logo, print, kind: "split", printerId, merge, overOk },
    });
    setBusy(false);
    await afterPallet(res, print, from);
  }

  async function afterPallet(res: Awaited<ReturnType<typeof createPallet>>, print: boolean, from: string[], signPrinterId = printerId) {
    if (!res.ok) {
      setPalletError(server(res.error));
      return;
    }
    setPalletOpen(false);
    const kids = res.data.signs ?? [];
    // משטח מעורב (הבעלים 13.12, סקיצה 1): הסוגים שממשיכים יחד יוצאים על שלט אחד; בן שממשיך לתחנה אחרת — בשלט משלו
    const mixedSign = res.data.mixedSign;
    const toPrint = mixedSign ? [mixedSign, ...kids.filter((s) => s.groupId !== mixedSign.id)] : kids;
    const moved =
      t("st.moved", { no: res.data.palletNo, qty: heNum(res.data.qty), to: kids.length ? [...new Set(kids.map((s) => server(s.toCenter)))].join(" / ") : server(res.data.toCenter), merged: from.length ? t("st.movedMerged", { list: from.join(", ") }) : "", left: heNum(res.data.remain) }) +
      (kids.length ? t("st.movedKids", { list: kids.map((s) => `${s.woNo} · ${heNum(s.qty)} → ${server(s.toCenter)}`).join(", ") }) : "") +
      (mixedSign ? t("st.movedMixed", { n: mixedSign.mixed?.length ?? 0, to: server(mixedSign.toCenter) }) : "");
    // אין מדפסת לתחנה: המשטח נרשם בכל מקרה, והשלט מודפס אחר כך משחזור שלט (the owner 9.12: ההדפסה לא עוצרת עבודה)
    const sent = print ? ` ${res.data.printerName}` : signPrinterId ? "" : ` ${t("st.noPrinterLater")}`;
    // השלט מצויר במסך ונשלח לסוכן ההדפסה (מדבקות — תווית 62 מ״מ, משרדית — A4)
    if (print) setSigns(toPrint[0] ? { fresh: { pallet: toPrint[0], copies, printerId: signPrinterId }, next: toPrint.slice(1), leave: res.data.remain === 0 } : { fresh: { pallet: res.data, copies, printerId: signPrinterId } });
    if (res.data.remain === 0) {
      setError(`${moved}${sent}`);
      // לא נשאר כלום בתחנה: הפקע נסגרת כאן וחוזרים לבחירת פקע בתחנה — אחרי השלט (אם מודפס) ושאלת מיקום המבלט (בשטאנץ)
      leaveAfter.current = (print ? 1 : 0) + 1;
      if (atDie) void askLocationThen(oneDone, true);
      else oneDone();
      return;
    }
    await load();
    setError(`${moved}${sent}`);
  }

  async function submitLabel(packScope?: "dot" | "job") {
    if (!wo) return;
    if (boxTotal < 1) {
      setLabelError(t("st.enterTotal"));
      return;
    }
    if (boxQty < 1) {
      setLabelError(t("st.enterPerBox"));
      return;
    }
    // לפני ששומרים אריזה: אותו גבול כמו בשרת, כדי שטעות הקלדה לא תשנה את נתוני האריזה
    if (labelCount > 200) {
      setLabelError(server("יותר מדי מדבקות בבת אחת. הקטינו את הכמות או הגדילו את היחידות בקופסה"));
      return;
    }
    const over = boxTotal > wo.qty;
    if (over) {
      setLabelError(t("st.overBalance", { qty: heNum(boxTotal), left: heNum(wo.qty), over: heNum(boxTotal - wo.qty) }));
      return;
    }
    setLabelError("");
    setBusy(true);
    // בעלים 3.11: "שינוי בתווית המיכל ישנה את נתוני האריזה לפקע זו". אותם כללים כמו בעריכת נתוני האריזה, בהדבקה ובאריזה
    if (view?.pack && boxQty !== packedPer) {
      const saved = await savePackData({ data: { woId, values: { perCarton: String(boxQty) }, scope: packScope } });
      if (!saved.ok || saved.data.ask) {
        setBusy(false);
        if (!saved.ok) setLabelError(server(saved.error));
        else setLabelAsk(saved.data.ask);
        return;
      }
    }
    setLabelAsk(null);
    const res = await createBoxLabels({ data: { woId, totalQty: boxTotal, unitsPerBox: boxQty, spool: false } });
    setBusy(false);
    if (!res.ok) {
      setLabelError(server(res.error));
      return;
    }
    setLabelOpen(false);
    askAdvance.current = true;
    labelsManual.current = true;
    setStickers({ boxes: res.data.boxes });
    setBoxed((cur) => cur + res.data.totalQty);
    await load();
    setError(t("st.labelsMade", { n: res.data.boxes.length, left: heNum(res.data.remain) }));
  }

  /**
   * אחרי תוויות מיכל (בעלים 17.11, 1003380/1/1: "הוצאתי 2 מדבקות, היה צריך להתקדם לתחנה ממתין למשלוח. להבא תעלה שאלה האם לקדם"):
   * מה שקיבל תווית ועוד בתחנה (boxed_here) יוצא במשטח לתחנה הבאה, עם שלט — כמו "משטח חדש". "לא": נשאר כאן, כמו עד היום
   */
  async function offerAdvance() {
    labelsRetry.current = false;
    const fresh = await readView();
    if (!fresh || labelsRetry.current) return;
    const at = fresh.wo.steps.find((s) => s.status === "active");
    const next = nextStepCenter(fresh.wo, at);
    const boxed = fresh.wo.boxedHere;
    if (!at || at.id !== step?.id || !next || boxed < 1 || shipWait(at.centerId)) return;
    const yes = await new Promise<boolean>((resolve) => {
      advanceCancel.current = () => {
        setMergeAsk(null);
        resolve(false);
      };
      setMergeAsk({
        text: t("st.advLabelsText", { qty: heNum(boxed), next: centerLabel(next), left: heNum(fresh.wo.qty) }),
        title: t("st.advLabelsTitle"),
        yes: t("st.advLabelsYes", { next: centerLabel(next) }),
        no: t("st.advLabelsNo"),
        resolve: (answer) => resolve(Boolean(answer)),
      });
    });
    advanceCancel.current = null;
    if (!yes) return;
    placeFirst(() => void palletLabelled(fresh, boxed));
  }

  async function palletLabelled(current: StationView, qty: number) {
    const signPrinter = printerIn(printersFor(printers, "sign"), current.machinePrinters[chooseMachine(current)]?.sign?.id, current.printer?.id, printerId);
    const print = Boolean(signPrinter);
    setBusy(true);
    setError("");
    const res = await createPallet({ data: { woId, qty, copies: 1, withLogo: true, print, kind: "split", printerId: signPrinter } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    await afterPallet(res, print, [], signPrinter);
  }

  /** עוד חלון של משטח שרוקן את התחנה נסגר; כשאין יותר — לרשימת הפקעות של התחנה */
  function oneDone() {
    leaveAfter.current = Math.max(0, leaveAfter.current - 1);
    if (leaveAfter.current === 0) stayOnMachine();
  }

  function stayOnMachine() {
    const centerId = step?.centerId ?? "";
    const machine = run?.machineId || pickedMachine;
    if (!centerId) {
      void navigate({ to: "/centers" });
      return;
    }
    void navigate({
      to: "/queue/$centerId",
      params: { centerId },
      search: { machineId: machine },
    });
  }

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell
      title={wo ? t("st.title", { no: `\u2068${wo.woNo}\u2069`, center: step ? centerLabel(step.centerId) : "" }) + (step?.rework ? t("st.rework") : "") : t("st.titleNone")}
      backTo={step ? "/queue/$centerId" : "/centers"}
      backParams={step ? { centerId: step.centerId } : undefined}
      backSearch={step ? { machineId: pickedMachine } : undefined}
      hint={t("st.hint")}
    >
      <div className="station-screen flex flex-1 flex-col gap-3 p-3">
        <ClockSkewWarning />
        <Note text={error} />
        <Note text={printNote} />
        {canCancelPrint && printNote && printNote !== t("st.labelsCancelled") && !printDone.current && step ? (
          <button
            type="button"
            className="w-fit rounded-lg border border-line bg-card px-3 py-2 text-sm font-semibold text-hold-ink"
            onClick={() => void cancelLabelPrints({ data: { centerId: step.centerId } }).then((res) => (res.ok ? setPrintNote(t("st.labelsCancelled")) : setError(server(res.error))))}
          >
            {t("st.cancelLabels")}
          </button>
        ) : null}
        {/* הכל מופיע יחד אחרי הטעינה (Speed Insights 18.10, CLS בטלפון): קודם הכפתורים והמכונה הופיעו לבד,
            ואז פרטי הפקע נכנסו ביניהם ודחפו את המכונה למטה; בקדם־דפוס הכפתורים גם נעלמו. בזמן הטעינה — גובה מסך, שהתחתית לא תקפוץ */}
        {!view ? (
          <p className="min-h-dvh text-sm text-muted">{t("common.loading")}</p>
        ) : (
        <div className="grid flex-1 content-start gap-3 xl:grid-cols-[320px_minmax(0,1fr)_280px]">
          <div className="grid grid-cols-2 content-start gap-2">
            {/* דווח פחת בפקע (או בפקע שממנה הגיעה): הכפתור מסומן לקריאה, והיומן בפנים (בעלים 6.11) */}
            <Tile icon={FileText} onClick={() => setPanel("job")} flag={view?.scrapReports ? t("st.scrapFlag", { n: view.scrapReports }) : ""}>{t("st.jobInstr")}</Tile>
            <Tile icon={Search} onClick={() => void openInquiry()}>{t("st.inquiry")}</Tile>
            {prep ? null : (
            <>
            {shipHere ? null : (
            <Tile icon={Trash2} disabled={busy || (!run && !reportHere)} why={!run && !reportHere ? t("st.needRun") : ""} onClick={() => void withReport(() => { setScrapAdd(wo ? wo.qty + wo.boxedHere : 0); setScrapOpen(true); })}>
              {t("st.scrap")}
            </Tile>
            )}
            <Tile icon={Printer} disabled={busy} onClick={() => void restoreLabel()}>{t("st.restoreSign")}</Tile>
            <Tile icon={Layers} disabled={busy || !canReport} why={!canReport ? t("st.needRun") : ""} onClick={() => placeFirst(() => void printFrom("pallet"))}>
              {t("st.newPallet")}
            </Tile>
            {/* מדבקות לפי משטח (בעלים 6.11): כשיש נתוני משטח, החלון הופך לכפתור "משטח חדש". בלי — "מיכל" פותח את נתוני המשטח */}
            {canBox && wo && palletPlan(view?.pack?.fields) ? (
              <PalletRunBox
                plan={palletPlan(view?.pack?.fields)!}
                here={wo.qty + wo.boxedHere}
                out={view?.outHere ?? { pallets: 0, qty: 0, labels: 0 }}
                disabled={busy || !canReport}
                why={!canReport ? t("st.needRun") : ""}
                onNext={() => placeFirst(() => (run ? askPallet(view!) : void printFrom("palletRun")))}
                onLast={() => placeFirst(() => setPalletDlg("last"))}
                onStop={() => setPalletDlg("stop")}
                onEdit={() => (setSetupAsk(null), setSetupError(""), setPalletDlg("setup"))}
              />
            ) : (
              <Tile
                icon={Tag}
                disabled={busy || !canBox}
                why={!canBox ? t("st.noLabelsHere") : ""}
                onClick={() => (setSetupAsk(null), setSetupError(""), setPalletDlg("setup"))}
              >
                {t("st.boxLabel")}
              </Tile>
            )}
            <Tile icon={Combine} disabled={busy} onClick={() => setMergePick([])}>
              {t("st.mergePallet")}
            </Tile>
            <Tile icon={Link2} disabled={busy} onClick={() => setSameOpen(true)}>
              {t("st.samePallet")}
            </Tile>
            {shipHere ? null : (
            <Tile
              primary
              icon={dir === "rtl" ? ArrowLeft : ArrowRight}
              disabled={busy || (reportHere && !run ? false : run?.phase !== "run")}
              onClick={() =>
                void withReport(() =>
                  atPrint && pantones.length
                    ? setReturnAsk(true)
                    : atDie
                      ? void askLocationThen(() => void finishNow())
                      : placeFirst(() => void finishNow()),
                )
              }
            >
              {lastStep ? t("st.toStore") : t("st.advance")}
            </Tile>
            )}
            {(shipHere || reportHere) && !run ? null : (
            <Tile
              icon={Unplug}
              disabled={busy || !run}
              onClick={() =>
                void act(async () => {
                  const res = await clearRun({ data: woId });
                  if (!res.ok) setError(server(res.error));
                })
              }
            >
              {t("st.release")}
            </Tile>
            )}
            </>
            )}
          </div>
          {wo && step ? (
            <section className="overflow-hidden rounded-xl border border-line bg-card">
              {prep ? (
                <PrepressAlerts woId={woId} info={view?.prepress ?? null} onChange={(p) => setView((cur) => (cur ? { ...cur, prepress: p } : cur))} onNote={setError} />
              ) : null}
              {atPrint ? <PantoneBox woId={woId} items={pantones} onChanged={loadPantones} onNote={setError} sheets={wo && unit === "sheets" ? wo.qty : 0} /> : null}
              {view?.dieBlock ? (
                <p role="alert" className="rounded-lg border-2 border-risk-ink/40 bg-risk px-3 py-3 text-base font-bold text-risk-ink">
                  {server(view.dieBlock)}
                </p>
              ) : null}
              {atDie && dieAsks?.knife ? <KnifeAskBox woId={woId} ask={dieAsks.knife} onDone={(text, saved) => (setError(text), saved && loadDieAsks())} /> : null}
              {view?.pack ? <MasterPackBox woId={woId} check={view.pack} onDone={(text) => void load().then(() => setError(text))} /> : null}
              {view?.pack ? (
                <PackDataBox woId={woId} check={view.pack} onSaved={(text) => void load().then(() => setError(text))} />
              ) : null}
              <Fact k={t("st.customer")} v={wo.customer} />
              {customerOrderText(wo.orderNo) ? <Fact k={t("worker.customerOrder")} v={<bdi dir="ltr">{customerOrderText(wo.orderNo)}</bdi>} /> : null}
              <Fact k={t("st.item")} v={server(wo.itemCode)} />
              <Fact k={t("st.desc")} v={server(wo.description)} />
              <Fact k={t("st.details")} v={wo.lot && !isSideLot(wo.lot) ? wo.lot : "—"} strong={Boolean(wo.lot && !isSideLot(wo.lot))} />
              {sideOf(wo) ? (
                <Fact
                  k={t("st.twoSided")}
                  v={
                    sideOf(wo) === "b"
                      ? wo.sideBShips
                        ? t("st.sideBShips", { side: t("side.b") })
                        : t("st.sideBJoins", { side: t("side.b") })
                      : wo.sideBShips
                        ? t("st.sideAAlone", { side: t("side.a") })
                        : t("side.a")
                  }
                  strong
                />
              ) : null}
              {prep ? (
                <Fact k={t("st.qtyJob")} v={shownQty(Math.max(wo.grossQty || wo.qtyOrdered || wo.qty, view?.arrivedQty ?? 0))} />
              ) : (
                <>
                  <Fact k={t("st.perHour")} v={heNum(wo.unitsPerHour)} />
                  <Fact k={t("st.qtyMake")} v={shownQty(Math.max(wo.grossQty || wo.qtyOrdered || wo.qty, view?.arrivedQty ?? 0))} />
                  <Fact k={t("st.left")} v={t("st.leftValue", { qty: shownQty(wo.qty), here: `${heNum(wo.qty + wo.boxedHere)} ${unitLabel(unit)}` })} />
                  <Fact k={t("st.boxed")} v={heNum(boxed)} />
                  {run && run.scrapQty > 0 ? <Fact k={t("st.scrapped")} v={`${heNum(run.scrapQty)} ${unitLabel(unit)}`} /> : null}
                </>
              )}
              {wo.parts.length > 0 ? (
                <Fact k={t("st.onSheet")} v={`${heNum(wo.sheetUps)} · ${wo.combCode || server(wo.itemCode)}`} />
              ) : null}
              {cutMultipliesAt(wo.steps, step?.id, wo.sheetCut, wo.cutStepId, wo.parts.length > 0 || unit === "sheets") ? (
                <Fact k={t("st.cut")} v={t("st.cutValue", { cut: heNum(wo.sheetCut), qty: heNum(wo.qty + wo.boxedHere), out: heNum((wo.qty + wo.boxedHere) * wo.sheetCut) })} strong />
              ) : null}
            </section>
          ) : (
            <div />
          )}
          {prep ? (
          <div className="grid content-start gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void (async () => {
                  setBusy(true);
                  setError("");
                  const res = await passPrepress({ data: woId });
                  setBusy(false);
                  if (!res.ok) {
                    setError(server(res.error));
                    return;
                  }
                  // שלט פקע אוטומטי ביציאה מקדם־דפוס: מודפס מיד, וכשנסגר — חוזרים לתור
                  if (res.data.sign) {
                    afterSign.current = true;
                    setSigns({ fresh: { pallet: res.data.sign, copies: 1, printerId: res.data.printerId } });
                    return;
                  }
                  if (res.data.signNote) setError(server(res.data.signNote));
                  stayOnMachine();
                })()
              }
              className="min-h-36 rounded-xl bg-run text-3xl font-extrabold text-run-ink disabled:opacity-50"
            >
              {busy ? t("st.advancing") : nextStep ? t("st.advanceTo", { center: centerLabel(nextStep.centerId) }) : t("st.finishPrepress")}
            </button>
            <p className="text-sm text-muted">{t("st.prepressNote")}</p>
          </div>
          ) : (
          <div className="grid content-start gap-2">
            <section className="rounded-xl border border-line bg-card p-3">
              <p className="text-sm text-muted">{t("st.machine")}</p>
              {run ? (
                <p className="text-2xl font-extrabold">{run.machineName}</p>
              ) : (view?.machines.length ?? 0) > 1 && !pickedMachine ? (
                <select
                  className="mt-1 h-12 w-full rounded-lg border border-line bg-card px-2 text-lg font-bold"
                  value={machineId}
                  onChange={(e) => setMachineId(e.target.value)}
                >
                  {view?.machines.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-2xl font-extrabold">{view?.machines.find((m) => m.id === machineId)?.name || "—"}</p>
              )}
              <p className="mt-3 text-sm text-muted">{t("st.runTime")}</p>
              <RunClock startedAt={run?.startedAt} />
              <p className="mt-2 text-sm">{run ? run.operatorName : t("st.waiting")}</p>
              <p className="mt-2 text-xs text-muted">{printer ? t("st.printerIs", { name: printerOptionLabel(printer) }) : t("st.noPrinter")}</p>
            </section>
            {!run && (shipHere || reportHere) ? (
              <p className="grid min-h-36 place-items-center rounded-xl border border-line bg-card p-3 text-center text-lg font-bold">
                {shipHere ? t("st.shipWaitNote") : t("st.reportOnlyNote")}
              </p>
            ) : !run ? (
              <button
                type="button"
                disabled={busy || !machineId}
                onClick={() =>
                  void act(async () => {
                    const res = await startSetup({ data: { woId, machineId } });
                    if (!res.ok) setError(server(res.error));
                  })
                }
                className="flex min-h-36 items-center justify-center gap-3 rounded-xl bg-setup text-4xl font-extrabold tracking-wide text-ink disabled:opacity-50"
              >
                {t("st.ready")}
                <Wrench className="size-8" />
              </button>
            ) : run.phase === "setup" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const res = await startRun({ data: woId });
                    if (!res.ok) setError(server(res.error));
                  })
                }
                className="min-h-36 rounded-xl bg-setup text-3xl font-extrabold text-ink"
              >
                {t("st.startRun")}
              </button>
            ) : (
              <div className="grid min-h-36 place-items-center rounded-xl bg-run text-3xl font-extrabold text-run-ink">{t("st.running")}</div>
            )}
          </div>
          )}
        </div>
        )}
      </div>
      {view?.next ? (
        <Link
          to="/station/$woId"
          params={{ woId: view.next.id }}
          search={{ machineId: pickedMachine, center: step?.centerId }}
          className="no-print mx-3 mb-3 block rounded-md border border-line bg-card px-3 py-3 text-sm"
        >
          {t("st.next", { no: view.next.woNo, customer: view.next.customer, item: server(view.next.itemCode) })}
        </Link>
      ) : null}
      {palletOpen && wo ? (
        <div className="no-print fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <div className="w-full max-w-lg overflow-hidden rounded-md border border-line bg-card shadow-lg" dir={dir}>
            <header className="flex items-center gap-2 border-b border-line bg-card px-3 py-3 text-title">
              <button type="button" aria-label={t("common.closeIcon")} className="grid size-9 place-items-center rounded-md text-muted hover:bg-paper hover:text-title" onClick={() => setPalletOpen(false)}>
                <X className="size-5" />
              </button>
              <h2 className="flex-1 text-center text-lg font-bold">{t("st.palletTitle")}</h2>
              <span className="size-9" />
            </header>
            <div className="grid gap-3 p-4">
              <Note text={palletError} />
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-semibold">
                  {kidsApart ? t("st.qtyToKids") : palletTo ? t("st.qtyToStep", { center: centerLabel(palletTo) }) : t("st.qtyToStore")}
                  <input
                    className="mt-1 h-12 w-full rounded-md border border-line bg-card px-3 text-lg"
                    inputMode="numeric"
                    value={transferQty || ""}
                    onChange={(e) => setTransferQty(Number(e.target.value))}
                    autoFocus
                  />
                </label>
                <p className="self-end pb-3 text-base font-semibold">{t("st.remaining", { qty: heNum(wo.qty + wo.boxedHere) })}</p>
                <label className="text-sm font-semibold">
                  {t("st.copies")}
                  <input
                    className="mt-1 h-12 w-full rounded-md border border-line bg-card px-3 text-lg"
                    inputMode="numeric"
                    min={1}
                    value={copies}
                    onChange={(e) => setCopies(Math.max(1, Number(e.target.value) || 1))}
                  />
                </label>
                {!printer ? (
                  <NoDefaultPrinter kind="sign" />
                ) : (
                <label className="text-sm font-semibold">
                  {t("st.signPrinter")}
                  <select
                    className="mt-1 h-12 w-full rounded-md border border-line bg-card px-3 text-base"
                    value={printerId}
                    onChange={(e) => setPrinterId(e.target.value)}
                  >
                    {/* שלט — רק מדפסות A4 (בעלים 1.11) */}
                    {printersFor(printers, "sign").length === 0 ? <option value="">{t("st.noPrinters")}</option> : null}
                    {printersFor(printers, "sign").map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.queueName})
                      </option>
                    ))}
                  </select>
                </label>
                )}
              </div>
              <p className="text-sm text-muted">
                {t("st.palletNote")}
              </p>
              {comboAtDie ? (
                <p className="text-sm font-semibold">
                  {t("st.comboOut", { list: kidsOut.map((p, i) => `${transferQty > 0 ? `${p.childNo} · ${heNum(kidsUnits[i] ?? 0)}` : p.childNo}${kidsApart && (p.after[0] ?? palletTo) ? ` → ${centerLabel((p.after[0] ?? palletTo)!)}` : ""}`).join(", ") })}
                </p>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || !printerId}
                  onClick={() => void submitPallet(true, true)}
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50"
                >
                  <Cog className="size-4" />
                  {t("st.printLogo")}
                </button>
                <button
                  type="button"
                  disabled={busy || !printerId}
                  onClick={() => void submitPallet(true, false)}
                  className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50"
                >
                  <Cog className="size-4" />
                  {t("st.printNoLogo")}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitPallet(false, true)}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep disabled:opacity-50"
              >
                <Cog className="size-4" />
                {t("st.noPrint")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {labelOpen && wo ? (
        <div className="no-print fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <form
            className="w-full max-w-md overflow-hidden rounded-md border border-line bg-card shadow-lg"
            onSubmit={(e) => {
              e.preventDefault();
              void submitLabel();
            }}
          >
            <header className="flex items-center gap-2 border-b border-line bg-card px-3 py-3 text-title">
              <button type="button" aria-label={t("common.closeIcon")} className="grid size-9 place-items-center rounded-md text-muted hover:bg-paper hover:text-title" onClick={() => setLabelOpen(false)}>
                <X className="size-5" />
              </button>
              <h2 className="flex-1 text-center text-lg font-bold">{t("st.labelsDialog")}</h2>
              <span className="size-9" />
            </header>
            <div className="grid gap-3 p-4">
              <label className="text-sm font-semibold">
                {t("st.totalQty")}
                <TextInput className="mt-1" inputMode="numeric" value={boxTotal || ""} onChange={(e) => setBoxTotal(Number(e.target.value.replace(/\D/g, "")))} autoFocus />
              </label>
              <label className="text-sm font-semibold">
                {t("st.perBox")}
                <TextInput className="mt-1" inputMode="numeric" value={boxQty || ""} onFocus={(e) => e.target.select()} onChange={(e) => (setBoxQty(Number(e.target.value.replace(/\D/g, ""))), setLabelAsk(null))} />
              </label>
              <p className="text-sm">
                {labelCount > 0 ? t("st.willPrint", { n: labelCount, qty: heNum(Math.min(boxTotal, wo.qty)) }) : t("st.numbered")}
              </p>
              {boxTotal > wo.qty ? (
                <div className="grid gap-1 rounded-md border border-line bg-hold/40 p-2 text-sm" role="alert">
                  <p className="font-semibold">{t("st.overBalance", { qty: heNum(boxTotal), left: heNum(wo.qty), over: heNum(boxTotal - wo.qty) })}</p>
                </div>
              ) : null}
              <Note text={labelError} />
              {labelAsk ? (
                <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert">
                  <PackAskText ask={labelAsk} />
                  <div className="flex flex-wrap gap-2">
                    <BarButton disabled={busy} onClick={() => void submitLabel("dot")}>
                      {t("pk.allDot")}
                    </BarButton>
                    <BarButton tone="ghost" disabled={busy} onClick={() => void submitLabel("job")}>
                      {t("pk.onlyJobNext", { item: server(labelAsk.itemLabel) })}
                    </BarButton>
                    <BarButton tone="ghost" disabled={busy} onClick={() => setLabelAsk(null)}>
                      {t("common.back")}
                    </BarButton>
                  </div>
                </div>
              ) : null}
              <CustomLabelButton active={customActive} onClick={() => setCustomOpen(true)} />
              {labelPrinter ? (
                <p className="text-sm text-muted">{t("st.labelPrinterIs", { name: labelPrinter.name })}</p>
              ) : (
                <NoDefaultPrinter kind="label" />
              )}
              <button
                type="submit"
                disabled={busy || !labelPrinter || Boolean(labelAsk) || boxTotal > wo.qty}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-action px-3 font-semibold text-title hover:bg-action-deep disabled:opacity-50"
              >
                <Cog className="size-4" />
                {t("common.ok")}
              </button>
            </div>
          </form>
        </div>
      ) : null}
      {mergePick && wo ? (
        <div className="no-print fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <section className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4" dir={dir} role="dialog" aria-label={t("st.mergePallet")}>
            <h2 className="text-lg font-bold">{t("st.mergeInto", { no: wo.woNo })}</h2>
            <p className="text-sm text-muted">{t("st.mergeHint")}</p>
            {mergeHere.length ? (
              <ul className="grid gap-1">
                {mergeHere.map((m) => {
                  // על מכונה: אחד בלבד, ורק כשהפתוח לא רץ בעצמו
                  const machineTaken = m.onMachine && (Boolean(run) || mergeHere.some((x) => x.id !== m.id && x.onMachine && mergePick.includes(x.id)));
                  const off = Boolean(m.blocked) || machineTaken;
                  return (
                    <li key={m.id}>
                      <label className={`flex min-h-11 items-center gap-3 rounded-lg border border-line px-3 ${off ? "opacity-60" : ""}`}>
                        <input
                          type="checkbox"
                          className="size-5"
                          disabled={off}
                          checked={mergePick.includes(m.id)}
                          onChange={(e) => setMergePick((cur) => (e.target.checked ? [...(cur ?? []), m.id] : (cur ?? []).filter((x) => x !== m.id)))}
                        />
                        <span className="font-semibold">{m.woNo}</span>
                        {m.onMachine ? <span className="rounded bg-run px-1.5 text-xs text-run-ink">{t("st.mergeOnMachine")}</span> : null}
                        <span className="ms-auto text-muted">{heNum(m.qty)}</span>
                      </label>
                      {m.blocked || machineTaken ? <p className="px-3 text-xs text-muted">{m.blocked ? server(m.blocked) : t("st.mergeBothRun")}</p> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm font-semibold">{t("st.mergeNone")}</p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <BarButton disabled={busy || !mergePick.length} onClick={() => void doMerge()}>
                {mergeHere.some((m) => m.onMachine && mergePick.includes(m.id))
                  ? t("st.mergeJoin", { no: mergeHere.find((m) => m.onMachine && mergePick.includes(m.id))!.woNo })
                  : t("st.mergeDo", { qty: heNum(Number(wo.qty) + wo.boxedHere + mergeHere.filter((m) => mergePick.includes(m.id)).reduce((a, m) => a + m.qty, 0)) })}
              </BarButton>
              <BarButton tone="ghost" onClick={() => setMergePick(null)}>
                {t("common.cancel")}
              </BarButton>
            </div>
          </section>
        </div>
      ) : null}
      {scrapOpen ? (
        <div className="no-print fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <form
            className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!(scrapAdd > 0)) return;
              setScrapOpen(false);
              void (async () => {
                setBusy(true);
                setError("");
                const res = await reportScrap({ data: { woId, qty: scrapAdd, reason: scrapReason } });
                setBusy(false);
                if (!res.ok) return setError(server(res.error));
                setScrapAdd(0);
                // לא נשאר כלום בתחנה: הפקע נסגרה כאן, חוזרים לתור של התחנה
                if (res.data.closed) return stayOnMachine();
                await load();
              })();
            }}
          >
            <h2 className="text-lg font-bold">{t("st.scrap")}</h2>
            {wo ? (
              <p className="text-sm text-muted">
                {t("st.scrapNote", { qty: heNum(wo.qty + wo.boxedHere), after: scrapAdd > 0 ? ` → ${heNum(Math.max(0, wo.qty + wo.boxedHere - scrapAdd))}` : "", unit: unitLabel(unit) })}
              </p>
            ) : null}
            <label className="text-sm">
              {t("st.scrapFrom")}
              <select className="mt-1 h-12 w-full rounded-lg border border-line bg-card px-3" value={scrapReason} onChange={(e) => setScrapReason(e.target.value)}>
                {(["נייר", "הדפסה", "צבע", "שטאנץ", "למינציה", "הדבקה", "אחר"] as const).map((reason) => (
                  <option key={reason} value={reason}>
                    {t(`scrap.${reason}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              {t("common.qty")}
              {/* ברירת המחדל: כל מה שנשאר בתחנה (בעלים 8.11); מסומן, אז הקלדה מחליפה אותו */}
              <TextInput className="mt-1" inputMode="numeric" autoFocus onFocus={(e) => e.target.select()} value={scrapAdd || ""} onChange={(e) => setScrapAdd(Number(e.target.value))} />
            </label>
            <BarButton type="submit" disabled={busy || !(scrapAdd > 0)}>{t("st.scrap")}</BarButton>
            <button type="button" className="text-sm text-muted" onClick={() => setScrapOpen(false)}>
              {t("common.cancel")}
            </button>
          </form>
        </div>
      ) : null}
      {locAsk && dieAsks?.location && !signs ? (
        <DieLocationDialog
          woId={woId}
          ask={dieAsks.location}
          onCancel={() => {
            const { then, closed } = locAsk;
            setLocAsk(null);
            if (closed) then();
          }}
          onLater={() => {
            const then = locAsk.then;
            setLocAsk(null);
            then();
          }}
          onDone={(text) => {
            const then = locAsk.then;
            setLocAsk(null);
            setDieAsks((cur) => (cur ? { ...cur, location: null } : cur));
            setError(text);
            then();
          }}
        />
      ) : null}
      {returnAsk ? <PantoneReturnDialog items={pantones} onCancel={() => setReturnAsk(false)} onConfirm={(rows) => finishNow(rows)} /> : null}
      {panel && wo ? (
        <div className="no-print fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <section className={`max-h-[85vh] w-full overflow-auto rounded-xl border border-line bg-card p-4 ${panel === "ask" ? "max-w-5xl" : panel === "job" ? "max-w-3xl" : "max-w-lg"}`}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {panel === "job" ? t("st.jobInstr") : t("st.inquiry")}
              </h2>
              <span className="flex items-center gap-4">
                {/* עברו מהשאילתא לפקע אחרת (פקע C, פקע אב): חוזרים לפקע של התחנה */}
                {panel === "ask" && card && card.wo.id !== woId ? (
                  <button type="button" className="font-semibold text-action-ink" onClick={() => void openInquiry()}>
                    {t("common.back")} · {wo.woNo}
                  </button>
                ) : null}
                <button type="button" className="font-semibold text-action-ink" onClick={() => setPanel("")}>
                  {t("common.close")}
                </button>
              </span>
            </div>
            {panel === "job" ? (
              <div className="grid gap-3 text-sm">
                <p>{wo.details ? detailsText(wo.details, { t, value }) : t("st.noDetails")}</p>
                {/* כל הניתוב; התחנה הנוכחית פתוחה (ובעריכה, אם מותר); עריכה לפי ההרשאה (מנהל / קדם־דפוס / שדה שעובד התחנה יכול לשנות) */}
                <JobInstructions woId={woId} current={step?.centerId ?? ""} onSaved={async (text) => { await load(); setError(text); }} />
              </div>
            ) : null}
            {panel === "ask" ? (
              card ? (
                <JobCardView
                  key={card.wo.id}
                  card={card}
                  manager={manager}
                  // פקע בקשרים (פקע C, אב, בן): השאילתא שלה, באותו חלון. ריק (אחרי מחיקה) — סוגרים
                  onOpen={(id) => (id ? void openInquiry(id) : setPanel(""))}
                  onReload={() => {
                    // אחרי ביטול צעד אחורה מהתנועות — גם מסך התחנה מתעדכן. בלי לסגור את הכרטיס: חלון הדפסה חוזרת שנפתח ממנו היה נסגר איתו
                    void getJobCard({ data: card.wo.id }).then((res) => (res.ok ? setCard(res.data) : setError(server(res.error))));
                    void load();
                  }}
                  onInfo={setError}
                  onError={setError}
                />
              ) : (
                <p className="text-sm text-muted">{t("common.loading")}</p>
              )
            ) : null}
          </section>
        </div>
      ) : null}
      {palletDlg === "setup" && wo ? (
        <PalletSetupDialog
          start={{ perCarton: packedOf(view), perLayer: perCartonOf(view?.pack?.fields.perLayer), layers: perCartonOf(view?.pack?.fields.layers) }}
          here={wo.qty + wo.boxedHere}
          busy={busy}
          error={setupError}
          ask={setupAsk}
          onSave={(values, scope) => void savePalletPlan(values, scope)}
          onFree={() => (setPalletDlg(""), void printFrom("labels"))}
          onClose={() => setPalletDlg("")}
          customActive={customActive}
          onCustom={() => setCustomOpen(true)}
        />
      ) : null}
      {confirmRun && wo && view && palletPlan(view.pack?.fields) && sampleBox()
        ? (() => {
            const plan = palletPlan(view.pack?.fields)!;
            const here = wo.qty + wo.boxedHere;
            const step = palletStep(plan, here, view.outHere.pallets);
            const take = previewTake(confirmRun.qty, plan.perPallet, here);
            const range = palletLabels({ take, boxed: wo.boxedHere, qty: wo.qty, labelsSoFar: view.outHere.labels, perCarton: plan.perCarton });
            const sample: BoxSticker = {
              ...sampleBox()!,
              qty: Math.min(plan.perCarton, take),
              unitsPerBox: plan.perCarton,
              boxNo: range.from,
              boxCount: range.of,
              custom: labelTpl?.template ?? null,
            };
            return (
              <LabelPreviewDialog
                sample={customActive ? sample : null}
                labelPrinters={printersFor(printers, "label")}
                signPrinters={printersFor(printers, "sign")}
                defaultLabel={labelPrinter?.id ?? ""}
                defaultSign={view.machinePrinters[chooseMachine(view)]?.sign?.id ?? view.printer?.id ?? ""}
                sub={t("cl.confirmSub", { next: heNum(step.next), total: heNum(step.total), cartons: heNum(range.cartons), from: heNum(range.from), to: heNum(range.to), qty: heNum(take) })}
                split={range.cartons > 0 && cartonsFor(take, plan.perCarton) ? t("cl.confirmSplit", { split: `\u2066${cartonsSplit(cartonsFor(take, plan.perCarton)!)}\u2069`, of: heNum(range.of) }) : ""}
                busy={busy}
                onGo={(choice) => {
                  const { qty } = confirmRun;
                  setConfirmRun(null);
                  void runPallet(view, qty, choice);
                }}
                onClose={() => setConfirmRun(null)}
              />
            );
          })()
        : null}
      {customOpen && sampleBox() ? (
        <CustomLabelDialog
          woId={woId}
          sample={sampleBox()!}
          onClose={() => setCustomOpen(false)}
          onSaved={(saved, text) => {
            setLabelTpl(saved);
            setCustomOpen(false);
            setError(text);
          }}
        />
      ) : null}
      {palletDlg === "last" && wo && palletPlan(view?.pack?.fields) ? (
        <PalletLastDialog
          plan={palletPlan(view?.pack?.fields)!}
          here={wo.qty + wo.boxedHere}
          boxed={wo.boxedHere}
          labelsSoFar={view?.outHere.labels ?? 0}
          busy={busy}
          onPrint={(qty) => askPallet(view!, qty)}
          onClose={() => setPalletDlg("")}
        />
      ) : null}
      {palletDlg === "stop" && wo ? (
        <PalletStopDialog
          woNo={wo.woNo}
          plan={palletPlan(view?.pack?.fields)}
          here={wo.qty + wo.boxedHere}
          out={view?.outHere ?? { pallets: 0, qty: 0, labels: 0 }}
          busy={busy}
          onContinue={() => void stopForNow()}
          onFinished={() => (wo.qty + wo.boxedHere > 0 ? setPalletDlg("scrap") : (setPalletDlg(""), stayOnMachine()))}
          onClose={() => setPalletDlg("")}
        />
      ) : null}
      {palletDlg === "scrap" && wo ? (
        <PalletScrapDialog
          arrived={view?.arrivedQty ?? 0}
          packed={view?.outHere.qty ?? 0}
          left={wo.qty + wo.boxedHere}
          ordered={wo.qtyOrdered}
          busy={busy}
          onScrap={(reason) => void scrapRest(reason)}
          onKeep={() => void stopForNow(t("pr.kept", { qty: heNum(wo.qty + wo.boxedHere) }))}
          onClose={() => setPalletDlg("")}
        />
      ) : null}
      {stickers ? (
        <StickerPrintDialog
          key={stickers.boxes[0]?.id}
          autoSend={stickers.auto}
          boxes={stickers.boxes}
          centerId={step?.centerId ?? ""}
          labelPrinters={printersFor(printers, "label")}
          defaultPrinterId={stickers.printerId ?? labelPrinter?.id}
          why={stickers.why}
          onClose={() => {
            setStickers(null);
            if (askAdvance.current) {
              askAdvance.current = false;
              void offerAdvance();
            }
          }}
          onNote={notePrint}
          onFailed={(boxes, why) => {
            // השאלה "לקדם?" מחכה לניסיון הבא; אם כבר עלתה — נסגרת, כדי שלא תסתיר את החלון שחזר
            if (labelsManual.current) {
              labelsRetry.current = true;
              askAdvance.current = true;
              advanceCancel.current?.();
              advanceCancel.current = null;
            }
            setStickers((cur) => cur ?? { boxes, why });
          }}
        />
      ) : null}
      {sinceFor && step ? (
        <SinceDialog
          woId={woId}
          centerId={step.centerId}
          machines={view?.machines ?? []}
          machineId={machineId}
          manager={manager}
          startAt={view?.lunchBack ?? null}
          onCancel={() => setSinceFor("")}
          onDone={async (picked) => {
            setMachineId(picked);
            const fresh = await load();
            // נבחרה מכונה: גם טופס המשטח מתחיל מהמדפסת שלה
            if (fresh) setPrinterId(printerIn(printersFor(printers, "sign"), fresh.machinePrinters[picked]?.sign?.id, fresh.printer?.id));
            if (fresh) printOrAsk(sinceFor, fresh);
            else setSinceFor("");
          }}
          onRefused={async (text) => {
            // מישהו דיווח בינתיים ממכשיר אחר: האישור לא יכול לעבור, והזמנים כבר מדווחים. ממשיכים להדפסה; סיבה אחרת — החלון נשאר
            const fresh = await readView();
            if (fresh) printOrAsk(sinceFor, fresh);
            setError(text);
          }}
        />
      ) : null}
      {view?.breakPlan && view.wo.activeRun ? (
        <BreakQuestion
          key={view.breakPlan.runId}
          woId={woId}
          plan={view.breakPlan}
          onReleased={(kind) => {
            setError(t("br.released", { why: t(`br.why.${kind}`) }));
            void load();
          }}
        />
      ) : null}
      {mergeAsk ? (
        <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/50 p-4" role="alertdialog" aria-label={mergeAsk.title}>
          <div className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4">
            <h2 className="text-lg font-bold">{mergeAsk.title}</h2>
            <p className="text-base">{mergeAsk.text}</p>
            <div className="grid grid-cols-2 gap-2">
              {mergeAsk.yes ? <BarButton onClick={() => answerMerge(true)}>{mergeAsk.yes}</BarButton> : null}
              {mergeAsk.cancel ? (
                <BarButton tone="ghost" onClick={() => answerMerge(null)}>
                  {mergeAsk.cancel}
                </BarButton>
              ) : null}
              <BarButton tone="ghost" onClick={() => answerMerge(false)}>
                {mergeAsk.no}
              </BarButton>
            </div>
          </div>
        </div>
      ) : null}
      {sameOpen ? (
        <SamePalletDialog
          woId={woId}
          pallets={pallets}
          onChanged={(list) => setPallets(list)}
          onClose={(done) => {
            setSameOpen(false);
            if (done) setError(done);
          }}
        />
      ) : null}
      {signs && wo ? (
        <SignPrintDialog
          key={signs.fresh?.pallet.id ?? "restore"}
          woId={woId}
          centerId={step?.centerId ?? ""}
          pallets={pallets}
          printers={printers}
          defaultPrinterId={printer?.id || printerId}
          fresh={signs.fresh}
          onStickers={(boxes) => {
            setSigns(null);
            setStickers({ boxes });
          }}
          onClose={(printed, used) => {
            // הודעת המשטח (הועברו… / נשארו…) נשארת, וההדפסה נוספת לה
            if (printed) setError((cur) => [cur, printed].filter(Boolean).join(" · "));
            // השלט של הבן הבא
            if (signs.fresh && signs.next?.[0]) {
              setSigns({
                ...signs,
                fresh: {
                  printerId: used?.printerId ?? signs.fresh.printerId,
                  copies: used?.copies ?? signs.fresh.copies,
                  pallet: used ? { ...signs.next[0], withLogo: used.withLogo } : signs.next[0],
                },
                next: signs.next.slice(1),
              });
              return;
            }
            const left = signs.leave ?? (signs.fresh && signs.fresh.pallet.kind === "split" && signs.fresh.pallet.remain === 0);
            setSigns(null);
            if (left) oneDone();
            if (afterSign.current) {
              afterSign.current = false;
              stayOnMachine();
            }
          }}
        />
      ) : null}
    </Shell>
  );
}

/** why: למה הכפתור כבוי — מוצג על הכפתור עצמו (לא כבוי בלי הסבר) */
/** אריח פעולה: לבן עם קו דק ואייקון; primary — הפעולה העיקרית בזהב; כבוי — מקווקו בהיר, וההסבר על האריח */
function Tile({ children, onClick, disabled, why = "", icon: Icon, primary = false, flag = "" }: { children: string; onClick?: () => void; disabled?: boolean; why?: string; icon?: LucideIcon; primary?: boolean; flag?: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={disabled && why ? why : undefined}
      className={`grid min-h-16 content-center justify-items-center gap-1 rounded-xl border px-2 py-2 text-[15px] font-semibold transition disabled:border-dashed disabled:border-line disabled:bg-transparent disabled:text-muted/70 ${
        primary ? "border-action bg-action text-title hover:bg-action-deep" : flag ? "border-2 border-hold-ink bg-hold text-title" : "border-line bg-card text-title hover:border-muted/30 hover:shadow-[0_2px_8px_rgba(16,24,40,0.06)]"
      }`}
    >
      {Icon ? <Icon className={`size-[18px] ${primary ? "" : flag ? "text-hold-ink" : "text-muted"}`} strokeWidth={1.7} aria-hidden /> : null}
      <span>{children}</span>
      {flag ? <span className="block rounded-full bg-hold-ink px-2 text-xs font-bold text-card">{flag}</span> : null}
      {disabled && why ? <span className="block text-xs font-medium">{why}</span> : null}
    </button>
  );
}

function Fact({ k, v, strong = false }: { k: string; v: import("react").ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 border-b border-line px-4 py-3 text-sm ${strong ? "bg-setup/60" : ""}`}>
      <span className="shrink-0 text-muted">{k}</span>
      <span className="truncate font-semibold text-title">{v}</span>
    </div>
  );
}


/**
 * קדם־דפוס: הכלים של העבודה, עם פעולה ליד כל אחד.
 * • מבלט: אין DOT → מכניסים DOT (קיים — מקושר; חדש — נפתח כ"הוזמן"). לא במלאי → "הגיע — הכנסה למלאי" (עם מיקום) או "הוזמן".
 * • גלופות לפויל / ראש הקמה חדשים: תזכורת עם "הוזמנו" ו"הגיעו" — נרשם על הפקע ומוצג גם בתחנות הבאות.
 */
function PrepressAlerts({ woId, info, onChange, onNote }: { woId: string; info: PrepressView | null; onChange: (v: PrepressView) => void; onNote: (t: string) => void }) {
  const { t, server } = useT();
  const [busy, setBusy] = useState(false);
  const [dot, setDot] = useState("");
  const [place, setPlace] = useState("");
  if (!info || (!info.die && !info.foil && !info.head)) return null;
  async function act(item: "die" | "foil" | "head", action: "link" | "stock" | "ordered") {
    setBusy(true);
    const res = await prepressTool({ data: { woId, item, action, dot: dot.trim(), location: place.trim() } });
    setBusy(false);
    if (!res.ok) return onNote(server(res.error));
    setDot("");
    setPlace("");
    onChange(res.data);
    onNote(item === "die" ? t("pp.dieUpdated") : item === "foil" ? t("pp.foilUpdated") : t("pp.headUpdated"));
  }
  const die = info.die;
  const dieStatus = (status: string, label: string) => (["stock", "machine", "ordered", "repair", "scrapped"].includes(status) ? t(`die.${status}` as "die.stock") : label);
  const dieMissing = Boolean(die && !die.dot);
  const dieOut = Boolean(die && die.dot && die.status !== "stock" && die.status !== "machine");
  const dieAlert = Boolean(dieMissing || dieOut);
  const box = (alert: boolean, soft = false) =>
    `grid gap-2 rounded-lg px-3 py-2 ${alert ? (soft ? "border-2 border-setup bg-setup/20" : "border-2 border-[#9f1239] bg-[#fde2e2] text-[#9f1239]") : "bg-paper"}`;
  const toolRow = (item: "foil" | "head", tool: FoilInfo | HeadInfo, title: string) => {
    const pending = tool.isNew && tool.state !== "במלאי";
    return (
      <div className={box(pending, tool.state === "הוזמנו")} role={pending ? "alert" : undefined}>
        <p className={pending ? "text-lg font-extrabold" : "text-sm"}>
          {tool.isNew ? t(item === "foil" ? "pp.newMany" : "pp.newOne", { title }) : title}
          {tool.reason ? <span className={pending ? "block text-base font-bold" : "text-muted"}> · {server(tool.reason)}</span> : null}
          {tool.state ? (
            <span className="ms-2 rounded bg-card px-1.5 text-sm font-bold text-ink ring-1 ring-line">
              {tool.state === "במלאי" || tool.state === "הוזמנו" ? t(`tool.${tool.state}`) : tool.state}
              {tool.stateAt ? ` · ${fmtDate(tool.stateAt)}` : ""}
            </span>
          ) : null}
        </p>
        {pending ? (
          <span className="flex flex-wrap gap-2">
            {tool.state !== "הוזמנו" ? (
              <BarButton tone="ghost" disabled={busy} onClick={() => void act(item, "ordered")}>
                {t("pp.ordered")}
              </BarButton>
            ) : null}
            <BarButton disabled={busy} onClick={() => void act(item, "stock")}>
              {t("pp.arrived")}
            </BarButton>
          </span>
        ) : null}
      </div>
    );
  };
  return (
    <div className="grid gap-2 border-b border-line p-2">
      {die ? (
        <div className={box(dieAlert, die.status === "ordered")} role={dieAlert ? "alert" : undefined}>
          <p className={dieAlert ? "text-lg font-extrabold" : die.isNew ? "font-bold" : "text-sm"}>
            {dieMissing ? t("pp.noDot") : dieOut ? t("pp.dieOut", { dot: die.dot, status: dieStatus(die.status, die.statusLabel) }) : t("pp.die", { dot: die.dot, status: dieStatus(die.status, die.statusLabel) })}
            {!dieAlert && die.isNew ? <span className="ms-2 rounded bg-setup px-1.5 text-sm">{t("pp.dieNew")}</span> : null}
          </p>
          {dieMissing || dieOut ? (
            <span className="flex flex-wrap items-center gap-2">
              {dieMissing ? (
                <input
                  className="h-11 w-36 rounded-lg border border-line bg-card px-2 text-base text-ink"
                  dir="ltr"
                  placeholder="DOT"
                  aria-label={t("pp.dotLabel")}
                  value={dot}
                  onChange={(e) => setDot(e.target.value)}
                />
              ) : null}
              <input
                className="h-11 w-44 rounded-lg border border-line bg-card px-2 text-base text-ink"
                placeholder={t("pp.place")}
                aria-label={t("pp.placeLabel")}
                value={place}
                onChange={(e) => setPlace(e.target.value)}
              />
              <BarButton disabled={busy || (dieMissing && !dot.trim())} onClick={() => void act("die", "stock")}>
                {t("pp.dieArrived")}
              </BarButton>
              {die.status !== "ordered" ? (
                <BarButton tone="ghost" disabled={busy || (dieMissing && !dot.trim())} onClick={() => void act("die", "ordered")}>
                  {t("pp.dieOrdered")}
                </BarButton>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
      {info.foil ? toolRow("foil", info.foil, t("pp.foil")) : null}
      {info.head ? toolRow("head", info.head, t("pp.head")) : null}
    </div>
  );
}

/**
 * הדבקה / אריזה: אריזת המאסטר של ה־DOT והנייר. סטייה בלי בקשת לקוח נעצרת עד החלטה:
 * טעות → חוזרים לאריזת ה־DOT; בקשה חדשה → נרשמת על הפק״ע הזו בלבד (ברירת המחדל של ה־DOT לא משתנה).
 */
function MasterPackBox({ woId, check, onDone }: { woId: string; check: PackCheck; onDone: (text: string) => void }) {
  const { t, server, value } = useT();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (check.state === "none") return null;
  const p = check.current;
  const line = t("mp.line", { per: p.perCarton || "—", cartons: p.cartonsPerPallet || "—", mark: value(p.marking) || "—" });
  /** הנייר מהשרת ("דופלקס 300 גר׳"): החומר והיחידה בשפת העובד — לתצוגה בלבד */
  const paperText = (text: string) => {
    const m = /^(.*?) ?(\S+) גר׳$/.exec(text);
    return m ? [value(m[1]!), t("mp.gsm", { g: m[2]! })].filter(Boolean).join(" ") : value(text);
  };
  async function choose(choice: "mistake" | "request") {
    setBusy(true);
    const res = await resolvePack({ data: { woId, choice, note } });
    setBusy(false);
    onDone(res.ok ? (choice === "mistake" ? t("mp.backToDot", { dot: check.dot }) : t("mp.requestSaved")) : server(res.error));
  }
  if (check.state === "deviation" && check.standard) {
    const s = check.standard;
    return (
      <div className="grid gap-2 border-b-2 border-[#9f1239] bg-[#fde2e2] p-3" role="alert">
        <p className="text-lg font-extrabold text-[#9f1239]">{t("mp.differs", { dot: check.dot })}</p>
        <p className="text-sm">
          {t("mp.inJob", { line })}
          <br />
          {t("mp.byDot", { dot: check.dot, paper: check.paper ? paperText(check.paper) : "—", from: check.fromWoNo, line: t("mp.line", { per: s.perCarton || "—", cartons: s.cartonsPerPallet || "—", mark: value(s.marking) || "—" }) })}
        </p>
        <p className="text-sm font-semibold">{t("mp.mistakeOr")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <BarButton disabled={busy} onClick={() => void choose("mistake")}>
            {t("mp.mistake")}
          </BarButton>
          <input className="h-11 min-w-40 flex-1 rounded-lg border border-line bg-card px-2" placeholder={t("mp.askPlaceholder")} value={note} onChange={(e) => setNote(e.target.value)} />
          <BarButton tone="ghost" disabled={busy} onClick={() => void choose("request")}>
            {t("mp.newRequest")}
          </BarButton>
        </div>
      </div>
    );
  }
  const source =
    check.state === "request"
      ? t("mp.srcRequest", { req: check.request, dot: check.dot })
      : check.state === "first"
        ? t("mp.srcFirst", { dot: check.dot })
        : t("mp.srcDot", { dot: check.dot, from: check.fromWoNo }) + (check.proposed ? t("mp.proposed") : "");
  return (
    <div className="border-b border-line bg-paper px-4 py-2">
      <p className="text-sm text-muted">{t("mp.title")}</p>
      <p className="font-bold">{line}</p>
      <p className="text-xs text-muted">{source}</p>
    </div>
  );
}

/** שדות האריזה שהתחנה מזינה (בקשת לקוח — בהחלטה על סטייה מאריזת ה־DOT) */
const PACK_INPUTS = (CENTER_TRAITS.pack ?? []).filter((field) => field.key !== "customerRequest");

/**
 * נתוני אריזה בהדבקה ובאריזה: שורת סיכום, ו"הזנה / עריכה" פותחת את כל השדות (סוג קרטון, יח׳ בקרטון, קרטונים במשטח, סימון, משטח…).
 * שינוי באריזת המאסטר נבדק מול ה־DOT — סטייה שואלת למעלה: טעות או בקשת לקוח.
 */
function PackDataBox({ woId, check, onSaved }: { woId: string; check: PackCheck; onSaved: (text: string) => void }) {
  const { t, trait, server, value } = useT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  /** סוג קרטון / יח׳ בקרטון שונים מברירת המחדל של ה־DOT (או של המק״ט) — לכל ה־DOT או רק לפקע הזו */
  const [ask, setAsk] = useState<PackAsk | null>(null);
  const filled = PACK_INPUTS.filter((field) => check.fields[field.key] && check.fields[field.key] !== "לא");
  async function save(scope?: "dot" | "job", values: Record<string, string> = draft) {
    setBusy(true);
    const res = await savePackData({ data: { woId, values, scope } });
    setBusy(false);
    if (!res.ok) return onSaved(server(res.error));
    if (res.data.ask) return setAsk(res.data.ask);
    setAsk(null);
    setOpen(false);
    onSaved(scope === "job" ? t("pk.savedJob") : scope === "dot" ? t("pk.savedDot") : res.data.check?.state === "deviation" ? t("pk.savedDeviation") : t("pk.saved"));
  }
  // הפקע הגיעה עם סוג קרטון / יח׳ בקרטון שונים מאריזת ה־DOT (או של המק״ט): נעצר עד שמחליטים
  const arrived = !open && !ask ? check.dotAsk : null;
  /** אין הוראות, ובהיסטוריה של ה־DOT אריזות שונות: ממי להעתיק (רק לפקע הזו; ההיסטוריה לא משתנה) */
  const copy = !open && !ask && !arrived ? check.copyAsk : null;
  /** from — בעברית, לתנועות הפקע */
  async function copyFrom(o: PackCopyOption, from: string) {
    setBusy(true);
    const res = await savePackData({ data: { woId, values: { carton: o.carton, perCarton: o.perCarton }, copyFrom: from } });
    setBusy(false);
    if (!res.ok) return onSaved(server(res.error));
    onSaved(t("pc.copied", { carton: value(o.carton) || "—", per: o.perCarton || "—" }));
  }
  const samePack = (a: PackCopyOption, b: PackCopyOption) => a.carton === b.carton && a.perCarton === b.perCarton;
  return (
    <div className="grid gap-2 border-b border-line px-4 py-2">
      {arrived ? (
        <div className="grid gap-2 rounded-lg border-2 border-[#9f1239] bg-[#fde2e2] p-3 text-[#9f1239]" role="alert">
          <p className="text-lg font-extrabold">
            {arrived.source === "item" ? t("pk.differsItem", { item: server(arrived.itemCode) }) : t("pk.differsDot", { dot: arrived.dot })}
          </p>
          <p className="text-ink">
            {t("pk.inJob", { carton: value(arrived.to.carton) || "—", per: arrived.to.perCarton || "—", src: arrived.source === "item" ? t("pk.srcItem") : t("pk.srcDot"), fcarton: value(arrived.from.carton) || "—", fper: arrived.from.perCarton || "—" })}
          </p>
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={busy} onClick={() => void save(undefined, { carton: arrived.from.carton, perCarton: arrived.from.perCarton })}>
              {t("pk.mistakeTo", { src: arrived.source === "item" ? t("pk.srcItem") : t("pk.srcDot") })}
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => void save("dot", {})}>
              {t("pk.allDot")}
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => void save("job", {})}>
              {t("pk.onlyJobNext", { item: server(arrived.itemLabel) })}
            </BarButton>
          </div>
        </div>
      ) : null}
      {copy ? (
        <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3" role="alert" aria-label={t("pc.title", { dot: copy.dot })}>
          <p className="text-lg font-extrabold">{t("pc.title", { dot: copy.dot })}</p>
          <p className="text-sm">{t("pc.why")}</p>
          <div className="flex flex-wrap gap-2">
            {samePack(copy.latest, copy.majority) ? (
              <BarButton disabled={busy} onClick={() => void copyFrom(copy.latest, `מהאחרונה וגם מהרוב (פקע ${copy.latest.lastWoNo}, ${copy.latest.count} פקעות)`)}>
                {t("pc.both", { n: copy.latest.count, carton: value(copy.latest.carton) || "—", per: copy.latest.perCarton || "—" })}
              </BarButton>
            ) : (
              <>
                <BarButton disabled={busy} onClick={() => void copyFrom(copy.latest, `מהאחרונה (פקע ${copy.latest.lastWoNo})`)}>
                  {t("pc.latest", { no: copy.latest.lastWoNo || "—", carton: value(copy.latest.carton) || "—", per: copy.latest.perCarton || "—" })}
                </BarButton>
                <BarButton disabled={busy} onClick={() => void copyFrom(copy.majority, `מהרוב (${copy.majority.count} פקעות)`)}>
                  {t("pc.majority", { n: copy.majority.count, carton: value(copy.majority.carton) || "—", per: copy.majority.perCarton || "—" })}
                </BarButton>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {copy.options
              .filter((o) => !samePack(o, copy.latest) && !samePack(o, copy.majority))
              .map((o) => (
                <BarButton key={`${o.carton}|${o.perCarton}`} tone="ghost" disabled={busy} onClick={() => void copyFrom(o, `מפקע ${o.lastWoNo} (${o.count} פקעות)`)}>
                  {t("pc.option", { carton: value(o.carton) || "—", per: o.perCarton || "—", n: o.count, last: o.last || "—" })}
                </BarButton>
              ))}
            <BarButton tone="ghost" disabled={busy} onClick={() => (setDraft({ ...check.fields }), setOpen(true))}>
              {t("pc.other")}
            </BarButton>
          </div>
          {copy.options.some((o) => o.sameItem) ? (
            <p className="text-sm font-semibold">
              {t("pc.sameItem")}: {copy.options.filter((o) => o.sameItem).map((o) => `${value(o.carton) || "—"} · ${o.perCarton || "—"}`).join(" / ")}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm text-muted">{t("pk.title")}</p>
          <p className="font-semibold">
            {filled.length ? filled.map((field) => `${trait("pack", field.key, field.label)}: ${value(check.fields[field.key]!)}`).join(" · ") : <span className="text-hold-ink">{t("pk.notYet")}</span>}
          </p>
        </div>
        {!open ? (
          <BarButton tone={filled.length ? "ghost" : undefined} onClick={() => (setDraft({ ...check.fields }), setOpen(true))}>
            {filled.length ? t("pk.edit") : t("pk.enter")}
          </BarButton>
        ) : null}
      </div>
      {open ? (
        <div className="grid gap-2">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {PACK_INPUTS.map((field) => (
              <label key={field.key} className="grid gap-1 text-sm font-semibold">
                {trait("pack", field.key, field.label)}
                <input
                  className="h-11 rounded-lg border border-line bg-card px-2 text-base font-normal"
                  inputMode={field.control === "number" ? "numeric" : undefined}
                  list={field.options?.length ? `pack-${field.key}` : undefined}
                  value={draft[field.key] ?? ""}
                  onChange={(e) => setDraft((cur) => ({ ...cur, [field.key]: e.target.value }))}
                />
                {field.options?.length ? (
                  <datalist id={`pack-${field.key}`}>
                    {field.options.map((o) => (
                      <option key={o} value={o} label={value(o) !== o ? value(o) : undefined} />
                    ))}
                  </datalist>
                ) : null}
              </label>
            ))}
          </div>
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
                <BarButton tone="ghost" disabled={busy} onClick={() => setAsk(null)}>
                  {t("common.back")}
                </BarButton>
              </div>
            </div>
          ) : null}
          <div className="flex gap-2">
            <BarButton disabled={busy} onClick={() => void save()}>
              {t("pk.save")}
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => (setOpen(false), setAsk(null))}>
              {t("common.cancel")}
            </BarButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** אין ברירת מחדל לתחנה לסוג ההדפסה: ההדפסה נעצרת, עם קישור לניהול → מדפסות */
function NoDefaultPrinter({ kind }: { kind: "label" | "sign" }) {
  const navigate = useNavigate();
  const { t } = useT();
  return (
    <p className="rounded-md border border-hold-ink/40 bg-[#fde2e2] px-3 py-2 text-sm font-semibold text-hold-ink" role="alert">
      {t("st.noDefault", { kind: t(kind === "sign" ? "st.kindSign" : "st.kindLabel") })}{" "}
      <button
        type="button"
        className="underline"
        onClick={() => void navigate({ to: "/manage", search: { tab: "printers" } })}
      >
        {t("st.managePrinters")}
      </button>
    </p>
  );
}

/** החלון רק נפתח: לחיצה כפולה על הכפתור שמתחת (בטלפון הפס יושב עליו) נוחתת על הפס, והיא לא בחירה */
const SINCE_DOUBLE_TAP_MS = 400;

/**
 * "ממתי בעבודה": הדפסה (משטח / מדבקות) בתחנה שדורשת SETUP, כשעוד לא דווח SETUP.
 * התשובה נרשמת כאילו דווח SETUP בשעה הזו: סליידר משעתיים לפני עכשיו עד עכשיו (ברירת מחדל: שעה לפני עכשיו).
 * מנהל בוחר מי עבד בפועל (ברירת מחדל: המשתמש המחובר, בעלים 4.11) — נרשם בתנועות.
 */
function SinceDialog({
  woId,
  centerId,
  machines,
  machineId,
  manager,
  onCancel,
  onDone,
  onRefused,
  startAt = null,
}: {
  woId: string;
  centerId: string;
  machines: { id: string; name: string }[];
  machineId: string;
  manager: boolean;
  /** אחרי שחרור להפסקה: בעבודה מסוף ההפסקה, לא משעה אחורה (בעלים 17.11: "לדייק את הזמנים") */
  startAt?: number | null;
  onCancel: () => void;
  onDone: (machineId: string) => void | Promise<void>;
  onRefused: (text: string) => void | Promise<void>;
}) {
  const { t, server, dir } = useT();
  const me = useProfile();
  const now = useNow();
  // ברירת מחדל (משטח ראשון, בלי SETUP): בעבודה משעה לפני עכשיו, והמשתמש המחובר עובד — אלא אם מדווחים אחרת.
  // נשמר הרגע ולא "כמה אחורה": החלון יכול להישאר פתוח, והשעה שהעובד רואה לא זזה כי השעון התקדם
  const [picked, setPicked] = useState(() => (startAt && startAt < serverNow() ? sinceHeld(Math.floor(startAt / 60_000) * 60_000, serverNow()) : sinceAt(SINCE_BACK_DEFAULT, serverNow())));
  const [opened] = useState(() => performance.now());
  /** מה שהיה נבחר לפני שהאצבע נגעה: הדפדפן מזיז את הסמן כבר בנגיעה, לפני שהוא יודע אם זו בחירה או גלילה */
  const beforeTouch = useRef(picked);
  const at = sinceHeld(picked, now);
  const back = sinceBack(at, now);
  const atTime = fmtTime(new Date(at));
  const ago = back ? t("since.back", { n: back }) : t("since.now");
  const [machine, setMachine] = useState(machineId || machines[0]?.id || "");
  const [workers, setWorkers] = useState<{ userId: string; name: string }[]>([]);
  const [worker, setWorker] = useState(me.userId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (manager) void stationWorkers({ data: centerId }).then((res) => res.ok && setWorkers(res.data));
  }, [manager, centerId]);
  async function save() {
    if (manager && !worker) return setNote(t("since.pickWho"));
    setBusy(true);
    try {
      // הוא עצמו: בלי operatorId, כמו SETUP רגיל שלו — בלי "העובד: X (דווח ע״י X)"
      const res = await startSetup({ data: { woId, machineId: machine, since: new Date(sinceHeld(picked, serverNow())).toISOString(), operatorId: manager && worker !== me.userId ? worker : "" } });
      if (res.ok) await onDone(machine);
      else {
        setNote(server(res.error));
        await onRefused(server(res.error));
      }
    } catch {
      // הבקשה לא חזרה (רשת). אולי היא כן הגיעה לשרת: אז האישור הבא נדחה, והחלון ממשיך להדפסה
      setNote(t("since.noAnswer"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-label={t("since.title")}>
      <div className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 className="text-lg font-bold">{t("since.title")}</h2>
        <p className="text-sm text-muted">{t("since.note")}</p>
        <div className="grid gap-1" dir={dir}>
          {/* גובה קבוע, והתאריך וכמה אחורה בשתי שורות משלהם: אחרת רוחב הטקסט מעביר שורה באמצע גרירה, והפס קופץ מתחת לאצבע */}
          <div className="flex min-h-10 items-center gap-x-2">
            <span className="text-sm font-semibold">{t("since.from")}</span>
            <output dir="ltr" className="shrink-0 text-3xl font-extrabold text-title tabular-nums">
              {atTime}
            </output>
            <span className="ms-auto grid shrink-0 text-end text-sm leading-tight text-muted">
              <span>{fmtDate(new Date(at))}</span>
              <span>{ago}</span>
            </span>
          </div>
          {/* min = שעתיים אחורה, max = עכשיו. בעברית הכיוון מתהפך: עכשיו משמאל, הזמן זורם כמו הטקסט (ותווית מתחת לכל קצה) */}
          <input
            type="range"
            className="finger-range"
            aria-label={t("since.from")}
            aria-valuetext={`${atTime} · ${ago}`}
            min={0}
            max={SINCE_BACK_MAX}
            step={SINCE_STEP}
            value={sinceSlider(at, now)}
            style={{ "--since-back": `${(back / SINCE_BACK_MAX) * 100}%`, "--since-to": dir === "rtl" ? "to right" : "to left" } as CSSProperties}
            onPointerDown={(e) => {
              if (e.isPrimary) beforeTouch.current = picked;
            }}
            // האצבע גוללת (לאורך הפס זו כבר גרירה, ולא מגיע pointercancel): מה שנבחר חוזר
            onPointerCancel={(e) => {
              if (e.isPrimary) setPicked(beforeTouch.current);
            }}
            onChange={(e) => {
              if (performance.now() - opened >= SINCE_DOUBLE_TAP_MS) setPicked(sinceAt(SINCE_BACK_MAX - Number(e.target.value), serverNow()));
            }}
          />
          <div className="grid grid-cols-3 text-sm text-muted">
            <span>{t("since.twoHours")}</span>
            <span className="text-center">{t("since.oneHour")}</span>
            <span className="text-end font-bold text-title">{t("since.now")}</span>
          </div>
        </div>
        {machines.length > 1 ? (
          <label className="grid gap-1 text-sm font-semibold">
            {t("st.machine")}
            <select className="h-12 rounded-lg border border-line bg-card px-3" value={machine} onChange={(e) => setMachine(e.target.value)}>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {manager ? (
          <label className="grid gap-1 text-sm font-semibold">
            {t("since.who")}
            <select className="h-12 rounded-lg border border-line bg-card px-3" value={worker} onChange={(e) => setWorker(e.target.value)}>
              <option value="">{t("since.pick")}</option>
              {/* המשתמש המחובר תמיד ראשון, גם כשאין לו מכונה בתחנה (מנהל): הוא ברירת המחדל */}
              {[{ userId: me.userId, name: me.displayName }, ...workers.filter((w) => w.userId !== me.userId)].map((w) => (
                <option key={w.userId} value={w.userId}>
                  {w.name}
                </option>
              ))}
              <option value="none">{t("since.none")}</option>
            </select>
          </label>
        ) : null}
        {note ? <p className="text-sm font-semibold text-hold-ink">{note}</p> : null}
        <div className="flex gap-2">
          <BarButton disabled={busy || !machine} onClick={() => void save()}>
            {t("since.ok")}
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onCancel}>
            {t("common.cancel")}
          </BarButton>
        </div>
      </div>
    </div>
  );
}

/**
 * "לשחרר את המכונה?" בהפסקת צהריים ובסוף יום (בעלים 17.11, rules/machine-break.ts). השעון של המסך מחליט מתי לשאול — בלי לפנות לשרת כל דקה.
 * אין תשובה עד הזמן: המסך מבקש מהשרת לשחרר (השרת בודק את השעה בעצמו, והזמן נרשם עד רגע השאלה).
 */
function BreakQuestion({ woId, plan, onReleased }: { woId: string; plan: BreakPlan; onReleased: (kind: BreakKind) => void }) {
  const { t, server } = useT();
  const now = useNow();
  const [answers, setAnswers] = useState<BreakAnswer[]>(plan.answers);
  const [busy, setBusy] = useState(false);
  const [lunchAt, setLunchAt] = useState("");
  const [error, setError] = useState("");
  const autoSent = useRef("");
  const ask = dueBreak({ now, startedAt: plan.startedAt, lunchMinute: plan.lunchMinute, hours: plan.hours, answers });

  async function send(answer: "release" | "continue" | "auto") {
    if (!ask) return;
    setBusy(true);
    setError("");
    const res = await answerBreak({ data: { woId, runId: plan.runId, answer, lunchAt: answer === "continue" ? lunchAt : "" } });
    setBusy(false);
    if (!res.ok) {
      // שחרור לבד שהשרת עוד לא קיבל (שעון המסך מקדים): הסריקה הבאה תשחרר
      if (answer !== "auto") setError(server(res.error));
      return;
    }
    if (res.data.released && res.data.kind) return onReleased(res.data.kind);
    // ממשיכים, או שכבר שוחררה ממקום אחר / אין שאלה: לא שואלים שוב עכשיו
    setAnswers((cur) => [...cur, { kind: ask.kind, answer: "continue", at: new Date(serverNow()).toISOString() }]);
  }

  const askKey = ask ? `${ask.kind}-${ask.askAt}` : "";
  useEffect(() => {
    if (!ask || now < ask.deadline || autoSent.current === askKey) return;
    autoSent.current = askKey;
    void send("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, now >= (ask?.deadline ?? Infinity)]);

  if (!ask) return null;
  const lunch = ask.kind === "lunch";
  const title = t(lunch ? "br.lunchTitle" : "br.eodTitle");
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/50 p-4" role="alertdialog" aria-label={title}>
      <div className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4">
        <h2 className="text-lg font-bold">{title}</h2>
        <p className="text-base">{t("br.text", { time: fmtTime(new Date(ask.askAt)), until: fmtTime(new Date(ask.deadline)) })}</p>
        {lunch ? (
          <label className="grid gap-1 text-sm">
            {t("br.myLunch")}
            <TimeInput min="11:30" max="14:30" step={300} value={lunchAt} onChange={(e) => setLunchAt(e.target.value)} className="min-h-11 rounded-lg border border-line bg-card px-2 text-base" />
          </label>
        ) : null}
        {error ? <p role="alert" className="text-sm font-semibold text-late-ink">{error}</p> : null}
        <div className="grid grid-cols-2 gap-2">
          <BarButton disabled={busy} onClick={() => void send("release")}>{t(lunch ? "br.lunchGo" : "br.eodGo")}</BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={() => void send("continue")}>{t(lunch ? "br.lunchStay" : "br.eodStay")}</BarButton>
        </div>
      </div>
    </div>
  );
}

/**
 * "שלט נוסף על אותו משטח" בדיווח בתחנה (הבעלים 13.12): משטח של הפקע הזו ומשטח של פקע אחרת שהונחו על משטח פיזי אחד. בוחרים את המשטח
 * של הפקע (ברירת מחדל: האחרון), סורקים או מקלידים את השלט של השני; בסריקה לתעודה השורות שלהם מסומנות משטח משותף לבד.
 */
function SamePalletDialog({ woId, pallets, onChanged, onClose }: { woId: string; pallets: PalletLabel[]; onChanged: (list: PalletLabel[]) => void; onClose: (done: string) => void }) {
  const { t, server, dir } = useT();
  const mine = pallets.filter((p) => p.kind === "split" && p.destWoNo);
  const [pick, setPick] = useState(mine[0]?.id ?? "");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chosen = mine.find((p) => p.id === pick) ?? null;
  async function send(undo: boolean) {
    if (!chosen || busy || (!undo && !code.trim())) return;
    setBusy(true);
    setError("");
    const res = await samePalletAtStation({ data: { woId, palletId: chosen.id, withCode: code.trim(), undo } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    onChanged(res.data);
    if (undo) return onClose(t("st.samePalletUndone", { no: chosen.destWoNo }));
    const now = res.data.find((p) => p.id === chosen.id);
    onClose(t("st.samePalletDone", { no: chosen.destWoNo, list: (now?.sameAs ?? [code.trim()]).join(", ") }));
  }
  return (
    <div className="no-print fixed inset-0 z-40 grid place-items-center bg-ink/50 p-4">
      <section className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4" dir={dir} role="dialog" aria-label={t("st.samePallet")}>
        <h2 className="text-lg font-bold">{t("st.samePallet")}</h2>
        <p className="text-sm text-muted">{t("st.samePalletHint")}</p>
        {mine.length ? (
          <>
            <p className="text-sm font-semibold">{t("st.samePalletMine")}</p>
            <ul className="grid gap-2">
              {mine.map((p) => (
                <li key={p.id}>
                  <label className="flex min-h-11 items-center gap-3 rounded-lg border border-line px-3">
                    <input type="radio" name="same-mine" className="size-5" checked={pick === p.id} onChange={() => setPick(p.id)} />
                    <span className="flex-1">
                      <bdi className="font-bold" dir="ltr">{p.destWoNo}</bdi> · {p.qty.toLocaleString("en-US")}
                      {p.sameAs?.length ? <span className="block text-xs font-semibold text-[#93650C]">{t("st.samePalletWith", { list: p.sameAs.join(", ") })}</span> : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <label className="grid gap-1 text-sm font-semibold">
              {t("st.samePalletOther")}
              <TextInput dir="ltr" value={code} placeholder="245353/2" autoFocus onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void send(false)} />
            </label>
          </>
        ) : (
          <p className="text-sm font-semibold">{t("st.samePalletNone")}</p>
        )}
        {error ? <p role="alert" className="rounded-lg bg-late px-3 py-2 text-sm font-semibold text-late-ink">{error}</p> : null}
        <div className="grid grid-cols-2 gap-2">
          <BarButton disabled={busy || !chosen || !code.trim()} onClick={() => void send(false)}>
            {t("st.samePalletDo")}
          </BarButton>
          <BarButton tone="ghost" onClick={() => onClose("")}>
            {t("common.cancel")}
          </BarButton>
        </div>
        {chosen?.sameAs?.length ? (
          <button type="button" className="text-sm font-semibold text-muted underline" disabled={busy} onClick={() => void send(true)}>
            {t("st.samePalletUndo", { no: chosen.destWoNo })}
          </button>
        ) : null}
      </section>
    </div>
  );
}
