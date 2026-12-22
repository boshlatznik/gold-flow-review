import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Package, ScanLine, Search, X } from "lucide-react";
import type { MixedKidAt } from "@/lib/mes/pallet-api";
import { LotTag } from "@/components/lot-tag";
import { CustomerOrder } from "@/components/customer-order";
import { customerOrderHay } from "@/lib/mes/rules/customer-order";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, Shell, useProfile } from "@/components/mes-ui";
import { ScanDialog } from "@/components/scan-dialog";
import { MaterialsPanel } from "@/components/materials-panel";
import { QaPanel } from "@/components/dispatch/qa-panel";
import { TrucksWhereLink } from "@/components/trucks-where-link";
import {
  findScannedJob,
  listQueue,
  pantoneShares,
  type QueueRow,
} from "@/lib/mes/api";
import { heDate, heNum } from "@/lib/mes/catalog";
import { comboMembers, jobFromScan } from "@/lib/mes/rules/scan-code";
import { samePalletNo } from "@/lib/mes/rules/pallet-merge";
import { israelYmd } from "@/lib/mes/rules/dates";
import { dotKey, dotText } from "@/lib/mes/rules/dies";
import {
  dotCounts,
  orderQueue,
  type QueueSort,
} from "@/lib/mes/rules/queue-order";
import { isSideLot, sideOf } from "@/lib/mes/rules/two-sided";
import { useT } from "@/lib/i18n";
import { TabletHomeButton } from "@/components/tablet-mode";
import { safeLocal } from "@/lib/safe-storage";

export const Route = createFileRoute("/_app/queue/$centerId")({
  // מה שלא בכתובת לא נוסף אליה: בלי זה כל פתיחה ישירה עברה הפניה (307) וסיבוב נוסף לשרת
  validateSearch: (search: Record<string, unknown>): { machineId?: string } => (typeof search.machineId === "string" ? { machineId: search.machineId } : {}),
  component: QueuePage,
});

/**
 * פריסת העמודות: פק״ע, ואחריה העמודות הראשיות — תאריך אספקה ו־DOT; העבודה בשורה אחת; כמות ותחנה הבאה בצד.
 * בטלפון כרטיס (בעלים 3.11.2026: "שם הלקוח, שם העבודה, פקע, מקט, כמות"), מאותם תאים, בסדר אחר: פקע וכמות · לקוח · עבודה · קו דק · מק״ט ואספקה זה ליד זה כשיש מקום · DOT · פרטים. שלושה עד ארבעה קווי טקסט, שיכנסו כמה כרטיסים במסך
 */
const COLS = "sm:grid-cols-[7rem_7rem_8rem_8rem_minmax(0,1fr)_minmax(0,9rem)_minmax(0,10rem)_6.5rem_8rem]";
/** פרט בכרטיס שבטלפון: תווית וערך */
const CARD_ROW = "max-sm:mt-1.5 max-sm:flex max-sm:min-w-0 max-sm:max-w-full max-sm:items-baseline max-sm:gap-1.5";
const CARD_LABEL = "shrink-0 text-[13px] font-normal text-muted sm:hidden";
/** לקוח ושם עבודה בכיוון של עצמם — בטלפון, שכל אחד בשורה משלו. במחשב הם רצף אחד בכיוון הדף, כמו שהיה */
const CARD_BIDI = "bidi-auto sm:[unicode-bidi:normal]";

/** המיון נשמר אחרי רענון */
const SORT_KEY = "nativ-queue-sort";
function savedSort(): QueueSort {
  try {
    return safeLocal.getItem(SORT_KEY) === "dot" ? "dot" : "due";
  } catch {
    return "due";
  }
}

