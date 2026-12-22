/**
 * כרטיס פקע במסך השאילתא (בעלים 2.11.2026: "שיכנס בגודל המסך", "יש דברים שקטנים מדי ודברים שלא בולטים", "בסטנדרטים בינלאומיים").
 *
 * הראש: הפקע, הלקוח והפעולות. מתחתיו פס מספרים אחד: איפה זה עכשיו, תאריך אספקה וחמש הכמויות, כל מספר עם היחידה שלו.
 * מתחת שלושה אזורים לפי רוחב הכרטיס (container, כדי שיעבוד גם בחלון שבמסך התחנה): פרטים ומאפיינים · מסלול וכמויות והוראות ·
 * שילוט וקשרים. שום טקסט קטן מ־13. החישובים: rules/job-card.ts.
 */
import { moduleActive } from "@/lib/platform/module-registry";
import { bareDot } from "@/lib/mes/rules/dies";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { Link } from "@tanstack/react-router";
import { LotTag } from "@/components/lot-tag";
import { GitBranch, History, Pencil, Plus, Printer, Trash2, Truck, Workflow } from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { JobInstructions } from "@/components/all-traits";
import { DueDateDialog } from "@/components/due-date-dialog";
import { CancelSplitDialog, MovementsDialog, plantTime } from "@/components/job-moves";
import { SignPrintDialog } from "@/components/sign-print-dialog";
import { StickerPrintDialog } from "@/components/sticker-print";
import { BarButton, TextInput, useProfile } from "@/components/mes-ui";
import { TraitInput } from "@/components/trait-input";
import { canOpen } from "@/lib/mes/rules/roles";
import { canReadDies } from "@/lib/mes/rules/die-access";
import {
  addStationQty,
  addTraitLater,
  clearRun,
  deleteWo,
  setCustomerOrderNo,
  type CancelInfo,
  type CancelEvent,
  type CardMove,
  type JobCard,
  type JobRel,
} from "@/lib/mes/api";
import { extraBoxLabels, reprintLabel, type BoxSticker } from "@/lib/mes/box-api";
import { listPallets, stockPallet, type PalletLabel } from "@/lib/mes/pallet-api";
import { listFloorPrinters, type StationPrinter } from "@/lib/mes/printer-api";
import { perCartonOf } from "@/lib/mes/rules/carton-count";
import { heDate, heNum, WO_STATUS } from "@/lib/mes/catalog";
import { asStatus } from "@/lib/mes/rules/delivery-status";
import { daysBetweenYmd, fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { SHEET_TONES, sheetLegend, toneOfTypes, unitsOnDie, openSplit, dueState, jobQtyUnit, jobYield, lastMoveAt, lastProduced, orderGap, relationGroups, routeProgress, scrapByUnit, stationUnit, type RelGroupKey, type RelShown } from "@/lib/mes/rules/job-card";
import { qtyUnitAt, type QtyUnit } from "@/lib/mes/rules/move-row";
import { splitStepOf } from "@/lib/mes/rules/rework";
import { routeLock } from "@/lib/mes/rules/route-lock";
import { useTechSheetPrint } from "@/components/tech-sheet";
import { detailsText } from "@/lib/i18n/details";
import { useT, type T } from "@/lib/i18n";
import { JobFlowView } from "@/components/job-flow";
import { familyText, sinceText, WhereNowBlock } from "@/components/where-now";
import type { WhereNow } from "@/lib/mes/rules/where-now";
import { usePhone } from "@/lib/use-phone";

// שקע למודול הרכש (src/modules/registry.ts): הנייר של הפקע — יש במלאי / הוזמן / חסר. נטען רק כשהמודול דולק במפעל
const JobPaper = lazy(() => import("@/modules/purchasing/ui/job-paper").then((m) => ({ default: m.JobPaper })));
const JobBoard = lazy(() => import("@/modules/purchasing/ui/job-board").then((m) => ({ default: m.JobBoard })));
// עבודה אצל ספקים (ext_po): הספק של כל שלב "אצל ספק" בפקע, והזמנות העבודה לספקים שלה
const JobSuppliers = lazy(() => import("@/modules/ext_po/ui/job-suppliers").then((m) => ({ default: m.JobSuppliers })));

/** פקע שבוטלה: מי, מתי ולמה (בעלים 8.11). בכרטיס ובשורה ברשימת השאילתא */
export function CancelNote({ cancel }: { cancel: CancelInfo }) {
  const { t, value } = useT();
  return (
    <span className="block rounded-lg bg-hold px-3 py-1.5 text-sm font-semibold text-hold-ink">
      {cancel.legacy ? t("jc.cancelOld") : t("wo.cancelled")}
      {cancel.at ? ` · ${fmtDateTime(cancel.at)}` : ""}
      {cancel.by ? ` · ${t("jc.cancelBy", { name: cancel.by })}` : ""}
      {cancel.reason ? ` · ${t("jc.cancelReason", { reason: value(cancel.reason) })}` : ""}
      {cancel.by || cancel.reason ? "" : ` · ${t("jc.cancelUnknown")}`}
    </span>
  );
}

/** יומן הביטולים של השורה (בעלים 18.11, 192289: "ביטול הזמנה צריך להיות מתועד!"): כל ביטול וכל החזרה, גם אחרי שהוחזרה */
export function CancelLog({ log }: { log: CancelEvent[] }) {
  const { t, value } = useT();
  return (
    <section className="rounded-lg border border-line px-3 py-2 text-sm" aria-label={t("jc.cancelLog")}>
      <p className="text-xs font-bold text-muted">{t("jc.cancelLog")}</p>
      <ul className="mt-1 grid gap-0.5">
        {log.map((e, i) => (
          <li key={i}>
            <span className="font-semibold">{t(e.action === "cancel" ? "jc.logCancel" : "jc.logRestore")}</span>
            {` · ${fmtDateTime(e.at)} · `}
            {e.by ? t("jc.cancelBy", { name: e.by }) : <span className="text-muted">{t("jc.byUnknown")}</span>}
            {e.reason ? ` · ${t("jc.cancelReason", { reason: value(e.reason) })}` : ""}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "2 שע׳": אותו חישוב כמו בבלוק "איפה הכל עכשיו" */
const since = sinceText;

const NONE = <span className="font-normal text-muted/60">—</span>;
const CHIP = "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold";
const LINK_ACTION = "inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border border-line bg-card px-4 text-sm font-semibold text-title hover:bg-paper";
const INLINE_ACTION = "inline-flex items-center gap-1 text-[13px] font-semibold text-action-ink hover:underline max-md:min-h-11";
/** כמה שורות מההדפסות לפני "עוד": ההיסטוריה לא דוחפת את הכרטיס */
const PRINTED_SHOWN = 5;
/** מעל זה הקשרים יוצאים מהעמודה הצרה לרוחב מלא */
const RELATIONS_IN_RAIL = 4;

export function JobCardView({
  card,
  manager,
  nav,
  onOpen,
  onReload,
  onInfo,
  onError,
  flow,
  where,
}: {
  card: JobCard;
  /** "איפה הכל עכשיו" של כל המשפחה (הבעלים 7.12) — בשאילתא (null עד שנטען). עם הבלוק: שורת מצב אחת בראש, ובטלפון הפרטים מקופלים */
  where?: WhereNow | null;
  manager: boolean;
  /** מסלול הפקע (תרשים זרימה) — בשאילתא (בעלים 16.11). המזהה שממנו בונים: הפקע של הכרטיס, או הבן שחיפשו (מסומן בתרשים) */
  flow?: string;
  /** חזרה לתוצאות וקישור, בשורה של מספר הפקע (במסך התחנה אין) */
  nav?: ReactNode;
  onOpen: (id: string) => void;
  onReload: () => void;
  onInfo: (text: string) => void;
  onError: (text: string) => void;
}) {
  const profile = useProfile();
  const tr = useT();
  const { t, center: centerLabel, trait, server, value: valueText, dir } = tr;
  const wo = card.wo;
  const unit = jobQtyUnit(wo, card.stations);
  // מה שקיבל תווית מיכל ועוד בתחנה הוא חלק מהפקע
  const inJob = wo.qty + wo.boxedHere;
  const made = jobYield({ ...wo, qty: inJob }, unit);
  const unitWord = (u: QtyUnit) => t(u === "sheets" ? "queue.sheetsShort" : "queue.unitsShort");
  const dot = (wo.centerTraits.die?.dot ?? "").trim() || (wo.spec.dieTool ?? "").trim();
  const diePlace = (wo.centerTraits.die?.diePlace ?? "").trim();
  const techSheet = useTechSheetPrint();
  const [movesOpen, setMovesOpen] = useState(false);
  /** מסלול הפקע בחלון (בעלים 16.11). נפתח לבד כשחיפשו בן — flow הוא אז הבן, לא הפקע של הכרטיס */
  const [flowOpen, setFlowOpen] = useState(Boolean(flow && flow !== wo.id));
  const [cancelSplitOpen, setCancelSplitOpen] = useState(false);
  const [editOrder, setEditOrder] = useState(false);
  const [orderNo, setOrderNo] = useState(wo.orderNo);
  const [stickers, setStickers] = useState<{ boxes: BoxSticker[]; centerId: string; why?: string; extra?: boolean } | null>(null);
  const [signs, setSigns] = useState<{ pallets: PalletLabel[]; printers: StationPrinter[]; pickId: string; woId: string } | null>(null);
  const [stockOpen, setStockOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [extraOpen, setExtraOpen] = useState(false);
  const [traitFor, setTraitFor] = useState<({ centerId: string } & JobCard["traits"][number]["empty"][number]) | null>(null);
  /** מנהל עורך תחנה מתוך השאילתא: אותו חלון של "הוראות לפקע", פתוח על התחנה הזו (בעלים 8.11) */
  const [editCenter, setEditCenter] = useState("");
  const [dueOpen, setDueOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fieldsOf, setFieldsOf] = useState("");
  const [allPrinted, setAllPrinted] = useState(false);
  const phone = usePhone();
  const [details, setDetails] = useState(false);
  /** בשאילתא בטלפון: הבלוק "איפה הכל עכשיו" למעלה, והפרטים מקופלים עד שפותחים */
  const folded = where !== undefined && phone && !details;
  /** פקע לבד, שהחלק החי היחיד שלה הוא היא עצמה: במחשב "איפה זה עכשיו" שבפס המספרים כבר אומר את זה. בטלפון הבלוק הוא הסיכום מעל הפרטים המקופלים */
  const whereShown = Boolean(where) && (phone || where!.live.length + where!.done.length > 1 || where!.live.some((p) => p.id !== wo.id));

  /** השלט מצויר במסך ונשלח לסוכן ההדפסה, כמו בשחזור שלט בתחנה: באתר בענן אין דרך אחרת להדפיס */
  /** fromWoId — הפקע שממנה יצא המשטח (ממסלול הפקע: ענף של תת־פקע יוצא ממנה, לא מהפקע של הכרטיס) */
  async function openSign(palletId: string, fromWoId = wo.id) {
    setBusy(true);
    const [list, printers] = await Promise.all([listPallets({ data: fromWoId }), listFloorPrinters()]);
    setBusy(false);
    if (!list.ok) return onError(server(list.error));
    if (!printers.ok) return onError(server(printers.error));
    setSigns({ pallets: list.data, printers: printers.data, pickId: palletId, woId: fromWoId });
  }

  async function reprint(target: { batchId?: string; palletId?: string }, centerId: string) {
    if (target.palletId) return openSign(target.palletId);
    setBusy(true);
    const res = await reprintLabel({ data: { woId: wo.id, spool: false, batchId: target.batchId ?? "", palletId: "" } });
    setBusy(false);
    if (!res.ok) {
      onError(server(res.error));
      return;
    }
    if (res.data.boxes.length) setStickers({ boxes: res.data.boxes, centerId });
    onReload();
  }

  function reprintMove(m: CardMove) {
    if (!m.reprint) return;
    void reprint(m.reprint, card.now.station || wo.steps[0]?.centerId || "");
  }

  async function saveOrderNo() {
    setBusy(true);
    const res = await setCustomerOrderNo({ data: { woId: wo.id, orderNo } });
    setBusy(false);
    if (!res.ok) {
      onError(server(res.error));
      return;
    }
    setEditOrder(false);
    onInfo(res.data.jobs.length > 1 ? t("jc.orderAll", { jobs: res.data.jobs.join(", ") }) : t("jc.orderOne"));
    onReload();
  }

  // שורה ב"קשרים": מספר, מצב וכמות. מק״ט, "פרטים" וסוג רק כשהם מוסיפים משהו (rules/job-card.ts relationGroups)
  const rel = ({ rel: r, kind, item, lot }: RelShown<JobRel>) => (
    <li key={r.id} data-rel={r.woNo} className="flex flex-wrap items-center gap-x-2 rounded-lg px-1.5 py-1 hover:bg-paper">
      {r.kind === "pallet" && r.status === "released" ? (
        // פקע משטח ברצפה: ישר למסך העובד בתחנה שבה הוא נמצא (למשל הדבקה)
        <Link to="/station/$woId" params={{ woId: r.id }} search={{ machineId: "" }} className="font-semibold text-action-ink hover:underline">
          {r.woNo}
        </Link>
      ) : (
        <button type="button" className="font-semibold text-action-ink hover:underline" onClick={() => onOpen(r.id)}>
          {r.woNo}
        </button>
      )}
      {kind ? <span className="rounded bg-wait px-1.5 text-[13px]">{t(`kind.${r.kind}` as "kind.regular")}</span> : null}
      {/* המק״ט: בנים של קומבינציה נבדלים בו. תת־פקע של אותו פריט: לא חוזרים עליו */}
      {item ? (
        <bdi dir="ltr" className="font-semibold text-title">
          {server(r.itemCode)}
        </bdi>
      ) : null}
      {/* "פרטים" של פקע אחרת (Black Box…), בשורה אחת. של אותה הזמנה: כבר בראש הכרטיס */}
      {lot ? <LotTag lot={r.lot} oneLine /> : null}
      <span className="text-[13px] text-muted">
        {WO_STATUS[r.status] ? t(`wo.${r.status}` as "wo.draft") : r.status}
        {r.station ? t("jc.relAt", { center: centerLabel(r.station) }) : ""} · {heNum(r.qty)}
      </span>
      {/* תיאור — רק כשהוא שונה מהפקע הזו, ובשורה אחת */}
      {r.description && r.description !== wo.description ? <span className="min-w-0 max-w-full truncate text-[13px] text-muted sm:max-w-[45ch]">{server(r.description)}</span> : null}
    </li>
  );

  const splitOpen = openSplit(wo.status, card.children);
  // איפה זה עכשיו
  const onStation = Boolean(card.now.station);
  const nowTone = onStation ? "bg-action-tint border-s-action" : wo.status === "done" ? "bg-paper border-s-line" : wo.status === "held" ? "bg-setup border-s-action-deep" : "bg-wait border-s-muted";
  // בתחנה: מתי הגיעה אליה. מחוץ לרצפה: מתי נסגרה, גם אם המשטח האחרון סגר אותה
  const nowWhen = since(onStation ? lastMoveAt(card.movements, card.createdAt) : card.now.since, tr);
  const nowWho = [card.now.machine ? t("jc.machineIs", { name: card.now.machine }) : "", card.now.operator ? t("jc.lastOperator", { name: card.now.operator }) : ""].filter(Boolean).join(" · ");

  // תאריך אספקה
  const due = dueState(card.dueDate, card.dueWaiting, wo.status, israelYmd());
  const dueCell = due.kind === "late" ? "bg-late" : due.kind === "today" || due.kind === "tomorrow" || due.kind === "soon" ? "bg-risk" : "bg-card";
  const dueInk = due.kind === "late" ? "font-semibold text-late-ink" : due.kind === "today" || due.kind === "tomorrow" || due.kind === "soon" ? "font-semibold text-risk-ink" : "";
  const dueWords =
    due.kind === "late"
      ? due.n === 1
        ? t("jc.dueLateOne")
        : t("jc.dueLate", { n: due.n })
      : due.kind === "today"
        ? t("jc.dueToday")
        : due.kind === "tomorrow"
          ? t("jc.dueTomorrow")
          : due.kind === "soon" || due.kind === "later"
            ? t("jc.dueIn", { n: due.n })
            : "";
  const dueMoved = Boolean(card.originalDueDate && card.originalDueDate !== card.dueDate && (card.dueDate || card.dueWaiting));
  const dueGap = dueMoved && card.dueDate && !card.dueWaiting ? daysBetweenYmd(card.originalDueDate, card.dueDate) : 0;
  const canChangeDue = manager && wo.status !== "done" && wo.status !== "cancelled";

  // הכמויות
  const gap = orderGap(card, made.units, wo.status);
  const otherQty = made.ups <= 1 || made.units == null ? null : unit === "sheets" ? { n: made.units, u: "units" as const } : { n: made.sheets, u: "sheets" as const };
  const lastDone = lastProduced(card.stations);
  const producedUnit = lastDone ? stationUnit(lastDone.seq, lastDone.centerId, wo, card.kind) : null;
  // יציאה מהחיתוך שמכפיל: מה שיצא הוא הדיווח × החיתוך
  const cutSeq = wo.cutStepId ? wo.steps.find((s) => s.id === wo.cutStepId)?.seq : undefined;
  const producedQty = lastDone && lastDone.seq === cutSeq ? lastDone.good * wo.sheetCut : card.qty.produced;
  const scrap = scrapByUnit(card.stations, wo, card.kind);
  const scrapBig: QtyUnit = scrap.sheets >= scrap.units ? "sheets" : "units";
  const scrapMain = scrap[scrapBig] || card.qty.scrap;
  const scrapOther = scrap[scrapBig === "sheets" ? "units" : "sheets"];
  const balance = card.qty.ordered - card.qty.shipped;

  // מסלול
  const progress = routeProgress(card.stations);
  const reported = card.stations.some((s) => s.good || s.scrap);
  const die = splitStepOf(wo.steps);
  const units = card.stations.map((s) => (s.stillSheets ? ("sheets" as const) : stationUnit(s.seq, s.centerId, wo, card.kind)));
  const bothUnits = Boolean(die) && units.includes("sheets") && units.includes("units");
  const closed = wo.status === "done" || wo.status === "cancelled";

  // מאפיינים: תחנה שחוזרת בניתוב (Rework) — שורה אחת
  const traitRows = card.traits.filter((ct, i) => card.traits.findIndex((x) => x.centerId === ct.centerId) === i);
  const notesOf = (centerId: string) => wo.stationNotes.filter((n) => n.centerId === centerId && n.text.trim());
  // נייר תמיד מופיע, גם ריק: בלעדיו נראה שהניתוב מתחיל בתחנה שאחריו (בעלים 8.11, 193274)
  const traitShown = (ct: (typeof traitRows)[number]) => ct.centerId === "paper" || ct.filled.length > 0 || ct.centerId === card.now.station || ct.centerId === fieldsOf || notesOf(ct.centerId).length > 0;
  const traitHidden = traitRows.filter((ct) => !traitShown(ct) && ct.empty.length > 0);

  // הוראות והערות: טקסט חופשי שאיש לא ראה בכרטיס. מה שכבר מופיע כמאפיין של תחנה (הערה שעברה לתחנה בפתיחה) — פעם אחת
  const inTraits = new Set(traitRows.flatMap((ct) => ct.filled.map((v) => v.value.trim())));
  const notes = [
    wo.details.trim() !== wo.lot.trim() && wo.details.trim() !== wo.description.trim() ? { label: t("st.jobInstr"), text: wo.details.trim(), shown: detailsText(wo.details.trim(), { t, value: valueText }) } : null,
    { label: t("jc.shipNote"), text: wo.spec.shipNote.trim() },
    // בהזמנה ובהצעה ההערה הפנימית כבר בתוך "הוראות לפקע": לא פעמיים
    manager && !wo.details.includes(wo.spec.internalNote.trim()) ? { label: t("jc.internalNote"), text: wo.spec.internalNote.trim() } : null,
  ].filter((n): n is { label: string; text: string; shown?: string } => Boolean(n?.text && !inTraits.has(n.text)));

  // פרטים מההזמנה: רק מה שמולא. בלי מחיר ותנאי תשלום — גם עובד פותח את הכרטיס
  const size = [wo.spec.lengthMm, wo.spec.widthMm, wo.spec.heightMm].map((v) => v.trim()).filter(Boolean).join("×");
  const product = [valueText(wo.spec.productKind.trim()), size ? t("jc.mm", { v: size }) : ""].filter(Boolean).join(" · ");
  const shipTo = [wo.spec.shipToName.trim(), wo.spec.shipToCity.trim()].filter(Boolean).join(" · ");
  const salesperson = manager ? wo.spec.salesperson.trim() : "";
  // איסוף עצמי (rules/delivery-method): הלקוח אוסף במפעל — מוצג בכרטיס כדי שהמחסן לא יתכנן משלוח
  const pickup = wo.spec.deliveryMethod === "pickup";
  const hasSpec = Boolean(wo.spec.endCustomer.trim() || product || shipTo || salesperson || pickup);

  const priority = wo.spec.priority.trim();
  const priorityShown = priority && priority !== "רגילה" && priority !== "רגיל";

  // קשרים: כל פקע פעם אחת, ורק מה שמבדיל אותה (בעלים 15.11, 1003350)
  const rels = relationGroups(card, { id: wo.id, itemCode: wo.itemCode, lot: wo.lot });
  const relRows = (key: RelGroupKey) => rels.groups.find((g) => g.key === key)?.rows ?? [];
  const hasChain = rels.count > 0 || rels.partsTotal > 0 || card.deliveries.length > 0;
  const chainWide = rels.count > RELATIONS_IN_RAIL;

  const printedRows = [...card.pallets.map((p) => ({ kind: "pallet" as const, p })), ...card.boxBatches.map((b) => ({ kind: "box" as const, b }))];
  const printedShown = allPrinted ? printedRows : printedRows.slice(0, PRINTED_SHOWN);

  const chain = hasChain ? (
    <Facet title={<><GitBranch className="size-4" aria-hidden /> {t("jc.chain")}</>} padded={false}>
      <ul className={`grid gap-1 p-1.5 text-sm ${chainWide ? "gap-x-4 @[40rem]:grid-cols-2 @[68rem]:grid-cols-3" : ""}`}>
        {relRows("parent").length ? (
          <>
            <li className="col-span-full px-1.5 text-[13px] text-muted">{card.parent?.kind === "combo" ? t("jc.fromCombo") : t("jc.parent")}</li>
            {relRows("parent").map(rel)}
          </>
        ) : null}
        {relRows("children").length ? (
          <>
            <li className="col-span-full px-1.5 pt-1 text-[13px] text-muted">{card.kind === "combo" ? t("jc.comboKids") : t("jc.kids")}</li>
            {relRows("children").map(rel)}
            {manager && card.children.some((c) => c.kind === "pallet") ? (
              <li className="col-span-full px-1.5 pt-1">
                <button type="button" className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold text-[#b42318] hover:bg-paper" onClick={() => setCancelSplitOpen(true)}>
                  {t("jc.cancelSplit")}
                </button>
              </li>
            ) : null}
          </>
        ) : null}
        {/* בן של גיליון שיצא במשטחים: הסך של כל החלקים, פעם אחת. החלקים עצמם כבר למעלה; כאן רק מי שלא הופיע */}
        {rels.partsTotal > 0 ? (
          <>
            <li className="col-span-full px-1.5 pt-1 text-[13px] text-muted" data-parts-total>
              {t("jc.ownParts", { n: heNum(rels.partsTotal) })}
              {rels.partsHere > 0 ? ` · ${t("jc.ownPartsHere", { n: heNum(rels.partsHere) })}` : ""}
            </li>
            {relRows("ownParts").map(rel)}
          </>
        ) : null}
        {relRows("siblings").length ? (
          <>
            <li className="col-span-full px-1.5 pt-1 text-[13px] text-muted">{t("jc.siblings")}</li>
            {relRows("siblings").map(rel)}
          </>
        ) : null}
        {relRows("parentPallets").length ? (
          <>
            <li className="col-span-full px-1.5 pt-1 text-[13px] text-muted">{t("jc.parentPallets")}</li>
            {relRows("parentPallets").map(rel)}
          </>
        ) : null}
        {relRows("copiedFrom").length ? (
          <>
            <li className="col-span-full px-1.5 pt-1 text-[13px] text-muted">{t("jc.copiedFrom")}</li>
            {relRows("copiedFrom").map(rel)}
          </>
        ) : null}
        {card.deliveries.length ? (
          <>
            <li className="col-span-full px-1.5 pt-1 text-[13px] text-muted">{t("jc.toCustomer")}</li>
            {card.deliveries.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-2 rounded-lg px-1.5 py-1 hover:bg-paper">
                <Truck className="size-4 text-muted" aria-hidden />
                <Link to="/ship" search={{ doc: d.id } as never} className="font-semibold text-action-ink hover:underline">
                  <bdi dir="ltr">{d.docNo}</bdi>
                </Link>
                <span className="text-[13px] text-muted">
                  {t(`ds.${asStatus(d.status)}`)} · {t("jc.unitsN", { n: heNum(d.qty) })} · {fmtDate(d.docDate)}
                </span>
              </li>
            ))}
          </>
        ) : null}
      </ul>
    </Facet>
  ) : null;

  return (
    // בטלפון שום דבר בכרטיס לא מרחיב את הדף (בעלים 17.11, 1003463: "לא ניתן לראות את התנועות"): כשהדף רחב מהמסך הטלפון מקטין אותו,
    // וחלונות fixed (תנועות, שלט, מסלול) נמדדים מול רוחב הטלפון ויוצאים חתוכים. העמודה מתכווצת, ערכים ארוכים נשברים, ומה שעוד רחב נחתך בכרטיס
    <section className="min-w-0 overflow-x-clip" aria-label={t("jc.card", { no: wo.woNo })}>
      <div className="@container">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {/* ראש: הפקע, הלקוח והפעולות */}
          <div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {nav ? <div className="flex items-center gap-2">{nav}</div> : null}
              <h2 className="text-2xl leading-9 font-extrabold tracking-tight tabular-nums text-title @3xl:text-[28px]">{t("jc.job", { no: wo.woNo })}</h2>
              <div className="flex flex-wrap items-center gap-1.5">
                {where !== undefined ? (
                  // בשאילתא: שורת מצב אחת במקום התגים "הסתיימה" / "פקע בן" (הבעלים 7.12) — הסוג, המצב של הפקע הזו, וכמה פתוחים במשפחה
                  <p data-status-line className="text-[15px] font-semibold text-title">
                    {[
                      card.kind !== "regular" ? t(`kind.${card.kind}` as "kind.regular") : "",
                      splitOpen ? t("wn.split") : WO_STATUS[wo.status] ? t(`wo.${wo.status}` as "wo.draft") : wo.status,
                      where ? familyText(where, wo.id, tr) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : (
                  <span className={`${CHIP} ${wo.status === "released" ? "bg-run text-run-ink" : wo.status === "done" ? "bg-paper text-muted" : "bg-setup text-title"}`}>
                    <span className="size-2 rounded-full bg-current" aria-hidden />
                    {splitOpen ? t("jc.splitOpen", { n: splitOpen }) : WO_STATUS[wo.status] ? t(`wo.${wo.status}` as "wo.draft") : wo.status}
                  </span>
                )}
                {priorityShown ? <span className={`${CHIP} ${priority.includes("דחוף") ? "bg-late text-late-ink" : "bg-risk text-risk-ink"}`}>{t("jc.priority", { v: valueText(priority) })}</span> : null}
                {card.kind !== "regular" && where === undefined ? <span className={`${CHIP} bg-wait text-title`}>{t(`kind.${card.kind}` as "kind.regular")}</span> : null}
                {card.legacyNo ? <span className={`${CHIP} bg-paper text-[13px] text-title ring-1 ring-line`}>{t("jc.legacy", { no: card.legacyNo })}</span> : null}
              </div>
              <div className="ms-auto flex flex-wrap items-center gap-2 max-md:ms-0 max-md:w-full max-md:[&>*]:flex-1">
                <BarButton tone="ghost" onClick={() => setMovesOpen(true)}>
                  <History className="size-4" />
                  {t("jc.moves", { n: card.movements.length })}
                </BarButton>
                {flow ? (
                  <BarButton tone="ghost" onClick={() => setFlowOpen(true)}>
                    <Workflow className="size-4" />
                    מסלול הפקע
                  </BarButton>
                ) : null}
                {wo.status === "released" ? (
                  <Link to="/station/$woId" params={{ woId: wo.id }} search={{ machineId: "" }} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep">
                    {t("jc.station")}
                  </Link>
                ) : null}
                {/* בטלפון: צפייה ותנועות; הדפסה, שינוי ניתוב ומחיקה — מהמחשב. הדף הטכני יוצא מיד למדפסת המשרד, בלי חלון הדפסה (בעלים 2.11.2026) */}
                <button type="button" disabled={techSheet.busy} onClick={() => void techSheet.print(wo.id, onInfo, onError)} title={t("jc.printTraits")} className={`${LINK_ACTION} disabled:opacity-50 max-md:hidden @max-6xl:size-11 @max-6xl:px-0`}>
                  <Printer className="size-4" />
                  <span className="@max-6xl:sr-only">{t("jc.printTraits")}</span>
                </button>
                {/* גם פקע ברצפה (בעלים 23.11): מסך הניתוב נועל מה שעבר, ושינוי לפני התחנה שהפקע בה מעביר אותה (api/route-floor) */}
                {manager && routeOpen(wo) ? (
                  <Link to="/route/$woId" params={{ woId: wo.id }} className={`${LINK_ACTION} max-md:hidden`}>
                    {t("jc.reroute")}
                  </Link>
                ) : null}
                {manager && wo.activeRun ? (
                  <BarButton
                    tone="ghost"
                    disabled={busy}
                    onClick={() =>
                      void clearRun({ data: wo.id }).then((res) => {
                        if (!res.ok) onError(server(res.error));
                        else {
                          onInfo(t("jc.released"));
                          onReload();
                        }
                      })
                    }
                  >
                    {t("jc.releaseMachine")}
                  </BarButton>
                ) : null}
                {manager && !wo.locked && !wo.activeRun ? (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t("jc.delete")}
                    title={t("jc.delete")}
                    className="grid size-11 place-items-center rounded-lg border border-line bg-card text-hold-ink hover:bg-hold disabled:opacity-50 max-md:hidden"
                    onClick={() => {
                      if (!window.confirm(t("jc.deleteAsk", { no: wo.woNo }))) return;
                      void deleteWo({ data: wo.id }).then((res) => {
                        if (!res.ok) onError(server(res.error));
                        else {
                          onInfo(t("jc.deleted"));
                          onOpen("");
                        }
                      });
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                ) : null}
              </div>
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
              <span className="text-base leading-[26px] font-semibold text-title @3xl:text-lg">{wo.customer}</span>
              <LotTag lot={wo.lot} job={wo} size="lg" full className="shrink-0" />
              <bdi dir="ltr" className="text-[15px] font-semibold text-title">
                {server(wo.itemCode)}
              </bdi>
              <bdi className="min-w-0 text-[15px] leading-6 text-ink">{server(wo.description)}</bdi>
            </p>
          </div>

          {where && whereShown ? <WhereNowBlock where={where} current={wo.id} onOpen={onOpen} /> : null}
          {where !== undefined && phone ? (
            <button type="button" data-details-toggle aria-expanded={!folded} className="min-h-11 rounded-lg border border-line bg-card px-4 text-sm font-semibold text-title hover:bg-paper" onClick={() => setDetails((v) => !v)}>
              {folded ? t("wn.details") : t("wn.hideDetails")}
            </button>
          ) : null}
          {folded ? null : (
            <>
          {card.cancel ? <CancelNote cancel={card.cancel} /> : null}
          {card.cancelLog?.length ? <CancelLog log={card.cancelLog} /> : null}
          {profile.modules?.includes("purchasing") && !profile.partnerId && (wo.status === "draft" || wo.status === "held" || wo.status === "released") ? (
            <Suspense fallback={null}>
              <JobPaper woId={wo.id} />
              <JobBoard woId={wo.id} />
            </Suspense>
          ) : null}
          {moduleActive(profile, "ext_po") && !profile.partnerId && (wo.status === "draft" || wo.status === "held" || wo.status === "released") ? (
            <Suspense fallback={null}>
              <JobSuppliers woId={wo.id} />
            </Suspense>
          ) : null}

          {/* פס המספרים */}
          <dl className="grid grid-cols-6 gap-px overflow-hidden rounded-xl border border-line bg-line @xl:grid-cols-10 @5xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1.6fr)_repeat(5,minmax(0,1fr))]">
            <Figure
              span="col-span-6 @xl:col-span-5 @5xl:col-span-1"
              tone={`border-s-[3px] ${nowTone}`}
              label={t("jc.whereNow")}
              end={
                card.now.phase ? (
                  <span className={`rounded px-1.5 font-semibold ${card.now.phase === "setup" ? "bg-setup text-risk-ink" : "bg-run text-run-ink"}`}>{card.now.phase === "setup" ? t("jc.inSetup") : t("jc.inRun")}</span>
                ) : onStation ? (
                  <span className="rounded bg-wait px-1.5 font-semibold text-muted">{wo.activeStarted ? t("jc.notRunning") : t("jc.notStarted")}</span>
                ) : null
              }
              value={
                <>
                  <span className="text-[22px] font-extrabold text-title @6xl:text-[26px]">{onStation ? centerLabel(card.now.station) : splitOpen ? t("jc.splitOpen", { n: splitOpen }) : wo.status === "done" ? t("jc.done") : wo.status === "held" ? t("jc.held") : wo.status === "draft" ? t("jc.onRelease") : t("jc.offFloor")}</span>
                  <span className="ms-2 whitespace-nowrap text-[15px] font-semibold text-ink">{onStation ? t("jc.thereFor", { t: nowWhen }) : t("jc.sinceLast", { t: nowWhen })}</span>
                </>
              }
              sub={nowWho}
              subClass="text-sm text-ink"
            />
            <Figure
              span="col-span-6 @xl:col-span-5 @5xl:col-span-1"
              tone={dueCell}
              label={t("jc.due")}
              end={
                canChangeDue ? (
                  <button type="button" aria-label={t("jc.changeDue")} title={t("jc.changeDue")} className="-my-1 inline-flex h-7 items-center gap-1 rounded-md px-1 font-semibold text-action-ink hover:underline max-md:my-0 max-md:h-11" onClick={() => setDueOpen(true)}>
                    <Pencil className="size-3.5" />
                    {t("jc.changeShort")}
                  </button>
                ) : null
              }
              value={card.dueWaiting ? <span className="text-lg font-bold">{t("jc.dueWaiting")}</span> : card.dueDate ? <span className={due.kind === "late" ? "text-late-ink" : ""}>{heDate(card.dueDate)}</span> : NONE}
              subWrap
              sub={
                dueWords || dueMoved ? (
                  <>
                    {dueWords ? <span className={dueInk}>{dueWords}</span> : null}
                    {dueWords && dueMoved ? " · " : ""}
                    {dueMoved ? (
                      <span title={t("jc.dueWasTitle")}>
                        {t("jc.dueWas", { date: heDate(card.originalDueDate) })}
                        {dueGap ? (
                          <>
                            {" "}
                            <bdi dir="ltr">
                              ({dueGap > 0 ? "+" : ""}
                              {dueGap})
                            </bdi>
                          </>
                        ) : null}
                      </span>
                    ) : null}
                  </>
                ) : null
              }
            />
            <Figure
              span="col-span-2 @5xl:col-span-1"
              label={t("jc.ordered")}
              qty={card.qty.ordered}
              unit={unitWord("units")}
              sub={gap ? (gap > 0 ? t("jc.overOrder", { n: heNum(gap) }) : t("jc.underOrder", { n: heNum(-gap) })) : null}
              subTitle={gap ? t("jc.orderGapTitle", { pct: Math.round(((made.units ?? 0) / card.qty.ordered) * 100) }) : undefined}
            />
            <Figure
              span="col-span-2 @5xl:col-span-1"
              label={t("jc.inJob")}
              qty={inJob}
              unit={unitWord(unit)}
              sub={otherQty ? t("jc.approx", { n: heNum(otherQty.n), unit: unitWord(otherQty.u) }) : null}
              subTitle={otherQty ? (unit === "sheets" ? `${heNum(made.sheets)} × ${heNum(made.ups)} = ${heNum(made.units ?? 0)}` : `${heNum(made.units ?? 0)} ÷ ${heNum(made.ups)} ≈ ${heNum(made.sheets)}`) : undefined}
            />
            <Figure
              span="col-span-2 @5xl:col-span-1"
              label={t("jc.produced")}
              qty={producedQty}
              unit={producedUnit ? unitWord(producedUnit) : undefined}
              sub={lastDone ? t("jc.after", { center: centerLabel(lastDone.centerId) }) : null}
            />
            <Figure
              span="col-span-3 @xl:col-span-2 @5xl:col-span-1"
              tone={scrapMain ? "bg-hold" : undefined}
              valueClass={scrapMain ? "text-hold-ink" : undefined}
              label={t("jc.scrap")}
              qty={scrapMain}
              unit={scrap[scrapBig] ? unitWord(scrapBig) : undefined}
              sub={scrapOther ? `${heNum(scrapOther)} ${unitWord(scrapBig === "sheets" ? "units" : "sheets")}` : null}
            />
            <Figure
              span="col-span-3 @xl:col-span-2 @5xl:col-span-1"
              label={t("jc.shipped")}
              qty={card.qty.shipped}
              unit={unitWord("units")}
              sub={card.qty.shipped > 0 && balance > 0 ? t("jc.balance", { n: heNum(balance) }) : null}
            />
          </dl>

          <div className="grid items-start gap-3 @[40rem]:grid-cols-2 @[68rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_15.5rem] @[90rem]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_19rem]">
            {/* פרטים ומאפיינים */}
            <div className="grid min-w-0 gap-3">
              <Facet title={t("jc.identity")}>
                <dl className={PAIRS}>
                  {editOrder ? (
                    <div className="col-span-full min-w-0">
                      <dt className="text-[13px] leading-[18px] text-muted">{t("jc.customerOrder")}</dt>
                      <dd>
                        <form
                          className="mt-1 flex gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveOrderNo();
                          }}
                        >
                          <TextInput value={orderNo} onChange={(e) => setOrderNo(e.target.value)} aria-label={t("jc.customerOrderLabel")} autoFocus />
                          <BarButton type="submit" disabled={busy || !orderNo.trim()}>
                            {t("common.save")}
                          </BarButton>
                        </form>
                      </dd>
                    </div>
                  ) : (
                    <Pair label={t("jc.customerOrder")}>
                      <span className="flex flex-wrap items-center gap-x-2">
                        {wo.stockBuild ? <span className="rounded-full bg-setup px-2 py-0.5 text-xs font-semibold text-ink">{t("badge.supermarketNoOrder")}</span> : wo.orderNo ? <bdi dir="ltr">{wo.orderNo}</bdi> : NONE}
                        {manager ? (
                          <button type="button" className={INLINE_ACTION} onClick={() => setEditOrder(true)}>
                            <Pencil className="size-3.5" />
                            {t("jc.update")}
                          </button>
                        ) : null}
                      </span>
                    </Pair>
                  )}
                  <Pair label={t("jc.internalOrder")}>{card.orderCode ? <bdi dir="ltr">{card.orderCode}</bdi> : NONE}</Pair>
                  <Pair label={t("jc.type")}>{wo.jobType ? valueText(wo.jobType) : t("jc.regular")}</Pair>
                  <Pair label={t("jc.linked")}>{wo.linked ? <bdi dir="ltr">{wo.linked}</bdi> : NONE}</Pair>
                  <Pair label={t("jc.sheets")}>{made.sheets ? <span className="tabular-nums">{heNum(made.sheets)}</span> : NONE}</Pair>
                  <Pair label={t("jc.perSheet")}>{heNum(unitsOnDie(made.ups, wo.sheetCut))}</Pair>
                  <Pair label={t("jc.cut")}>
                    {wo.sheetCut > 1 ? (
                      <>
                        ×{heNum(wo.sheetCut)}
                        {wo.cutStepId ? t("jc.cutDone") : ""}
                      </>
                    ) : (
                      NONE
                    )}
                  </Pair>
                  <Pair label="DOT">
                    {dot ? (
                      <>
                        <bdi dir="ltr">{bareDot(dot)}</bdi>
                        {/* קישור למחסן המבלטים רק למי שמורשה לראות אותו (Dies PR A3) */}
                        {canOpen(profile, "/dies") || canReadDies(profile) ? (
                          <Link to="/dies" search={{ q: bareDot(dot) }} className="ms-2 font-semibold text-action-ink hover:underline">
                            {t("lookup.dieCard")}
                          </Link>
                        ) : null}
                        {diePlace ? <span className="font-normal text-ink"> · {diePlace}</span> : null}
                      </>
                    ) : (
                      NONE
                    )}
                  </Pair>
                  <Pair label={t("jc.opened")} className="col-span-2">
                    {plantTime(card.createdAt)}
                    {card.createdBy ? ` · ${card.createdBy}` : ""}
                  </Pair>
                  <Pair label={t("jc.releasedAt")} className="col-span-2">
                    {card.releasedAt ? plantTime(card.releasedAt) : NONE}
                  </Pair>
                </dl>
                {hasSpec ? (
                  <dl className={`${PAIRS} ${PAIRS_NEXT}`}>
                    {wo.spec.endCustomer.trim() ? <Pair label={t("jc.endCustomer")}>{wo.spec.endCustomer.trim()}</Pair> : null}
                    {product ? <Pair label={t("jc.product")}>{product}</Pair> : null}
                    {pickup ? (
                      <Pair label={t("pickup.method")}>
                        <b>{t("pickup.pickup")}</b>
                      </Pair>
                    ) : null}
                    {shipTo ? <Pair label={t("jc.shipTo")}>{shipTo}</Pair> : null}
                    {salesperson ? <Pair label={t("jc.salesperson")}>{salesperson}</Pair> : null}
                  </dl>
                ) : null}
              </Facet>

              <Facet title={t("jc.traits")} padded={false}>
                {traitRows.length === 0 ? (
                  <p className="p-3 text-sm text-muted">{t("jc.noTraits")}</p>
                ) : (
                  <>
                    {traitRows.filter(traitShown).map((ct) => {
                      const open = fieldsOf === ct.centerId;
                      const stationNotes = notesOf(ct.centerId);
                      return (
                        <div key={ct.centerId} className={`grid gap-x-3 border-b border-line px-3 py-2 last:border-b-0 @[26rem]:grid-cols-[5.5rem_minmax(0,1fr)] ${ct.centerId === card.now.station ? "bg-action-tint" : ""}`}>
                          <div className="min-w-0">
                            <p className="flex items-center gap-1 text-sm font-bold text-title">
                              {centerLabel(ct.centerId)}
                              {/* בעיפרון ליד השם ולא בשורה משלו: הכרטיס נכנס במסך אחד */}
                              {manager ? (
                                <button
                                  type="button"
                                  aria-label={`${t("st.editCenter")} · ${centerLabel(ct.centerId)}`}
                                  title={t("st.editCenter")}
                                  className="inline-grid size-5 place-items-center rounded text-action-ink hover:bg-paper max-md:size-11"
                                  onClick={() => setEditCenter(ct.centerId)}
                                >
                                  <Pencil className="size-3.5" aria-hidden />
                                </button>
                              ) : null}
                            </p>
                            {ct.empty.length ? (
                              <button
                                type="button"
                                aria-expanded={open}
                                aria-label={t("jc.addFieldsTo", { center: centerLabel(ct.centerId) })}
                                className={`inline-flex min-h-5 items-center gap-1 text-[13px] font-semibold hover:underline max-md:min-h-11 ${manager ? "text-action-ink" : "text-muted"}`}
                                onClick={() => setFieldsOf(open ? "" : ct.centerId)}
                              >
                                {manager ? <Plus className="size-3.5" aria-hidden /> : null}
                                {manager ? t("jc.addField", { n: ct.empty.length }) : t("jc.emptyFields", { n: ct.empty.length })}
                              </button>
                            ) : null}
                          </div>
                          <div className="min-w-0">
                            {ct.filled.length ? (
                              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 @[26rem]:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]">
                                {ct.filled.map((v) => (
                                  <div key={v.key} className={v.key === "note" ? "col-span-full rounded-md bg-setup/60 px-2 py-1" : `min-w-0 ${v.value.length > 60 ? "col-span-full" : v.value.length > 28 ? "col-span-2" : ""}`}>
                                    <dt className="text-[13px] leading-[18px] text-muted">{trait(ct.centerId, v.key, v.label)}</dt>
                                    <dd className={`bidi-auto break-words text-sm leading-5 font-semibold text-title ${v.key === "note" ? "whitespace-pre-line" : ""}`}>{valueText(v.value)}</dd>
                                  </div>
                                ))}
                              </dl>
                            ) : stationNotes.length ? null : (
                              <p className="text-[13px] leading-7 text-muted">{t("jc.noFilled")}</p>
                            )}
                            {stationNotes.map((n) => (
                              <div key={n.text} className={`rounded-md bg-setup/60 px-2 py-1 ${ct.filled.length ? "mt-2" : ""}`}>
                                <p className="text-[13px] leading-[18px] text-muted">{t("jc.stationNote")}</p>
                                <p className="bidi-auto break-words whitespace-pre-line text-sm leading-5 font-semibold text-title">{n.text}</p>
                              </div>
                            ))}
                          </div>
                          {open && ct.empty.length ? (
                            <div className="col-span-full mt-2 flex flex-wrap gap-1.5 rounded-lg bg-paper p-2">
                              {ct.empty.map((fd) => (
                                <button
                                  key={fd.key}
                                  type="button"
                                  disabled={!manager}
                                  title={manager ? t("jc.addLater") : t("jc.managerOnly")}
                                  onClick={() => setTraitFor({ centerId: ct.centerId, ...fd })}
                                  className="inline-flex min-h-8 items-center gap-1 rounded-full border border-dashed border-line bg-card px-2.5 text-[13px] hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11"
                                >
                                  <Plus className="size-3.5" aria-hidden />
                                  {trait(ct.centerId, fd.key, fd.label)}
                                </button>
                              ))}
                              {!manager ? <p className="w-full text-[13px] text-muted">{t("jc.managerOnlyDot")}</p> : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                    {traitHidden.length ? (
                      <p className="flex flex-wrap items-center gap-x-2 border-t border-line px-3 py-2 text-[13px] text-muted first:border-t-0">
                        <span>{t("jc.noFilled")}:</span>
                        {traitHidden.map((ct) => (
                          <button key={ct.centerId} type="button" className="font-semibold text-action-ink hover:underline max-md:min-h-11" onClick={() => setFieldsOf(ct.centerId)}>
                            {centerLabel(ct.centerId)}
                          </button>
                        ))}
                      </p>
                    ) : null}
                  </>
                )}
              </Facet>
            </div>

            {/* מסלול וכמויות, והוראות */}
            <div className="order-first grid min-w-0 gap-3 @[40rem]:order-none">
              <Facet
                title={t("jc.routeQty")}
                end={
                  <>
                    {t("jc.stepsDone", { done: progress.done, all: progress.all })}
                    {progress.next && !closed ? ` · ${t("jc.next", { center: centerLabel(progress.next) })}` : ""}
                  </>
                }
                padded={false}
              >
                <table className="w-full border-collapse text-sm">
                  <caption className="sr-only">{t("jc.routeQty")}</caption>
                  <thead>
                    <tr className="h-7 border-b border-line bg-transparent">
                      <th scope="col" className="ps-3 pe-2 text-start text-[13px] font-semibold">
                        {t("jc.colStation")}
                      </th>
                      <th scope="col" className="w-24 px-2 text-start text-[13px] font-semibold">
                        {t("jc.colGood")}
                      </th>
                      <th scope="col" className="w-14 px-2 text-start text-[13px] font-semibold">
                        {t("jc.colScrap")}
                      </th>
                      <th scope="col" className="hidden w-36 whitespace-nowrap px-3 text-start text-[13px] font-semibold @[26rem]:table-cell">
                        {t("jc.colPrev")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {card.stations.map((s, i) => {
                      const active = s.status === "active";
                      const lastSheets = bothUnits && units[i] === "sheets" && units[i + 1] === "units";
                      // תחנה שעוד לא דיווחה כלום: אין "חוסר", היא רק התחילה
                      const flag =
                        !s.good && !s.scrap ? null : s.flag === "short" ? (
                          <span className="inline-flex h-5 items-center rounded bg-hold px-1.5 text-[13px] font-semibold text-hold-ink">{t("jc.short", { n: heNum(Math.abs(s.diff)) })}</span>
                        ) : s.flag === "over" ? (
                          <span className="inline-flex h-5 items-center rounded bg-setup px-1.5 text-[13px] font-semibold text-risk-ink">{t("jc.over", { n: heNum(s.diff) })}</span>
                        ) : null;
                      return (
                        <tr key={s.seq} aria-current={active ? "step" : undefined} className={`h-8 border-b last:border-b-0 @max-[26rem]:h-10 ${lastSheets ? "border-b-2 border-b-muted/30" : "border-line"} ${active ? "bg-action-tint" : ""}`}>
                          <td className={`ps-3 pe-2 ${active ? "border-s-[3px] border-s-action" : ""}`}>
                            <span className="flex flex-wrap items-center gap-x-1.5 py-1">
                              <span className={`grid size-[22px] shrink-0 place-items-center rounded-full text-[13px] font-semibold tabular-nums ${s.status === "done" ? "bg-run-ink text-card" : active ? "bg-action text-title" : "border border-line bg-card text-muted"}`}>{s.seq}</span>
                              <span className={s.status === "done" ? "font-medium text-title" : active ? "font-bold text-title" : "text-muted"}>{centerLabel(s.centerId)}</span>
                              {active ? <span className="text-[13px] font-semibold text-action-ink">{t("jc.stepActive")}</span> : <span className="sr-only">{s.status === "done" ? t("jc.stepDone") : t("jc.stepPending")}</span>}
                              {s.pass > 1 ? <span className="rounded bg-setup px-1 text-[13px] font-semibold">{t("jc.pass", { n: s.pass })}</span> : null}
                              {s.split ? <span className="rounded bg-wait px-1 text-[13px] font-semibold text-title">{t("jc.split")}</span> : null}
                              {s.seq === cutSeq ? <span className="rounded bg-setup px-1 text-[13px] font-semibold">×{heNum(wo.sheetCut)}</span> : null}
                              {s.fromOld ? <span className="text-[13px] text-muted">{t("jc.fromOld")}</span> : null}
                              {flag ? <span className="@[26rem]:hidden">{flag}</span> : null}
                            </span>
                          </td>
                          <td className="px-2 text-[15px] font-semibold tabular-nums text-title">
                            {s.good ? (
                              <>
                                {heNum(s.good)} <span className="text-[13px] font-normal text-muted">{unitWord(units[i]!)}</span>
                              </>
                            ) : null}
                          </td>
                          <td className="px-2 font-semibold tabular-nums text-hold-ink">{s.scrap ? heNum(s.scrap) : null}</td>
                          <td className="hidden px-3 @[26rem]:table-cell">{flag}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {card.addQty ? (
                  <div className="border-t border-line px-3 py-1.5">
                    {/* מנהל: הפקע נסגרה בתחנה כשהמשטחים הורידו את היתרה ל־0, ובפועל נשאר עוד (api/station-add). למנהל, ולכן בעברית */}
                    <button type="button" className={INLINE_ACTION} disabled={busy} onClick={() => setAddOpen(true)}>
                      <Plus className="size-3.5" aria-hidden />
                      הוספת כמות ב{centerLabel(card.addQty.centerId)}
                    </button>
                  </div>
                ) : null}
                {bothUnits || !reported ? (
                  <div className="grid gap-1 border-t border-line px-3 py-1.5 text-[13px] text-muted">
                    {bothUnits ? <p>{t("jc.unitLegend", { center: centerLabel(die!.centerId) })}</p> : null}
                    {!reported && !card.oldMoves.length ? <p>{t("jc.noQty")}</p> : null}
                    {!reported && card.oldMoves.length ? (
                      <details open={card.oldMoves.length <= 4}>
                        <summary className="cursor-pointer font-semibold">
                          {t("jc.oldMoves")} ({heNum(card.oldMoves.length)})
                        </summary>
                        <div className="mt-1 grid gap-1 text-sm">
                          {card.oldMoves.map((m) => (
                            <p key={`${m.at}${m.from}`} className="flex flex-wrap justify-between gap-x-3 border-t border-line pt-1">
                              <span className="text-title">
                                {/* שמות התחנות כמו שנשמרו בישנה; החץ לפי כיוון השפה */}
                                {server(m.from)} {dir === "rtl" ? "←" : "→"} {server(m.to)}
                                {m.qty ? <b className="ms-2">{heNum(m.qty)}</b> : null}
                              </span>
                              <span className="text-[13px] text-muted">{plantTime(m.at)}</span>
                            </p>
                          ))}
                        </div>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </Facet>

              {notes.length ? (
                <section className="@container min-w-0 rounded-xl border border-action/40 bg-action-tint">
                  <h3 className="flex h-9 items-center border-b border-action/30 px-3 text-sm font-bold text-title">{t("jc.notes")}</h3>
                  <div className="py-1.5">
                    {notes.map((n) => (
                      <div key={n.label} className="grid gap-x-3 px-3 py-1.5 @xl:grid-cols-[6.5rem_minmax(0,1fr)]">
                        <p className="text-[13px] font-semibold text-action-ink">{n.label}</p>
                        <p className="bidi-auto break-words whitespace-pre-line text-sm leading-5 text-title">{n.shown ?? n.text}</p>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>

            {/* שילוט וקשרים */}
            <div className="grid min-w-0 gap-3 @[40rem]:col-span-2 @[40rem]:grid-cols-2 @[68rem]:col-span-1 @[68rem]:grid-cols-1">
              <Facet title={t("jc.printed")}>
                {printedRows.length === 0 ? (
                  <p className="text-sm text-muted">{t("jc.noPrinted")}</p>
                ) : (
                  <ul className="-my-1.5 text-sm">
                    {printedShown.map((row) =>
                      row.kind === "pallet" ? (
                        <PrintedRow
                          key={row.p.id}
                          name={row.p.palletNo ? t("jc.palletSign", { n: row.p.shipNo || row.p.palletNo }) : t("jc.jobSign")}
                          meta={
                            <>
                              {heNum(row.p.qty)} {unitWord(row.p.toCenter ? qtyUnitAt(row.p.toCenter, wo.steps) : unit)}
                              {row.p.destWoNo ? t("jc.dest", { no: row.p.destWoNo }) : ""} · {plantTime(row.p.at)}
                            </>
                          }
                          label={t("jc.reprint")}
                          disabled={busy}
                          onReprint={() => void reprint({ palletId: row.p.id }, "")}
                        />
                      ) : (
                        <PrintedRow
                          key={row.b.batchId}
                          name={t(row.b.extra ? "jc.boxExtra" : "jc.boxBatch", { n: row.b.boxes })}
                          meta={
                            <>
                              {t("jc.unitsN", { n: heNum(row.b.qty) })} · {centerLabel(row.b.center)} · {plantTime(row.b.at)}
                            </>
                          }
                          label={t("jc.reprint")}
                          disabled={busy}
                          onReprint={() => void reprint({ batchId: row.b.batchId }, row.b.center)}
                        />
                      ),
                    )}
                  </ul>
                )}
                {printedRows.length > PRINTED_SHOWN && !allPrinted ? (
                  <button type="button" className={`${INLINE_ACTION} mt-2`} onClick={() => setAllPrinted(true)}>
                    {t("jc.moreN", { n: printedRows.length - PRINTED_SHOWN })}
                  </button>
                ) : null}
                {card.reprints ? <p className="mt-2 text-[13px] text-muted">{t("jc.reprints", { n: card.reprints })}</p> : null}
                {card.canPrint && (wo.status === "released" || wo.status === "done") ? (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                    {card.warehouse !== null ? (
                      <button type="button" className={INLINE_ACTION} disabled={busy} onClick={() => setStockOpen(true)}>
                        <Plus className="size-3.5" aria-hidden />
                        שלט למשטח במחסן
                      </button>
                    ) : null}
                    <button type="button" className={INLINE_ACTION} disabled={busy} onClick={() => setExtraOpen(true)}>
                      <Plus className="size-3.5" aria-hidden />
                      מדבקות נוספות
                    </button>
                  </div>
                ) : null}
              </Facet>
              {chainWide ? null : chain}
            </div>
          </div>

          {chainWide ? chain : null}

          {card.sheet ? (
            <Facet title={t("jc.sheetLayout") + (card.kind === "combo" ? "" : t("jc.sheetOfCombo", { no: card.sheet.comboWoNo }))}>
              <p className="mb-2 text-sm text-muted">
                {t("jc.slots", { slots: card.sheet.slots, sheets: heNum(card.sheet.sheets) })}
                {card.sheet.empty ? t("jc.empty", { n: card.sheet.empty }) : ""}
                {card.sheet.leftovers.length ? t("jc.leftovers", { list: card.sheet.leftovers.map((l) => `${l.woNo} ${heNum(l.qty)}`).join(", ") }) : ""}
              </p>
              {(() => {
                const sheet = card.sheet;
                const itemByNo = new Map<string, string>([
                  ...wo.parts.map((p) => [p.childNo, p.itemCode] as const),
                  ...card.siblings.map((x) => [x.woNo, x.itemCode] as const),
                  [wo.woNo, wo.itemCode],
                ]);
                const tones = toneOfTypes(sheet.layout);
                const legend = sheetLegend(sheet.layout, (no) => itemByNo.get(no) ?? "");
                return (
                  <>
                    <div className="grid grid-cols-2 gap-1.5 @xl:grid-cols-4 @5xl:grid-cols-8">
                      {sheet.layout.map((c) => (
                        <div
                          key={c.slot}
                          className={`rounded-lg border px-2 py-1.5 text-center text-sm ${c.typeId ? `${SHEET_TONES[tones.get(c.typeId) ?? 0]} ${c.label === wo.woNo ? "border-action" : "border-action/40"}` : "border-dashed border-line bg-paper text-muted"}`}
                        >
                          <p className="text-[13px] opacity-75">{t("jc.slot", { n: c.slot })}</p>
                          <p className="font-semibold">{c.typeId ? c.label : t("jc.emptySlot")}</p>
                          <p className="text-[13px]">{c.typeId ? heNum(c.qty) : "—"}</p>
                        </div>
                      ))}
                    </div>
                    {legend.length ? (
                      <ul className="mt-2 grid gap-1 text-sm" aria-label={t("jc.legend")}>
                        {legend.map((r) => (
                          <li key={r.typeId} className="flex items-center gap-2">
                            <span className={`size-4 shrink-0 rounded border border-action/40 ${SHEET_TONES[r.tone]}`} aria-hidden />
                            <bdi dir="ltr" className="font-semibold">{r.label}</bdi>
                            {r.item ? <bdi dir="ltr" className="text-muted">{server(r.item)}</bdi> : null}
                            <span className="ms-auto tabular-nums">{t("jc.legendCount", { n: heNum(r.count) })}</span>
                          </li>
                        ))}
                        <li className="flex justify-between border-t border-line pt-1 font-semibold">
                          <span>{t("jc.legendTotal")}</span>
                          <span className="tabular-nums">{heNum(legend.reduce((n, r) => n + r.count, 0))}</span>
                        </li>
                      </ul>
                    ) : null}
                  </>
                );
              })()}
            </Facet>
          ) : null}
            </>
          )}
        </div>
      </div>

      {/* מחוץ ל־container: בתוכו fixed נמדד מול המיכל ולא מול המסך */}
      {techSheet.stage}
      {movesOpen ? (
        <MovementsDialog
          woNo={wo.woNo}
          moves={card.movements}
          manager={manager}
          onClose={() => setMovesOpen(false)}
          onUndone={(text) => {
            onInfo(text);
            onReload();
          }}
          onReprint={reprintMove}
        />
      ) : null}
      {cancelSplitOpen ? (
        <CancelSplitDialog
          woId={wo.id}
          onClose={() => setCancelSplitOpen(false)}
          onDone={(text) => {
            setCancelSplitOpen(false);
            onInfo(text);
            onReload();
          }}
        />
      ) : null}
      {dueOpen ? (
        <DueDateDialog
          target={{ woId: wo.id, label: t("jc.job", { no: wo.woNo }), current: card.dueDate, original: card.originalDueDate, waiting: card.dueWaiting }}
          onClose={() => setDueOpen(false)}
          onDone={(text) => {
            setDueOpen(false);
            onInfo(text);
            onReload();
          }}
        />
      ) : null}
      {/* מסלול הפקע — מהזמנה עד חתימה, כתרשים זרימה (בעלים 16.11, סקיצה 3). חלון השלט נפתח מעליו */}
      {flow && flowOpen ? (
        <div
          className="no-print fixed inset-0 z-50 overflow-auto bg-ink/40 p-2 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`מסלול הפקע ${wo.woNo}`}
          onKeyDown={(e) => e.key === "Escape" && setFlowOpen(false)}
        >
          <div className="mx-auto w-full max-w-6xl">
            <JobFlowView
              woId={flow}
              onClose={() => setFlowOpen(false)}
              onOpen={(id) => {
                setFlowOpen(false);
                onOpen(id);
              }}
              onSign={(fromWoId, palletId) => void openSign(palletId, fromWoId)}
            />
          </div>
        </div>
      ) : null}
      {signs ? (
        <SignPrintDialog
          woId={signs.woId}
          centerId={signs.pallets.find((p) => p.id === signs.pickId)?.fromCenterId ?? ""}
          pallets={signs.pallets}
          printers={signs.printers}
          defaultPrinterId={signs.printers.find((p) => p.name === signs.pallets.find((x) => x.id === signs.pickId)?.printerName)?.id ?? ""}
          pickId={signs.pickId}
          onStickers={(boxes) => {
            setSigns(null);
            setStickers({ boxes, centerId: card.now.station || wo.steps[0]?.centerId || "" });
          }}
          onClose={(printed) => {
            setSigns(null);
            if (printed) onInfo(printed);
            onReload();
          }}
        />
      ) : null}
      {addOpen && card.addQty ? (
        <AddQtyDialog
          woId={wo.id}
          woNo={wo.woNo}
          center={centerLabel(card.addQty.centerId)}
          max={card.addQty.max}
          onClose={() => setAddOpen(false)}
          onDone={(text) => {
            setAddOpen(false);
            onInfo(text);
            onReload();
          }}
        />
      ) : null}
      {stockOpen ? (
        <StockPalletDialog
          woId={wo.id}
          woNo={wo.woNo}
          warehouse={card.warehouse ?? 0}
          onClose={() => setStockOpen(false)}
          onDone={(palletId) => {
            setStockOpen(false);
            onReload();
            void openSign(palletId);
          }}
        />
      ) : null}
      {extraOpen ? (
        <ExtraLabelsDialog
          woId={wo.id}
          woNo={wo.woNo}
          perBox={perCartonOf(wo.centerTraits.pack?.perCarton || wo.centerTraits.glue?.perCarton)}
          onClose={() => setExtraOpen(false)}
          onDone={(boxes) => {
            setExtraOpen(false);
            setStickers({ boxes, centerId: card.now.station || wo.steps[0]?.centerId || "", extra: true });
            onReload();
          }}
        />
      ) : null}
      {stickers ? (
        <StickerPrintDialog
          key={stickers.boxes[0]?.id}
          boxes={stickers.boxes}
          centerId={stickers.centerId}
          why={stickers.why}
          reprint={!stickers.extra}
          onClose={() => setStickers(null)}
          onNote={onInfo}
          onFailed={(boxes, why) => setStickers((cur) => cur ?? { boxes, centerId: stickers.centerId, why })}
        />
      ) : null}
      {editCenter ? (
        <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label={`${t("st.jobInstr")} ${wo.woNo}`}>
          <section className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-xl border border-line bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {t("st.jobInstr")} {wo.woNo}
              </h2>
              <button type="button" className="font-semibold text-action-ink" onClick={() => setEditCenter("")}>
                {t("common.close")}
              </button>
            </div>
            <JobInstructions woId={wo.id} current={editCenter} edit onSaved={() => onReload()} />
          </section>
        </div>
      ) : null}
      {traitFor ? (
        <TraitDialog
          woId={wo.id}
          woNo={wo.woNo}
          field={traitFor}
          onClose={() => setTraitFor(null)}
          onDone={(text) => {
            setTraitFor(null);
            onInfo(text);
            onReload();
          }}
        />
      ) : null}
    </section>
  );
}

/** הוספת כמות בתחנה שהמשטחים סגרו: כמה וסיבה. העובד מדווח אחר כך משטח כרגיל. למנהל, ולכן בעברית */
/** שינוי ניתוב פתוח: טיוטה, או פקע ברצפה שהניתוב שלה לא נעול כולו (לא בממתין למשלוח, לא סגורה). פקע שממתינה לפיצול — בפקע האיחוד */
function routeOpen(wo: { status: string; steps: { seq: number; centerId: string; status: string }[]; activeStarted: boolean }): boolean {
  if (wo.status === "draft") return true;
  return wo.status === "released" && !routeLock(wo.status, wo.steps, wo.activeStarted).frozen;
}

function AddQtyDialog({ woId, woNo, center, max, onClose, onDone }: { woId: string; woNo: string; center: string; max: number; onClose: () => void; onDone: (text: string) => void }) {
  const { server } = useT();
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const res = await addStationQty({ data: { woId, qty: Number(qty), reason } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    onDone(`נוספו ${heNum(res.data.qty)} יח׳ ב${center}. מדווחים עליהן משטח בתחנה`);
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="add-qty-title" className="w-full max-w-md rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="add-qty-title" className="text-lg font-bold">
          הוספת כמות ב{center} · פקע {woNo}
        </h2>
        <p className="mt-1 text-sm text-muted">
          המשטחים הורידו את היתרה ל־0 והפקע נסגרה ב{center}. אם בפועל נשאר עוד, פותחים כאן את הכמות, והעובד מדווח עליה משטח כרגיל. נרשם בתנועות, וביטול שלו סוגר שוב. עד {heNum(max)}, מה שכבר יצא מהתחנה.
        </p>
        <label className="mt-3 grid gap-1 text-sm font-semibold">
          כמה להוסיף
          <TextInput inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/D/g, ""))} autoFocus />
        </label>
        <label className="mt-3 grid gap-1 text-sm font-semibold">
          סיבה
          <TextInput value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </label>
        {error ? <p className="mt-2 rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          <BarButton disabled={busy || !Number(qty) || reason.trim().length < 3} onClick={() => void save()}>
            הוספה
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </section>
    </div>
  );
}

/** שלט למשטח שעומד במחסן, בפקע מהמערכת הישנה: נרשם משטח, ומיד נפתח חלון ההדפסה. למנהל ייצור ולאדמיניסטרציה, ולכן בעברית */
function StockPalletDialog({ woId, woNo, warehouse, onClose, onDone }: { woId: string; woNo: string; warehouse: number; onClose: () => void; onDone: (palletId: string) => void }) {
  const { server } = useT();
  const [qty, setQty] = useState("");
  const [no, setNo] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const res = await stockPallet({ data: { woId, qty: Number(qty), palletNo: Number(no) || 0 } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    onDone(res.data.palletId);
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="stock-pallet-title" className="w-full max-w-md rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="stock-pallet-title" className="text-lg font-bold">
          שלט למשטח במחסן · פקע {woNo}
        </h2>
        <p className="mt-1 text-sm text-muted">
          הפקע מהמערכת הישנה, ולמשטחים שלה אין רישום כאן. נרשם משטח כמו מהתחנה האחרונה, עם ברקוד שנסרק לתעודה. במחסן רשום {heNum(warehouse)}. אם המשטחים יותר מזה, במחסן יירשמו המשטחים. משטח כזה מוציאים בסריקה.
        </p>
        <label className="mt-3 grid gap-1 text-sm font-semibold">
          כמות במשטח
          <TextInput inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} autoFocus />
        </label>
        <label className="mt-3 grid gap-1 text-sm font-semibold">
          מספר משטח (לא חובה: המספר הבא)
          <TextInput inputMode="numeric" maxLength={4} value={no} onChange={(e) => setNo(e.target.value.replace(/\D/g, ""))} />
        </label>
        {error ? <p className="mt-2 rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          <BarButton disabled={busy || !Number(qty)} onClick={() => void save()}>
            רישום והדפסה
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </section>
    </div>
  );
}

/** מדבקות נוספות מהשאילתא: הדפסה בלבד, שום כמות לא זזה */
function ExtraLabelsDialog({ woId, woNo, perBox, onClose, onDone }: { woId: string; woNo: string; perBox: number; onClose: () => void; onDone: (boxes: BoxSticker[]) => void }) {
  const { server } = useT();
  const [total, setTotal] = useState("");
  const [per, setPer] = useState(perBox > 0 ? String(perBox) : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const count = Number(per) > 0 && Number(total) > 0 ? Math.ceil(Number(total) / Number(per)) : 0;
  async function save() {
    setBusy(true);
    const res = await extraBoxLabels({ data: { woId, totalQty: Number(total), unitsPerBox: Number(per) } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    onDone(res.data.boxes);
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="extra-labels-title" className="w-full max-w-md rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="extra-labels-title" className="text-lg font-bold">
          מדבקות נוספות · פקע {woNo}
        </h2>
        <p className="mt-1 text-sm text-muted">הדפסה בלבד: זה לא דיווח, והכמויות בפקע לא משתנות.</p>
        <label className="mt-3 grid gap-1 text-sm font-semibold">
          סה״כ כמות
          <TextInput inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value.replace(/\D/g, ""))} autoFocus />
        </label>
        <label className="mt-3 grid gap-1 text-sm font-semibold">
          כמות יחידות בקופסא
          <TextInput inputMode="numeric" value={per} onChange={(e) => setPer(e.target.value.replace(/\D/g, ""))} />
        </label>
        {count ? <p className="mt-2 text-sm font-semibold">{heNum(count)} מדבקות</p> : null}
        {error ? <p className="mt-2 rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          <BarButton disabled={busy || !count} onClick={() => void save()}>
            המשך להדפסה
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </section>
    </div>
  );
}

function TraitDialog({
  woId,
  woNo,
  field,
  onClose,
  onDone,
}: {
  woId: string;
  woNo: string;
  /** השדה כמו שהוא מוגדר: רשימה, מחסן או טקסט — אותו שדה של ההזנה הרגילה (בעלים 13.12, 1003671D: "חסר בחירה מרשימה") */
  field: { centerId: string } & JobCard["traits"][number]["empty"][number];
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const { t, center: centerLabel, trait, server } = useT();
  const label = trait(field.centerId, field.key, field.label);
  const [value, setValue] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const res = await addTraitLater({ data: { woId, centerId: field.centerId, key: field.key, value } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      setConfirming(false);
      return;
    }
    onDone(t("jc.traitAdded", { label, value }));
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="trait-title" className="w-full max-w-md rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="trait-title" className="text-lg font-bold">
          {t("jc.traitTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted">{t("jc.traitNote", { no: woNo, center: centerLabel(field.centerId) })}</p>
        {!confirming ? (
          <div className="mt-3 grid gap-1 text-sm font-semibold">
            <span>{label}</span>
            <TraitInput field={field} label={label} value={value} onChange={setValue} />
          </div>
        ) : (
          <p className="mt-3 rounded-lg bg-setup/60 px-3 py-2 text-sm">
            {t("jc.traitConfirm")} <span className="font-semibold">{label}</span> = <span className="font-semibold">{value}</span>?
          </p>
        )}
        {error ? <p className="mt-2 rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          {confirming ? (
            <BarButton disabled={busy} onClick={() => void save()}>
              {t("jc.traitAdd")}
            </BarButton>
          ) : (
            <BarButton disabled={!value.trim()} onClick={() => setConfirming(true)}>
              {t("common.continue")}
            </BarButton>
          )}
          <BarButton tone="ghost" onClick={onClose}>
            {t("common.cancel")}
          </BarButton>
        </div>
      </section>
    </div>
  );
}

/** אזור בכרטיס: כותרת אחת, ותוכן. הכרטיס והאזור נמדדים לפי הרוחב שלהם ולא לפי רוחב המסך */
function Facet({ title, end, padded = true, children }: { title: ReactNode; end?: ReactNode; padded?: boolean; children: ReactNode }) {
  return (
    <section className="@container min-w-0 rounded-xl border border-line bg-card">
      <h3 className="flex min-h-9 flex-wrap items-center gap-x-1.5 border-b border-line px-3 text-sm font-bold text-title">
        {title}
        {end ? <span className="ms-auto text-[13px] font-medium text-muted">{end}</span> : null}
      </h3>
      <div className={padded ? "p-3" : ""}>{children}</div>
    </section>
  );
}

/** תא בפס המספרים: תווית, מספר גדול עם היחידה, ושורת הסבר. בלי הסבר — אותו גובה, שהפס יישאר ישר */
function Figure({
  span,
  tone = "bg-card",
  label,
  end,
  value,
  qty,
  unit,
  valueClass = "",
  sub,
  subTitle,
  subWrap = false,
  subClass = "text-[13px] leading-[18px] text-muted",
}: {
  span: string;
  tone?: string;
  label: string;
  end?: ReactNode;
  value?: ReactNode;
  qty?: number;
  unit?: string;
  valueClass?: string;
  sub?: ReactNode;
  subTitle?: string;
  /** שורה שאסור שתיחתך: תאריך האספקה המקורי */
  subWrap?: boolean;
  subClass?: string;
}) {
  const zero = qty === 0;
  return (
    <div className={`min-w-0 px-3 py-2.5 ${tone} ${span}`}>
      <dt className="flex items-center justify-between gap-2 text-[13px] leading-[18px] font-medium text-muted">
        <span>{label}</span>
        {end}
      </dt>
      <dd className={`flex flex-wrap items-baseline gap-x-1 text-xl leading-[30px] tabular-nums @6xl:text-2xl ${zero ? "font-medium text-muted" : "font-bold text-title"} ${valueClass}`}>
        {value ?? (
          <>
            <bdi dir="ltr">{heNum(qty ?? 0)}</bdi>
            {unit && !zero ? <span className="text-[13px] font-medium text-muted">{unit}</span> : null}
          </>
        )}
      </dd>
      {sub ? (
        <dd className={`${subWrap ? "" : "truncate"} ${subClass}`} title={subTitle ?? (typeof sub === "string" ? sub : undefined)}>
          {sub}
        </dd>
      ) : (
        <dd className="h-[18px] @max-xl:hidden" aria-hidden />
      )}
    </div>
  );
}

const PAIRS = "grid grid-cols-2 gap-x-3 gap-y-2 @[24rem]:grid-cols-4 @[40rem]:grid-cols-6";
const PAIRS_NEXT = "mt-2 border-t border-line pt-2";

/** תווית מעל ערך, באותו מקום בכל פקע. ריק — קו, שהמקומות לא יזוזו */
function Pair({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="text-[13px] leading-[18px] text-muted">{label}</dt>
      <dd className="min-h-5 break-words text-[15px] leading-5 font-semibold text-title">{children}</dd>
    </div>
  );
}

function PrintedRow({ name, meta, label, disabled, onReprint }: { name: string; meta: ReactNode; label: string; disabled: boolean; onReprint: () => void }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-t border-line py-1.5 first:border-t-0">
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-title">{name}</span>
        <span className="block text-[13px] leading-[18px] tabular-nums text-muted">{meta}</span>
      </span>
      <button type="button" disabled={disabled} aria-label={label} title={label} onClick={onReprint} className="grid size-9 place-items-center rounded-md text-muted hover:bg-paper hover:text-title disabled:opacity-40 max-md:size-11">
        <Printer className="size-4" />
      </button>
    </li>
  );
}