/** גוונים בהירים ל־DOT שחוזר בכמה פקעות בתור — אותו מבלט, אותו צבע */
const DOT_HUES = [
  "#dbeafe",
  "#dcfce7",
  "#fef3c7",
  "#fce7f3",
  "#ede9fe",
  "#ccfbf1",
  "#ffedd5",
  "#e0e7ff",
  "#f5f5c4",
  "#f3e8ff",
];
const DOT_EDGE = [
  "#3b82f6",
  "#16a34a",
  "#d97706",
  "#db2777",
  "#7c3aed",
  "#0d9488",
  "#ea580c",
  "#4f46e5",
  "#a3a30a",
  "#9333ea",
];
function hueOf(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % DOT_HUES.length;
}

/** ימים עד האספקה (שלילי = באיחור), לפי היום בישראל */
function dueIn(due: string): number {
  const today = Date.parse(israelYmd());
  const at = Date.parse(due.slice(0, 10));
  return Number.isFinite(at) ? Math.round((at - today) / 86_400_000) : 0;
}
function DueNote({ due }: { due: string }) {
  const { t } = useT();
  if (!due) return null;
  const d = dueIn(due);
  if (d < 0)
    return (
      <span className="block text-xs font-bold text-hold-ink max-sm:text-[13px]">
        {t("due.late", { n: heNum(-d) })}
      </span>
    );
  if (d === 0)
    return (
      <span className="block text-xs font-bold text-hold-ink max-sm:text-[13px]">
        {t("due.today")}
      </span>
    );
  return (
    <span className="block text-xs text-muted max-sm:text-[13px]">
      {d === 1 ? t("due.tomorrow") : t("due.inDays", { n: heNum(d) })}
    </span>
  );
}

function QueuePage() {
  const { centerId } = Route.useParams();
  const { machineId = "" } = Route.useSearch();
  const navigate = useNavigate();
  const profile = useProfile();
  const { t, center: centerLabel, server, value, dir } = useT();
  const dirArrow = dir === "rtl" ? "←" : "→";
  const [rows, setRows] = useState<QueueRow[]>([]);
  // יש QA במפעל: מגיע בתשובת התור עצמה, בלי קריאה נוספת (LOGIX-4)
  const [qaOn, setQaOn] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [scanning, setScanning] = useState(false);
  /** שלט משטח מעורב שנסרק: הסוגים שעליו שממתינים כאן — העובד בוחר איזה מדווחים (הבעלים 13.12, סקיצה 5) */
  const [mixedPick, setMixedPick] = useState<{ code: string; kids: MixedKidAt[] } | null>(null);
  const [materials, setMaterials] = useState(false);
  /** בתחנת ההדפסה: פקעות עם פנטון שיש גם לפקע אחרת בתחנה — מסומנות בשתיהן */
  const [shared, setShared] = useState<
    Record<string, { label: string; others: string[] }[]>
  >({});
  const [sort, setSortState] = useState<QueueSort>("due");
  useEffect(() => setSortState(savedSort()), []);
  const setSort = (next: QueueSort) => {
    setSortState(next);
    try {
      safeLocal.setItem(SORT_KEY, next);
    } catch {
      // בלי שמירה מקומית — המיון נשאר עד רענון
    }
  };
  const name = centerLabel(centerId);
  const machine = profile.machines.find((m) => m.id === machineId);

  useEffect(() => {
    let live = true;
    listQueue({ data: centerId })
      .then((res) => {
        if (!live) return;
        if (!res.ok) setError(server(res.error));
        else {
          setRows(res.data);
          setQaOn(Boolean(res.qa));
        }
      })
      .catch(() => {
        if (live) setError(t("queue.loadFail"));
      });
    if (centerId === "print")
      void pantoneShares().then((res) => live && res.ok && setShared(res.data));
    return () => {
      live = false;
    };
  }, [centerId]);

  const openWo = useCallback(
    (woId: string) => {
      void navigate({
        to: "/station/$woId",
        params: { woId },
        // התחנה שנכנסים ממנה: פקע שעומדת בכמה תחנות נפתחת בחלק של התחנה הזו
        search: { machineId, center: centerId },
      });
    },
    [navigate, machineId, centerId],
  );

  // חיפוש שמצמצם: כל מילה צריכה להופיע באחד השדות של השורה
  const shown = useMemo(() => {
    const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return rows;
    return rows.filter((row) => {
      const hay = [
        row.woNo,
        row.customer,
        row.itemCode,
        row.description,
        customerOrderHay(row.orderNo),
        row.lot,
        row.details,
      ]
        .join(" ")
        .toLowerCase();
      // מספר של פקע מאוחדת ("A+B+C+D" מהשלט): בכל סדר — מספיק אחד מהחברים (המספר בתור יכול להיות בסדר אחר או מקוצר)
      return words.every((w) => {
        const members = comboMembers(w).map((m) => m.toLowerCase());
        return members.length ? members.some((m) => hay.includes(m)) : hay.includes(w);
      });
    });
  }, [rows, filter]);

  // אותו DOT בכמה פקעות: נצבע באותו גוון; בקיבוץ לפי DOT — הקבוצות לפי התאריך המוקדם בהן, ובתוכן לפי תאריך
  const dotCount = useMemo(() => dotCounts(rows), [rows]);
  const ordered = useMemo(() => orderQueue(shown, sort), [shown, sort]);
  // בלי useMemo: "היום" זז בחצות, והמספר צריך להתאים לכרטיסים האדומים שמחושבים בכל ציור
  const lateCount = shown.filter((r) => r.dueDate && !r.dueWaiting && dueIn(r.dueDate) < 0).length;

  // סריקה: בתור הזה — נכנסים מיד; בתחנה אחרת — אומרים איפה היא
  const onScan = useCallback(
    async (text: string) => {
      setScanning(false);
      setError("");
      const target = jobFromScan(text);
      if (!target) {
        setError(t("queue.scanNoJob", { text: text.slice(0, 60) }));
        return;
      }
      if ("woId" in target) {
        openWo(target.woId);
        return;
      }
      const inQueue = rows.find((r) => samePalletNo(r.woNo) === samePalletNo(target.code));
      if (inQueue) {
        openWo(inQueue.id);
        return;
      }
      const res = await findScannedJob({ data: { code: target.code, centerId } });
      if (!res.ok) {
        setError(server(res.error));
        return;
      }
      if (!res.data) {
        setError(t("queue.notFound", { no: target.code }));
        return;
      }
      if (res.data.mixed?.length) {
        setMixedPick({ code: res.data.woNo, kids: res.data.mixed });
        return;
      }
      // ברקוד של שלט (פקע האם) וכמה משטחים שלה ממתינים כאן: מסננים אליהם, והעובד בוחר
      if (res.data.pallets?.length) {
        setFilter(res.data.woNo);
        setError(t("queue.pickPallet", { no: res.data.woNo, list: res.data.pallets.join(", ") }));
        return;
      }
      if (res.data.centerId === centerId) {
        openWo(res.data.woId);
        return;
      }
      setError(
        res.data.status !== "released"
          ? t("queue.notOnFloor", {
              no: res.data.woNo,
              why:
                res.data.status === "draft"
                  ? t("queue.notReleased")
                  : t("queue.closed"),
            })
          : t("queue.elsewhere", { no: res.data.woNo, center: name }) +
              (res.data.centerId
                ? t("queue.nowAt", { center: centerLabel(res.data.centerId) })
                : ""),
      );
    },
    [rows, centerId, name, openWo, t, centerLabel, server],
  );

  return (
    <Shell
      title={
        <>
          {/* בטלפון בלי המילים שלפני: הכותרת נחתכה באמצע */}
          <span className="max-sm:hidden">{t("queue.title", { center: name })}</span>
          <span className="sm:hidden">{name}</span>
          {machine ? ` · ${machine.name}` : ""}
        </>
      }
      backTo={
        profile.machines.filter((m) => m.centerId === centerId).length > 1
          ? "/centers/$centerId"
          : "/centers"
      }
      backParams={
        profile.machines.filter((m) => m.centerId === centerId).length > 1
          ? { centerId }
          : undefined
      }
      hint={t("queue.hint")}
    >
      <div className="flex flex-1 flex-col gap-2 p-3">
        {/* בטלפון: שני הכפתורים זה ליד זה, והחיפוש מתחתם ברוחב מלא */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="max-sm:flex-1 sm:contents max-sm:[&>button]:w-full">
            <BarButton onClick={() => setScanning(true)}>
              <ScanLine className="size-5" />
              {t("queue.scan")}
            </BarButton>
          </span>
          <label className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-action max-sm:order-last max-sm:h-11 max-sm:basis-full">
            <Search className="size-5 text-muted" aria-hidden />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("queue.search")}
              aria-label={t("queue.searchLabel")}
              className="min-w-0 flex-1 bg-transparent text-base outline-none"
            />
          </label>
          {filter ? (
            <span className="text-sm text-muted max-sm:hidden">
              {t("queue.count", {
                shown: heNum(shown.length),
                all: heNum(rows.length),
              })}
            </span>
          ) : null}
          <span className="max-sm:flex-1 sm:contents max-sm:[&>button]:w-full">
            <BarButton tone="ghost" onClick={() => setMaterials(true)}>
              <Package className="size-5" />
              {t("mat.button")}
            </BarButton>
          </span>
          <TabletHomeButton centerId={centerId} machineId={machineId} manager={profile.role === "manager"} />
        </div>
        <Note text={error} />
        {/* ממתין למשלוח: אישור QA לעובד המחסן. מופיע רק כשיש QA במפעל */}
        {centerId === "ship" ? <TrucksWhereLink /> : null}
        {centerId === "ship" && qaOn ? <QaPanel enabled /> : null}
        {/* בטלפון אין כותרות עמודה: כמה יש, כמה מאחרות, ומיון */}
        {rows.length ? (
          <div className="flex min-h-9 items-center justify-between gap-2 text-[13px] sm:hidden">
            <span className="min-w-0 font-semibold text-title">
              {filter
                ? t("queue.count", { shown: heNum(shown.length), all: heNum(rows.length) })
                : rows.length === 1
                  ? t("queue.oneJob")
                  : t("queue.jobsCount", { n: heNum(rows.length) })}
              {lateCount ? <span className="font-bold text-hold-ink"> · {t("queue.lateCount", { n: heNum(lateCount) })}</span> : null}
            </span>
            <span className="inline-flex shrink-0 rounded-lg border border-line bg-card p-0.5" role="group" aria-label={t("queue.sortBy")}>
              {(
                [
                  ["due", t("queue.colDue"), t("queue.sortDue")],
                  ["dot", t("queue.colDot"), t("queue.sortDot")],
                ] as const
              ).map(([key, label, title]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={sort === key}
                  title={title}
                  onClick={() => setSort(key)}
                  className={`min-h-8 rounded-md px-2.5 text-[13px] ${sort === key ? "bg-header font-semibold text-card" : "text-muted"}`}
                >
                  {label}
                </button>
              ))}
            </span>
          </div>
        ) : null}
        {rows.length ? (
          <div
            className={`sticky top-0 z-10 hidden gap-x-3 rounded-lg bg-paper px-3 py-1.5 text-xs font-semibold text-muted sm:grid ${COLS}`}
            role="row"
          >
            <span role="columnheader">{t("queue.colJob")}</span>
            <span role="columnheader">{t("worker.customerOrder")}</span>
            {(
              [
                ["due", t("queue.colDue"), t("queue.sortDue")],
                ["dot", t("queue.colDot"), t("queue.sortDot")],
              ] as const
            ).map(([key, label, title]) => (
              <button
                key={key}
                type="button"
                role="columnheader"
                aria-sort={sort === key ? "ascending" : undefined}
                title={title}
                onClick={() => setSort(key)}
                className={`inline-flex items-center gap-1 text-start hover:text-ink ${sort === key ? "font-bold text-ink" : ""}`}
              >
                {label}
                <span aria-hidden className={sort === key ? "" : "opacity-30"}>
                  ▼
                </span>
              </button>
            ))}
            <span role="columnheader">{t("queue.colWork")}</span>
            <span role="columnheader">{t("queue.colItem")}</span>
            <span role="columnheader">{t("queue.colDetails")}</span>
            <span role="columnheader">{t("queue.colQty")}</span>
            <span role="columnheader">{t("queue.colNext")}</span>
          </div>
        ) : null}
        <div className="grid gap-2 sm:gap-1">
          {ordered.map((row) => {
            // ממתין ללא תאריך: לא מאחרת
            const late = row.dueDate && !row.dueWaiting ? dueIn(row.dueDate) < 0 : false;
            const dueShown = row.dueWaiting ? t("jc.dueWaiting") : heDate(row.dueDate);
            const key = dotKey(row.dot ?? "");
            const hue = key && (dotCount.get(key) ?? 0) > 1 ? hueOf(key) : -1;
            // לקוח קודם (מימין), אחריו העבודה; המק״ט בעמודה משלו (משתמש, 18.10.2026)
            const description = server(row.description);
            const work = [row.customer, description].filter(Boolean).join(" · ") || "—";
            // מק״ט שנבנה בכלל (צד ב׳) והפרטים בשפת העובד; בשורה עצמה (row) נשאר המקור בעברית, לחיפוש ולסימון הצד
            const itemShown = server(row.itemCode);
            // "פרטים" = פרטי השורה בהזמנה (orders.lot) בלבד. row.details הוא תקציר כל ההזמנה ("קמומיל יש · הזמנת רכש"), לא פרט של השורה (בעלים 22.11)
            // אותו מבחן כמו LotTag: אצווה שהיא רק סימון צד לא מוצגת, ואז אין לתווית "פרטים" מה להראות
            const hasDetails = Boolean((!isSideLot(row.lot) && row.lot.trim()) || sideOf(row) || shared[row.id]?.length);
            const tone = row.phase
              ? "border-run ring-1 ring-run bg-card"
              : late
                ? "border-hold-ink/50 bg-[#fde2e2] max-sm:border-hold-ink/25 max-sm:border-s-hold-ink max-sm:bg-[#fef6f6]"
                : "border-line bg-card";
            return (
              <button
                key={row.id}
                type="button"
                onClick={() => openWo(row.id)}
                className={`grid w-full items-center gap-x-3 rounded-lg border border-s-4 px-3 py-2 text-start active:bg-action/10 max-sm:flex max-sm:min-w-0 max-sm:flex-wrap max-sm:items-baseline max-sm:rounded-xl max-sm:px-3.5 max-sm:py-2.5 ${COLS} ${tone}`}
                style={{
                  borderInlineStartColor: hue >= 0 ? DOT_EDGE[hue] : undefined,
                }}
              >
                <span className="min-w-0 max-sm:order-1 max-sm:flex max-sm:flex-1 max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-2">
                  <span className="block text-lg font-bold leading-tight tabular-nums max-sm:text-[21px] max-sm:text-title">
                    {row.woNo.includes("+") ? row.woNo.split("+")[0] : row.woNo}
                  </span>
                  {row.phase ? (
                    // עובדים עליה עכשיו בתחנה: סטאפ או ייצור; שם המכונה רק כשהוא לא שם התחנה עצמה
                    <span
                      className="block w-fit rounded bg-run px-1 text-xs font-bold text-run-ink max-sm:text-[13px]"
                      title={t("queue.workingNow")}
                    >
                      {row.phase === "run"
                        ? t("queue.runNow")
                        : t("queue.setupNow")}
                      {row.machine && row.machine !== name
                        ? ` · ${row.machine}`
                        : ""}
                    </span>
                  ) : row.woNo.includes("+") ? (
                    <span className="block text-xs text-muted max-sm:text-[13px]">
                      {t("queue.moreJobs", {
                        n: heNum(row.woNo.split("+").length - 1),
                      })}
                    </span>
                  ) : row.steps ? (
                    <span className="block text-xs text-muted max-sm:text-[13px]">
                      {t("queue.step", {
                        n: heNum(row.stepNo ?? 0),
                        of: heNum(row.steps),
                      })}
                    </span>
                  ) : null}
                </span>
                {/* הזמנת לקוח לידי הפקע: עמודה במחשב, שורה שנייה בטלפון; ריק — בלי שורה */}
                <span className={`min-w-0 font-semibold tabular-nums max-sm:order-3 max-sm:basis-full max-sm:text-sm ${row.orderNo?.trim() ? "" : "max-sm:hidden"}`}>
                  <span className={CARD_LABEL}>{t("worker.customerOrder")}</span>
                  <CustomerOrder orderNo={row.orderNo} variant="cell" />
                </span>
                <span className={`${CARD_ROW} max-sm:order-6`}>
                  <span className={CARD_LABEL}>{t("queue.dueShort")}</span>
                  <span className="max-sm:flex max-sm:min-w-0 max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-1.5">
                    <span
                      className={`font-semibold max-sm:text-sm ${late ? "text-hold-ink" : ""}`}
                    >
                      {dueShown}
                    </span>
                    <DueNote due={row.dueWaiting ? "" : row.dueDate} />
                  </span>
                </span>
                <span className={`min-w-0 ${CARD_ROW} max-sm:order-7 ${row.dot ? "" : "max-sm:hidden"}`}>
                  {row.dot ? (
                    <span
                      className={`block w-fit max-w-full truncate rounded px-1.5 text-sm font-semibold ${hue >= 0 ? "" : "max-sm:px-0"}`}
                      dir="ltr"
                      title={row.dot}
                      style={{
                        background: hue >= 0 ? DOT_HUES[hue] : undefined,
                      }}
                    >
                      {/* בטלפון אין כותרת עמודה: הכתיב של האתר, בלי "DOT DOT" ובלי DOT לפני מבלט עם אותיות */}
                      <span className="max-sm:hidden">{row.dot}</span>
                      <span className="sm:hidden">{dotText(row.dot)}</span>
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </span>
                <span className="min-w-0 max-sm:order-3 max-sm:mt-1 max-sm:basis-full max-sm:[overflow-wrap:anywhere]">
                  {/* במחשב לקוח ושם העבודה בשורה אחת, בלי גלישה. בטלפון כל אחד בשורה משלו, עד שתי שורות */}
                  <span className="block font-semibold sm:truncate" title={work}>
                    {row.customer ? <span className={`${CARD_BIDI} max-sm:line-clamp-2 max-sm:text-[15px] max-sm:leading-snug max-sm:font-bold max-sm:text-title`}>{row.customer}</span> : null}
                    {row.customer && description ? <span className="max-sm:hidden"> · </span> : null}
                    {description ? <span className={`${CARD_BIDI} max-sm:mt-0.5 max-sm:line-clamp-2 max-sm:text-sm max-sm:leading-snug max-sm:font-normal max-sm:text-ink`}>{description}</span> : null}
                    {work === "—" ? work : null}
                  </span>
                </span>
                {/* קו דק בין העבודה לפרטים — בטלפון */}
                <span aria-hidden className="order-4 mt-2 basis-full border-t border-line sm:hidden" />
                <span className={`min-w-0 font-semibold sm:truncate ${CARD_ROW} max-sm:order-5 max-sm:text-sm`} title={itemShown}>
                  <span className={CARD_LABEL}>{t("queue.colItem")}</span>
                  {/* בטלפון המק״ט גולש ולא נחתך: חלק ממנו הוא מה שמבדיל בין עבודות */}
                  {itemShown ? <bdi className="max-sm:min-w-0 max-sm:[overflow-wrap:anywhere]">{itemShown}</bdi> : <span className="text-muted">—</span>}
                </span>
                <span className={`min-w-0 ${CARD_ROW} max-sm:order-8 max-sm:basis-full max-sm:text-[13px] max-sm:[overflow-wrap:anywhere] ${hasDetails ? "" : "max-sm:hidden"}`}>
                  <span className={CARD_LABEL}>{t("queue.colDetails")}</span>
                  <span className="max-sm:grid max-sm:min-w-0 max-sm:flex-1 max-sm:justify-items-start max-sm:gap-0.5">
                    <LotTag lot={row.lot} job={row} className="w-fit" />
                    {row.noDot ? <span className="w-fit rounded-md bg-risk px-1.5 py-0.5 text-xs font-bold text-risk-ink">{t("q.noDot")}</span> : null}
                    {(shared[row.id] ?? []).map((p) => (
                      <span
                        key={p.label}
                        className="block w-fit rounded bg-[#fde2e2] px-1.5 text-xs font-semibold text-hold-ink max-sm:text-[13px]"
                        title={t("queue.sharedPantoneTitle", {
                          others: p.others.join(", "),
                        })}
                      >
                        {t("queue.sharedPantone", {
                          label: p.label,
                          others: p.others.join(", "),
                        })}
                      </span>
                    ))}
                    {!row.lot ? (
                      <span className="text-muted max-sm:hidden">—</span>
                    ) : null}
                  </span>
                </span>
                <span className="font-semibold tabular-nums max-sm:order-2 max-sm:text-[17px] max-sm:font-bold max-sm:whitespace-nowrap max-sm:text-title">
                  {heNum(row.qty)}{" "}
                  <span className="max-sm:text-[13px] max-sm:font-medium max-sm:text-muted">
                    {row.unit === "sheets"
                      ? t("queue.sheetsShort")
                      : t("queue.unitsShort")}
                  </span>
                </span>
                <span className="hidden text-sm sm:block">
                  {row.nextCenter ? (
                    `${dirArrow} ${centerLabel(row.nextCenter)}`
                  ) : (
                    <span className="text-muted">{t("queue.lastStation")}</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {rows.length === 0 && !error ? (
          <p className="text-sm text-muted">
            {t("queue.empty", { center: name })}
          </p>
        ) : null}
        {rows.length > 0 && shown.length === 0 ? (
          <p className="text-sm text-muted">{t("queue.noMatch")}</p>
        ) : null}
      </div>
      {scanning ? (
        <ScanDialog
          onCode={(text) => void onScan(text)}
          onClose={() => setScanning(false)}
        />
      ) : null}
      {mixedPick ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-3" role="dialog" aria-label={t("queue.mixedTitle", { no: mixedPick.code })}>
          <div className="grid w-full max-w-md gap-3 rounded-2xl bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold">{t("queue.mixedTitle", { no: mixedPick.code })}</h2>
              <button type="button" onClick={() => setMixedPick(null)} className="grid size-10 shrink-0 place-items-center rounded-lg border border-line" aria-label={t("common.closeIcon")}>
                <X className="size-5" />
              </button>
            </div>
            <p className="text-sm text-muted">{t("queue.mixedAsk", { center: name })}</p>
            <div className="grid gap-2">
              {mixedPick.kids.map((k) => (
                <button
                  key={k.woId}
                  type="button"
                  onClick={() => {
                    setMixedPick(null);
                    openWo(k.woId);
                  }}
                  className="flex items-center justify-between gap-3 rounded-xl border border-line p-3 text-start"
                >
                  <span className="min-w-0">
                    <bdi dir="ltr" className="block truncate font-bold">
                      {k.itemCode || k.woNo}
                    </bdi>
                    <span className="block truncate text-sm">{k.description}</span>
                    <bdi dir="ltr" className="block text-xs text-muted">
                      {k.woNo}
                    </bdi>
                  </span>
                  <span className="shrink-0 text-lg font-bold">{heNum(k.qty)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {materials ? (
        <MaterialsPanel
          centerId={centerId}
          onClose={() => setMaterials(false)}
        />
      ) : null}
    </Shell>
  );
}
