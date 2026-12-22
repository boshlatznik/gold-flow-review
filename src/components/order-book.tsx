/**
 * מסך פתיחת הזמנה — רכיבים נלווים (משתמש, 14.10.2026):
 * • CustomerQuickSearch: חיפוש לקוח לפי שם / ח.פ. / מספר לקוח, תוצאות מיד, חצים + Enter, בחירה ממלאת את פרטי הלקוח.
 * • DraftsPanel: טיוטות שנשמרו — פתיחה ממשיכה מאיפה שהופסק, מחיקה.
 * • OpenedOrdersPanel: ההזמנות שנפתחו — חיפוש (לקוח, הזמנה, מספר פנימי, פקע, מק״ט), טווח תאריכים, 50 בעמוד;
 *   לחיצה פותחת את ההזמנה: צפייה, הדפסה, שינוי (15.10), מעבר לפקעות ו"הזמנה חדשה מאותם פרטים".
 */
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { BarButton, Note, useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { DueDateDialog } from "@/components/due-date-dialog";
import { MergeLinesDialog, type MergedLine } from "@/components/merge-lines-dialog";
import { keepIndex, suggestMergeGroups, type MergeLine } from "@/lib/mes/rules/order-line-merge";
import { cancelOpenedOrder, checkOrderLines, getOpenedOrder, listOpenedOrders, updateOpenedOrder, type OpenedOrder, type OpenedOrderItem, type OpenedOrderRow, type OrderDraftRow } from "@/lib/mes/api";
import { typedPrice } from "@/lib/mes/rules/aux-item";
import { canCancel, canDelete, removeBlock, type LineAction } from "@/lib/mes/rules/order-change";
import { copyBelow, newLineFrom, valueFromAbove } from "@/lib/mes/rules/order-lines";
import { ShownInput } from "@/components/shown-input";
import { PriceMissingChip } from "@/components/price-missing";
import { HashCounter, HashDetailsInput } from "@/components/hash-counter";
import { createItem } from "@/lib/mes/api";
import { fileLength, IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { lineHashIssues, splitAtLimit, type HashIssue, type HashIssueField } from "@/lib/mes/rules/order-hash";
import { HashCardChip, OrderHashDialog, type HashAskLine, type HashDecision } from "@/components/order-hash-checks";
import { hasFinding, type HashItemState } from "@/lib/mes/rules/order-hash-checks";
import { priceMissing } from "@/lib/mes/rules/price-missing";
import { heNum, unitPriceShown, type CustomerCard } from "@/lib/mes/catalog";
import { findCustomers } from "@/lib/mes/rules/customer-search";
import { heDate, heDateTime } from "@/lib/mes/rules/delivery-status";
import { DUE_WAITING_TEXT } from "@/lib/mes/rules/due-waiting";
import { orderJobsLink } from "@/lib/mes/rules/job-place";
import { canOpen } from "@/lib/mes/rules/roles";
import { DateInput } from "@/components/date-input";

const WHY = {
  name: "",
  taxId: "לפי ח.פ.",
  customerNo: "לפי מספר לקוח",
} as const;

export function CustomerQuickSearch({ customers, onPick }: { customers: CustomerCard[]; onPick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const hits = findCustomers(customers, q);
  function pick(id: string) {
    onPick(id);
    setQ("");
    setOpen(false);
  }
  return (
    <div className="relative">
      <input
        type="search"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls={listId}
        aria-label="חיפוש לקוח שמור"
        className="h-12 w-full rounded-md border border-line bg-card px-3"
        placeholder={`שם, ח.פ. או מספר לקוח · ${heNum(customers.length)} לקוחות`}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((n) => Math.min(n + 1, hits.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((n) => Math.max(n - 1, 0));
          } else if (e.key === "Enter" && hits[active]) {
            e.preventDefault();
            pick(hits[active]!.card.id);
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && q.trim() ? (
        <ul id={listId} role="listbox" aria-label="לקוחות שנמצאו" className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-auto rounded-lg border border-line bg-card shadow-lg">
          {hits.length === 0 ? (
            <li className="px-3 py-2 text-sm text-muted">אין לקוח שמור כזה. ממלאים את הפרטים למטה — לקוח חדש נקלט עם ההזמנה.</li>
          ) : (
            hits.map((hit, i) => (
              <li
                key={hit.card.id}
                role="option"
                aria-selected={i === active}
                className={`cursor-pointer px-3 py-2 text-sm ${i === active ? "bg-action-tint" : "hover:bg-paper"}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(hit.card.id);
                }}
              >
                <span className="font-semibold">{hit.card.name}</span>
                <span className="text-muted">
                  {[hit.card.taxId && `ח.פ. ${hit.card.taxId}`, hit.card.customerNo && `מס׳ ${hit.card.customerNo}`, hit.card.city].filter(Boolean).map((t) => ` · ${t}`)}
                </span>
                {WHY[hit.why] ? <span className="ms-1 text-xs text-action-ink">({WHY[hit.why]})</span> : null}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

export function DraftsPanel({ drafts, currentId, onOpen, onDelete }: { drafts: OrderDraftRow[]; currentId: string; onOpen: (id: string) => void; onDelete: (row: OrderDraftRow) => void }) {
  if (!drafts.length) return <p className="text-sm text-muted">אין טיוטות. "שמירת טיוטה" (או Ctrl+S) שומרת את הטופס בלי לפתוח הזמנה.</p>;
  return (
    <ul className="grid gap-2" aria-label="טיוטות">
      {drafts.map((row) => (
        <li key={row.id} className={`flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 ${row.id === currentId ? "border-action" : "border-line"}`}>
          <button type="button" className="min-w-0 flex-1 text-right" onClick={() => onOpen(row.id)} aria-label={`פתיחת טיוטה ${row.title}`}>
            <span className="block truncate font-semibold">{row.title}</span>
            <span className="block text-xs text-muted">
              {row.lines} שורות · נשמרה {heDateTime(row.updatedAt)}
              {row.by ? ` · ${row.by}` : ""}
              {row.id === currentId ? " · פתוחה עכשיו" : ""}
            </span>
          </button>
          <button type="button" className="h-10 rounded-md px-3 text-sm font-semibold text-late-ink hover:bg-paper" onClick={() => onDelete(row)} aria-label={`מחיקת טיוטה ${row.title}`}>
            מחיקה
          </button>
        </li>
      ))}
    </ul>
  );
}

export function OpenedOrdersPanel({ onCopy }: { onCopy: (order: OpenedOrder) => void }) {
  const { t } = useT();
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState({ q: "", from: "", to: "" });
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{
    rows: OpenedOrderRow[];
    total: number;
    pageSize: number;
  } | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<OpenedOrder | null>(null);
  // חיפוש תוך כדי הקלדה (אחרי הפסקה קצרה), לא בכל אות
  useEffect(() => {
    const t = window.setTimeout(() => {
      setApplied({ q: q.trim(), from, to });
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [q, from, to]);
  useEffect(() => {
    let live = true;
    void listOpenedOrders({ data: { ...applied, page } }).then((res) => {
      if (!live) return;
      if (!res.ok) setError(res.error);
      else {
        setError("");
        setData(res.data);
      }
    });
    return () => {
      live = false;
    };
  }, [applied, page]);
  const [askCancel, setAskCancel] = useState(false);
  async function openRow(code: string, cancel = false) {
    const res = await getOpenedOrder({ data: code });
    if (!res.ok) setError(res.error);
    else {
      setAskCancel(cancel);
      setView(res.data);
    }
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section className="grid gap-2" aria-label="הזמנות שנפתחו">
      <Note text={error} />
      <div className="flex flex-wrap items-end gap-2">
        <input
          type="search"
          className="h-11 min-w-56 flex-1 rounded-lg border border-line bg-card px-3 text-sm"
          placeholder={t("orderbook.searchPh")}
          aria-label="חיפוש הזמנה"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <label className="grid gap-0.5 text-xs text-muted">
          מתאריך
          <DateInput className="h-11 rounded-lg border border-line bg-card px-2 text-sm text-ink" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="מתאריך" />
        </label>
        <label className="grid gap-0.5 text-xs text-muted">
          עד תאריך
          <DateInput className="h-11 rounded-lg border border-line bg-card px-2 text-sm text-ink" value={to} onChange={(e) => setTo(e.target.value)} aria-label="עד תאריך" />
        </label>
      </div>
      {data ? (
        <p className="text-sm text-muted" aria-live="polite">
          {heNum(data.total)} הזמנות
          {data.total > data.pageSize ? ` · עמוד ${page} מתוך ${pages}` : ""}
        </p>
      ) : (
        <p className="text-sm text-muted">טוען…</p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="px-2 py-2 text-right">נפתחה</th>
              <th className="px-2 py-2 text-right">מס׳ פנימי</th>
              <th className="px-2 py-2 text-right">לקוח</th>
              <th className="px-2 py-2 text-right">הזמנת לקוח</th>
              <th className="px-2 py-2 text-right">שורות</th>
              <th className="px-2 py-2 text-right">כמות</th>
              <th className="px-2 py-2 text-right">אספקה</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((row) => (
              <tr
                key={row.orderCode}
                className="cursor-pointer border-t border-line hover:bg-paper"
                tabIndex={0}
                onClick={() => void openRow(row.orderCode)}
                onKeyDown={(e) => e.key === "Enter" && void openRow(row.orderCode)}
                aria-label={`הזמנה ${row.orderCode} · ${row.customer}`}
              >
                <td className="whitespace-nowrap px-2 py-2">{heDate(row.openedAt)}</td>
                <td className="whitespace-nowrap px-2 py-2 font-semibold">
                  <bdi dir="ltr">{row.orderCode}</bdi>
                  {row.archived ? <span className="ms-1 text-xs font-normal text-muted">ארכיון</span> : null}
                  {row.cancelled ? <span className="ms-1 text-xs font-normal text-danger" data-testid="order-row-cancelled">{t("orderEdit.cancelledTag")}</span> : null}
                </td>
                <td className="px-2 py-2">{row.customer}</td>
                <td className="px-2 py-2">
                  <bdi dir="ltr">{row.orderNo}</bdi>
                </td>
                <td className="px-2 py-2">{row.lines}</td>
                <td className="px-2 py-2">{row.qty ? heNum(row.qty) : "—"}</td>
                <td className="whitespace-nowrap px-2 py-2">{row.dueWaiting ? DUE_WAITING_TEXT : row.dueDate ? heDate(row.dueDate) : "—"}</td>
                <td className="px-2 py-2">
                  {row.cancelled ? null : (
                    <button
                      type="button"
                      className="rounded-md border border-line px-2 py-1 text-xs font-semibold text-danger hover:bg-paper"
                      data-testid="order-row-cancel"
                      aria-label={`${t("orderEdit.cancelOrder")} ${row.orderCode}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void openRow(row.orderCode, true);
                      }}
                    >
                      {t("orderEdit.cancelOrder")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.rows.length ? <p className="p-3 text-sm text-muted">לא נמצאו הזמנות.</p> : null}
      </div>
      {pages > 1 ? (
        <nav className="flex items-center gap-2" aria-label="דפדוף">
          <BarButton tone="ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            הקודם
          </BarButton>
          <span className="text-sm">
            {page} / {pages}
          </span>
          <BarButton tone="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            הבא
          </BarButton>
        </nav>
      ) : null}
      {view ? (
        <OrderView
          order={view}
          cancelOpen={askCancel}
          onClose={() => setView(null)}
          onCopy={() => (onCopy(view), setView(null))}
          onChanged={() => {
            void openRow(view.orderCode);
            setApplied((a) => ({ ...a }));
          }}
        />
      ) : null}
    </section>
  );
}

/** hashDetails — "פרטים" לחשבשבת שהוקלדו עכשיו (the owner 16.12); בלי — לא נשלח, והשרת משאיר את מה שנקבע */
type EditLine = { orderId: string; itemCode: string; description: string; details: string; qty: string; unitPrice: string; action: LineAction; cancelReason: string; hashDetails?: string };
/** under: שורה שהועתקה משורה קיימת מוצגת מתחתיה (orderId שלה); ריק = בסוף הטבלה. לתצוגה בלבד, לא נשמר */
type AddLine = { key: string; under: string; itemCode: string; description: string; details: string; qty: string; due: string; unitPrice: string; aux: boolean; hashDetails?: string };
/** העמודות של טבלת השורות שיש בהן תא לעריכה, לפי מקום העמודה (F3) */
const F3_FIELDS = [null, "itemCode", "description", "details", "qty", "due", "unitPrice"] as const;
type F3Field = NonNullable<(typeof F3_FIELDS)[number]>;

const qtyOf = (v: string) => Number(v.replace(/,/g, "")) || 0;

/** איחוד שסומן בשינוי ההזמנה: לפני השמירה אפשר לבטל, ו־before מחזיר את השורה שנשארה למה שהייתה */
type PendingMerge = { keepId: string; fromIds: string[]; text: string; before: EditLine };

/**
 * הזמנה שנפתחה: צפייה, הדפסה (אישור הזמנה, עם מספר העדכון) ושינוי (משתמש, 15.10.2026), כמו במערכות ERP:
 * פרטי ההזמנה וכל שורה; הוספת שורה; מחיקת שורה בלי המשך; ביטול שורה שיש לה המשך (עם סיבה); החזרת שורה שבוטלה;
 * סיבת השינוי; יומן השינויים. תאריך אספקה — חלון שינוי התאריך (סיבה והיסטוריה). הכללים — rules/order-change.
 */
/** פרטים של שורה: כמו בטופס ההזמנה, כמה שורות אם צריך */
function DetailsInput({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <textarea
      className="block min-h-9 w-full min-w-36 resize-y rounded-md border border-line bg-card px-2 py-1.5 text-sm text-ink"
      rows={Math.min(4, Math.max(1, value.split("\n").length))}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
    />
  );
}

/** חלון ההזמנה מתוך מסך אחר (מסך הפתיחה): נפתח ישר לשינוי */
export function OrderChangeWindow({ orderCode, onClose, onChanged }: { orderCode: string; onClose: () => void; onChanged: () => void }) {
  const [order, setOrder] = useState<OpenedOrder | null>(null);
  const [error, setError] = useState("");
  async function load() {
    const res = await getOpenedOrder({ data: orderCode });
    if (!res.ok) setError(res.error);
    else setOrder(res.data);
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderCode]);
  if (error) {
    return (
      <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-3" role="dialog" aria-label={`הזמנה ${orderCode}`} onClick={onClose}>
        <section className="grid w-full max-w-md gap-3 rounded-2xl bg-card p-4">
          <Note text={error} />
          <BarButton tone="ghost" onClick={onClose}>
            סגור
          </BarButton>
        </section>
      </div>
    );
  }
  if (!order) return null;
  return (
    <OrderView
      order={order}
      editing
      onClose={onClose}
      onChanged={() => {
        void load();
        onChanged();
      }}
    />
  );
}

function OrderView({ order, onClose, onCopy, onChanged, editing = false, cancelOpen = false }: { order: OpenedOrder; onClose: () => void; onCopy?: () => void; onChanged: () => void; editing?: boolean; cancelOpen?: boolean }) {
  const jobsLink = orderJobsLink(order, canOpen(useProfile(), "/release"));
  const [edit, setEdit] = useState(false);
  const [head, setHead] = useState({ orderNo: "", contact: "", phone: "", email: "", address: "", city: "" });
  const [lines, setLines] = useState<EditLine[]>([]);
  const [added, setAdded] = useState<AddLine[]>([]);
  const [reason, setReason] = useState("");
  /** ביטול ההזמנה כולה (בעלים 7.12): החלון הקטן של הסיבה */
  const [cancelAsk, setCancelAsk] = useState(cancelOpen);
  const [cancelWhy, setCancelWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [due, setDue] = useState<OpenedOrderItem | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [merges, setMerges] = useState<PendingMerge[]>([]);
  const [mergeAsk, setMergeAsk] = useState<string[] | null>(null);
  const [noSuggest, setNoSuggest] = useState(false);
  /** בדיקות חשבשבת לפני השמירה (בעלים 25.11): השורות לשאלה, והמצב של כל פריט שנבדק (מפתח: l:<orderId> / a:<key>) */
  const [hashAsk, setHashAsk] = useState<HashAskLine[] | null>(null);
  const [checkingHash, setCheckingHash] = useState(false);
  const hashStates = useRef<Record<string, HashItemState | "">>({});
  const { t } = useT();
  function startEdit() {
    setHead({ orderNo: order.orderNo, contact: order.contact, phone: order.phone, email: order.email, address: order.address, city: order.city });
    setLines(order.items.map((i) => ({ orderId: i.orderId, itemCode: i.itemCode, description: i.description, details: i.details, qty: String(i.qty), unitPrice: i.unitPrice, action: "keep", cancelReason: "" })));
    setAdded([]);
    setPicked([]);
    setMerges([]);
    setMergeAsk(null);
    setNoSuggest(false);
    setReason("");
    setError("");
    setNote("");
    setEdit(true);
  }
  // מסך הפתיחה פותח את ההזמנה ישר לשינוי
  useEffect(() => {
    if (editing) startEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setLine = (i: number, patch: Partial<EditLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  /**
   * מה שלא יעבור לחשבשבת (CTO 24.11, תוכנית C; rules/order-hash): בשורה קיימת רק מה שהשתנה בה (לא בדיעבד), בשורה חדשה הכל. אותה בדיקה
   * ואותה הודעה של השרת (updateOpenedOrder); המסך צובע את השדה ועוצר את השמירה לפני
   */
  const lineIssues = (i: number): HashIssue[] => {
    const line = lines[i];
    const item = order.items[i];
    if (!line || !item || item.chargedDoc || !(item.cancelled ? line.action === "restore" : line.action === "keep")) return [];
    return lineHashIssues(
      { itemCode: line.itemCode, description: line.description || line.itemCode, unitPrice: line.unitPrice, qty: qtyOf(line.qty) },
      { label: item.aux ? item.itemCode : `פקע ${item.jobNo}`, changed: { itemCode: line.itemCode !== item.itemCode, description: line.description !== item.description, unitPrice: line.unitPrice !== item.unitPrice } },
    ).filter((x) => x.hard);
  };
  const addedIssues = (a: AddLine, k: number): HashIssue[] =>
    lineHashIssues({ itemCode: a.itemCode, description: a.description || a.itemCode, unitPrice: a.unitPrice, qty: qtyOf(a.qty) }, { label: `השורה החדשה ${k + 1}` }).filter((x) => x.hard);
  const paint = (issues: HashIssue[], field: HashIssueField) => (issues.some((x) => x.field === field) ? "field-missing" : "");
  /** "מק״ט חדש (GL)": שורה בלי מק״ט לא עוברת לחשבשבת — נפתח פריט מהתיאור, עם הלקוח של ההזמנה */
  async function openGlCode(description: string, details: string, aux: boolean, done: (code: string) => void) {
    if (!description.trim()) return;
    setBusy(true);
    const res = await createItem({ data: { description: description.trim(), customer: order.customer, details, origin: "order", aux } }).catch(
      (e: unknown) => ({ ok: false as const, error: e instanceof Error && !/fetch|network/i.test(e.message) ? e.message : "אין חיבור לשרת. הפריט לא נפתח" }),
    );
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    done(res.data.code);
    setNote(t("hashcode.opened", { code: res.data.code }));
  }
  /** "העבר את העודף לפרטים": התיאור עד 100 תווים בגבול מילה, והשאר בתחילת הפרטים */
  const moveRest = (description: string, details: string) => {
    const { keep, rest } = splitAtLimit(description, IMOVEIN.itemName.len);
    return { description: keep, details: [rest, details.trim()].filter(Boolean).join("\n") };
  };
  const setAdd = (key: string, patch: Partial<AddLine>) => setAdded((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const addLine = () => setAdded((ls) => [...ls, { key: crypto.randomUUID(), under: "", itemCode: "", description: "", details: "", qty: "", due: order.dueDate, unitPrice: "", aux: false }]);
  /** שורה קיימת שאפשר לערוך עכשיו (כמו בטבלה): לא חויבה, ולא מבוטלת / נמחקת */
  const editableAt = (i: number) => {
    const item = order.items[i]!;
    const line = lines[i];
    return Boolean(line) && !item.chargedDoc && (item.cancelled ? line!.action === "restore" : line!.action === "keep");
  };
  /** שורה קיימת שמוצגת בקו: מבוטלת שלא מחזירים, או שסומנה למחיקה / ביטול */
  const struckAt = (i: number) => {
    const item = order.items[i]!;
    const line = lines[i];
    return item.cancelled ? line?.action !== "restore" : Boolean(line && line.action !== "keep" && line.action !== "restore");
  };
  /**
   * ORDER-EDIT-ROWS (בעלים 29.11: "להוסיף את פונקציונאליות של העתקת שורה + f3 - זה מפתיחת ההזמנות"). העתקת שורה: שורה חדשה מתחת
   * לשורה, עם הערכים שלה. תמיד שורה חדשה (rules/order-lines newLineFrom): בלי מספר פקע ובלי מצב, ונשמרת כמו "+ הוספת שורה".
   */
  const copyItem = (i: number) => {
    const item = order.items[i]!;
    const line = lines[i]!;
    const fresh = newLineFrom({ itemCode: line.itemCode, description: line.description, details: line.details, qty: line.qty, due: (item.dueWaiting ? "" : (item.due ?? "").slice(0, 10)) || order.dueDate, unitPrice: line.unitPrice, aux: item.aux }, crypto.randomUUID(), item.orderId);
    setAdded((ls) => {
      const first = ls.findIndex((l) => l.under === item.orderId);
      return first < 0 ? [...ls, fresh] : [...ls.slice(0, first), fresh, ...ls.slice(first)];
    });
  };
  const copyAdded = (key: string) => setAdded((ls) => copyBelow(ls, key, crypto.randomUUID()));
  /** השורות כמו שהן מוצגות: כל שורה קיימת ומתחתיה ההעתקות שלה, ובסוף השורות החדשות האחרות */
  type Shown = { kind: "item"; i: number } | { kind: "add"; a: AddLine };
  const copiesOf = (orderId: string) => added.filter((a) => a.under === orderId);
  const looseAdded = added.filter((a) => !order.items.some((item) => item.orderId === a.under));
  const shown: Shown[] = [...order.items.flatMap((item, i): Shown[] => [{ kind: "item", i }, ...copiesOf(item.orderId).map((a): Shown => ({ kind: "add", a }))]), ...looseAdded.map((a): Shown => ({ kind: "add", a }))];
  const rowNo = (id: string) => shown.findIndex((r) => (r.kind === "item" ? order.items[r.i]!.orderId : `a:${r.a.key}`) === id);
  /**
   * F3 בתא, כמו במסך הפתיחה (rules/order-lines valueFromAbove): התוכן של התא שמעל נכנס לתא ודורס. תא ריק מעל: כלום. רק התא הזה.
   * שורה קיימת מעל היא מקור; שורה בקו (מבוטלת / נמחקת) מדולגת. תא לקריאה בלבד לא נכתב. מחוץ לתאים F3 נשאר החיפוש של הדפדפן.
   */
  function copyCellFromAbove(e: ReactKeyboardEvent<HTMLTableSectionElement>) {
    if (e.key !== "F3" || !edit) return;
    const target = e.target as HTMLElement;
    const row = target.closest("tr");
    const cell = target.closest("td");
    const at = Number(row?.dataset.row ?? -1);
    const here = shown[at];
    const f: F3Field | null | undefined = cell ? F3_FIELDS[cell.cellIndex] : undefined;
    if (!here || !f || !target.matches("textarea, input:not([type=checkbox])")) return;
    e.preventDefault();
    const value = valueFromAbove(
      shown,
      at,
      (r) => (r.kind === "add" ? r.a[f] : f === "due" ? (order.items[r.i]!.dueWaiting ? "" : (order.items[r.i]!.due ?? "").slice(0, 10)) : (lines[r.i]?.[f] ?? "")),
      (r) => r.kind === "item" && struckAt(r.i),
    );
    if (!value) return;
    if (here.kind === "add") setAdd(here.a.key, { [f]: value });
    else if (f !== "due" && editableAt(here.i)) setLine(here.i, { [f]: value });
  }
  /** שורה חדשה בטבלה (נוספה ב"+ הוספת שורה" או הועתקה משורה): אותה שורה בכל מקום שהיא מוצגת */
  const addedRow = (a: AddLine) => {
    const k = added.indexOf(a);
    const issues = addedIssues(a, k);
    return (
      <tr key={a.key} data-row={rowNo(`a:${a.key}`)} className="border-t border-line bg-paper/60 align-top">
                        <td className="px-2 py-1.5 text-xs font-semibold text-muted">חדשה</td>
                        <td className={`px-1 py-1 ${paint(issues, "itemCode")}`}>
                          <input className={`${field} min-w-24`} value={a.itemCode} onChange={(e) => setAdd(a.key, { itemCode: e.target.value })} aria-label={`מק״ט שורה חדשה ${k + 1}`} />
                          {!a.itemCode.trim() && a.description.trim() ? (
                            <button type="button" className="mt-0.5 text-xs font-semibold text-action-ink underline disabled:opacity-50" disabled={busy} title={t("hashcode.newTitle")} onClick={() => void openGlCode(a.description, a.details, a.aux, (itemCode) => setAdd(a.key, { itemCode }))}>
                              {t("hashcode.new")}
                            </button>
                          ) : null}
                        </td>
                        <td className={`px-1 py-1 ${paint(issues, "description")}`}>
                          <input className={`${field} min-w-48`} value={a.description} onChange={(e) => setAdd(a.key, { description: e.target.value })} aria-label={`תיאור שורה חדשה ${k + 1}`} />
                          <HashCounter value={a.description} limit={IMOVEIN.itemName.len} hard onMove={() => setAdd(a.key, moveRest(a.description, a.details))} />
                        </td>
                        <td className="px-1 py-1">
                          <DetailsInput value={a.details} onChange={(details) => setAdd(a.key, { details })} label={`פרטים שורה חדשה ${k + 1}`} />
                          <HashDetailsInput details={a.details} value={a.hashDetails} onChange={(hashDetails) => setAdd(a.key, { hashDetails })} label={`${t("hashlen.details", { limit: IMOVEIN.lineDetails.len })} ${k + 1}`} />
                        </td>
                        <td className="px-1 py-1">
                          <input className={`${field} w-24`} inputMode="numeric" value={a.qty} onChange={(e) => setAdd(a.key, { qty: e.target.value })} aria-label={`כמות שורה חדשה ${k + 1}`} />
                        </td>
                        <td className="px-1 py-1">
                          <DateInput className={`${field} w-36`} value={a.due} onChange={(e) => setAdd(a.key, { due: e.target.value })} aria-label={`אספקה שורה חדשה ${k + 1}`} />
                        </td>
                        <td className={`px-1 py-1 ${paint(issues, "unitPrice")}`}>
                          <ShownInput className={`${field} w-20`} value={a.unitPrice} shown={unitPriceShown(a.unitPrice)} onValue={(unitPrice) => setAdd(a.key, { unitPrice })} aria-label={`מחיר שורה חדשה ${k + 1}`} />
                          {priceMissing({ itemCode: a.itemCode, unitPrice: a.unitPrice, aux: a.aux, cancelled: false }) ? <PriceMissingChip className="mt-1 block w-fit" /> : null}
                        </td>
                        <td className="px-2 py-1.5 text-xs text-muted">
                          {a.aux ? "לא נכנס לייצור" : "פקע חדשה"}
                          <label className="mt-1 flex items-center gap-1 whitespace-nowrap">
                            <input type="checkbox" checked={a.aux} onChange={(e) => setAdd(a.key, { aux: e.target.checked })} aria-label={`חומר עזר שורה חדשה ${k + 1}`} />
                            חומר עזר
                          </label>
                        </td>
                        <td className="px-2 py-1">
                          <button type="button" className={`${small} mb-1 block`} onClick={() => copyAdded(a.key)} aria-label={t("orderEdit.copyRowOf", { row: `${k + 1}` })} title={t("orderEdit.copyRowTitle")} data-testid="order-edit-copy">
                            {t("orderEdit.copyRow")}
                          </button>
                          <button type="button" className={small} onClick={() => setAdded((ls) => ls.filter((x) => x.key !== a.key))}>
                            הסרה
                          </button>
                        </td>
      </tr>
    );
  };
  const merging = (id: string) => merges.some((m) => m.keepId === id || m.fromIds.includes(id));
  /** אפשר לאחד: אין המשך לשורה, והיא לא חומר עזר ולא באיחוד אחר */
  const canMerge = (item: OpenedOrderItem, line: EditLine | undefined) => Boolean(line) && line!.action === "keep" && !item.aux && !merging(item.orderId) && canDelete({ woStatus: item.woStatus, combined: item.combined, shipped: item.shipped, cancelled: item.cancelled, aux: item.aux, charged: Boolean(item.chargedDoc) });
  const asMerge = (id: string): MergeLine => {
    const i = order.items.findIndex((item) => item.orderId === id);
    const line = lines[i]!;
    return { itemCode: line.itemCode, description: line.description, details: line.details, qty: qtyOf(line.qty), unitPrice: line.unitPrice, due: order.items[i]!.dueWaiting ? "" : order.items[i]!.due };
  };
  const openLines = order.items.flatMap((item, i) => (canMerge(item, lines[i]) ? [item.orderId] : []));
  const suggestion = edit && !noSuggest ? suggestMergeGroups(openLines.map(asMerge))[0]?.map((k) => openLines[k]!) : undefined;
  function applyMerge(ids: string[], merged: MergedLine) {
    const group = ids.map(asMerge);
    const keepId = ids[keepIndex(group)]!;
    const fromIds = ids.filter((id) => id !== keepId);
    const at = order.items.findIndex((item) => item.orderId === keepId);
    setMerges((cur) => [...cur, { keepId, fromIds, text: merged.mergedFrom, before: lines[at]! }]);
    setLines((cur) =>
      cur.map((line) => {
        if (line.orderId === keepId) return { ...line, itemCode: merged.itemCode, description: merged.description, details: merged.details, qty: String(merged.qty), unitPrice: merged.unitPrice };
        return fromIds.includes(line.orderId) ? { ...line, action: "delete" as const } : line;
      }),
    );
    setPicked([]);
    setMergeAsk(null);
  }
  function undoMerge(id: string) {
    const merge = merges.find((m) => m.keepId === id || m.fromIds.includes(id));
    if (!merge) return;
    setMerges((cur) => cur.filter((m) => m !== merge));
    setLines((cur) => cur.map((line) => (line.orderId === merge.keepId ? merge.before : merge.fromIds.includes(line.orderId) ? { ...line, action: "keep" as const } : line)));
  }
  /** ביטול ההזמנה כולה: שורות שאין להן המשך מבוטלות, שורות ברצפה מבוטלות עם משימה למנהל הייצור (cancelOpenedOrder) */
  async function cancelWhole() {
    if (!cancelWhy.trim()) return setError(t("orderEdit.cancelWhyMissing"));
    setBusy(true);
    const res = await cancelOpenedOrder({ data: { orderCode: order.orderCode, reason: cancelWhy.trim() } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setCancelAsk(false);
    setEdit(false);
    setNote([t("orderEdit.cancelDone", { n: res.data.cancelled }), res.data.withTask ? t("orderEdit.cancelTasks", { n: res.data.withTask }) : ""].filter(Boolean).join(" "));
    onChanged();
  }
  async function save() {
    // מסירים את כל השורות: זו כוונה לבטל את ההזמנה — לא חוסמים, מפנים לכפתור (בעלים 7.12)
    if (lines.length && lines.every((l) => l.action === "delete") && !added.length) {
      setError("");
      setCancelWhy(reason);
      return setCancelAsk(true);
    }
    // רק מחירים שיש להם שדה במסך (כמו editable): שורה שבוטלה או חויבה לא נשמרת, ואין איפה לתקן אותה
    const onScreen = lines.filter((l, i) => {
      const item = order.items[i];
      return item && !item.chargedDoc && (item.cancelled ? l.action === "restore" : l.action === "keep");
    });
    const unclear = [...onScreen.map((l) => l.unitPrice), ...added.map((a) => a.unitPrice)].find((p) => p.trim() && !typedPrice(p));
    if (unclear) return setError(`מחיר ${unclear}: כותבים 1250 או 1.25`);
    // מה שבדיקות חשבשבת בשמירה לא רואות (CTO 24.11, rules/order-hash): מק״ט ארוך מ־20 או בתווים שאין בקובץ — בשורה שהשתנתה ובשורה חדשה
    const hashProblem = [...order.items.map((_, i) => lineIssues(i)[0]?.text), ...added.map((a, k) => addedIssues(a, k)[0]?.text)].find(Boolean);
    if (hashProblem) return setError(hashProblem);
    setError("");
    // בדיקות חשבשבת (בעלים 25.11, rules/order-hash-checks.ts) על מה שהשתנה ועל שורות חדשות בלבד: שורה שלא נגעו בה כבר נבדקה בפתיחה
    hashStates.current = {};
    const changed = [
      ...lines.flatMap((l, i) => {
        const item = order.items[i];
        if (!item || item.chargedDoc || !(item.cancelled ? l.action === "restore" : l.action === "keep")) return [];
        if (l.action === "keep" && l.itemCode === item.itemCode && l.description === item.description && l.unitPrice === item.unitPrice) return [];
        return [{ key: `l:${l.orderId}`, n: i + 1, itemCode: l.itemCode, description: l.description, unitPrice: l.unitPrice, merged: merges.some((m) => m.keepId === l.orderId) || Boolean(item.mergedFrom) }];
      }),
      ...added.map((a, k) => ({ key: `a:${a.key}`, n: lines.length + k + 1, itemCode: a.itemCode, description: a.description, unitPrice: a.unitPrice, merged: false })),
    ];
    if (changed.length) {
      setCheckingHash(true);
      const res = await checkOrderLines({ data: { lines: changed.map(({ itemCode, description, unitPrice, merged }) => ({ itemCode, description, unitPrice, merged })), foreign: order.foreign } }).catch(() => null);
      setCheckingHash(false);
      // השרת לא ענה: שומרים כרגיל. "לא ידוע" לא חוסם
      if (res?.ok) {
        hashStates.current = Object.fromEntries(changed.map((c, i) => [c.key, res.data.lines[i]?.item ?? ""]));
        const asks: HashAskLine[] = res.data.lines.flatMap((c, i) => (hasFinding(c) ? [{ ...c, key: changed[i]!.key, n: changed[i]!.n, description: changed[i]!.description || changed[i]!.itemCode }] : []));
        if (asks.length) return setHashAsk(asks);
      }
    }
    await send({});
  }
  /** התשובה לפריט חסר נשלחת עם השורה; פריט שנמצא מוחק סימון ישן; לא נבדק / לא ידוע — לא נשלח, והשרת משאיר את הסימון */
  async function send(decisions: Record<string, HashDecision>) {
    setHashAsk(null);
    const cardOf = (key: string) => (decisions[key]?.hashCard ? decisions[key]!.hashCard : hashStates.current[key] === "found" ? "" : undefined);
    const textOf = (key: string, description: string) => decisions[key]?.description ?? description;
    setBusy(true);
    const res = await updateOpenedOrder({
      data: {
        orderCode: order.orderCode,
        ...head,
        reason,
        lines: lines.map((l) => ({ ...l, description: textOf(`l:${l.orderId}`, l.description), qty: qtyOf(l.qty), hashCard: cardOf(`l:${l.orderId}`) })),
        added: added.map((a) => ({ itemCode: a.itemCode, description: textOf(`a:${a.key}`, a.description), details: a.details, qty: qtyOf(a.qty), due: a.due, unitPrice: a.unitPrice, aux: a.aux, hashCard: cardOf(`a:${a.key}`) ?? "", hashDetails: a.hashDetails ?? "" })),
        merged: merges.map(({ keepId, fromIds, text }) => ({ keepId, fromIds, text })),
      },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setEdit(false);
    const { kept, revision, added: newJobs, addedAux, restored } = res.data;
    setNote(
      [
        revision ? `ההזמנה עודכנה — עדכון ${revision}.` : "לא היה מה לשנות.",
        newJobs.length ? `${newJobs.length > 1 ? "נוספו הפקעות" : "נוספה הפקע"} ${newJobs.join(", ")} — לפתוח בפתיחת פקע.` : "",
        addedAux.length ? `נוסף חומר עזר ${addedAux.join(", ")}: לא נכנס לייצור. המצב שלו רשום בשורה.` : "",
        restored.length ? `${restored.length > 1 ? `הפקעות ${restored.join(", ")} חזרו` : `הפקע ${restored[0]} חזרה`} למסך הפתיחה.` : "",
        kept.length ? `${kept.length > 1 ? "הפקעות" : "הפקע"} ${kept.join(", ")} כבר ברצפה — כמות הייצור לא השתנתה (לשנות בפקע עצמה, בשאילתא).` : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
    onChanged();
  }
  const field = "h-9 w-full min-w-0 rounded-md border border-line bg-card px-2 text-sm text-ink";
  const small = "rounded-md border border-line px-2 py-1 text-xs font-semibold hover:bg-paper";
  return (
    <>
      <div className="no-print fixed inset-0 z-40 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label={`הזמנה ${order.orderCode}`} onClick={onClose}>
        <section className="grid max-h-[92vh] w-full max-w-6xl gap-3 overflow-auto rounded-2xl bg-card p-4" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold">
                הזמנה <bdi dir="ltr">{order.orderCode}</bdi> · {order.customer}
                {order.revision ? <span className="ms-2 rounded-md bg-paper px-2 py-0.5 text-sm font-semibold">עדכון {order.revision}</span> : null}
              </h2>
              <p className="text-sm text-muted">
                הזמנת לקוח <bdi dir="ltr">{order.orderNo || "—"}</bdi> · נפתחה {heDateTime(order.openedAt)}
                {order.createdBy ? ` ע״י ${order.createdBy}` : ""}
                {order.foreign ? " · חו״ל, בלי מע״מ" : ""}
                {order.archived ? " · בארכיון" : ""}
              </p>
            </div>
            <button type="button" className="font-semibold text-action-ink" onClick={onClose}>
              סגור
            </button>
          </div>
          <Note text={error} />
          {cancelAsk && !order.cancelled ? (
            <div className="grid gap-2 rounded-lg border border-danger bg-paper p-3" role="group" aria-label={t("orderEdit.cancelOrder")} data-testid="order-cancel-panel">
              <p className="text-sm font-semibold">{t("orderEdit.cancelTitle", { code: order.orderCode })}</p>
              <p className="text-xs text-muted">{t("orderEdit.cancelHelp")}</p>
              <input className={field} placeholder={t("orderEdit.cancelWhy")} value={cancelWhy} onChange={(e) => setCancelWhy(e.target.value)} aria-label={t("orderEdit.cancelWhy")} data-testid="order-cancel-reason" />
              <div className="flex flex-wrap gap-2">
                <BarButton disabled={busy || !cancelWhy.trim()} onClick={() => void cancelWhole()}>
                  {busy ? t("orderEdit.cancelling") : t("orderEdit.cancelConfirm")}
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => setCancelAsk(false)}>
                  {t("orderEdit.cancelBack")}
                </BarButton>
              </div>
            </div>
          ) : null}
          {order.cancelled ? <p className="rounded-lg bg-paper px-3 py-2 text-sm font-semibold text-danger" role="status">{t("orderEdit.cancelledNote")}</p> : null}
          {note ? (
            <p className="rounded-lg bg-paper px-3 py-2 text-sm" role="status">
              {note}
            </p>
          ) : null}
          {suggestion ? (
            <p className="flex flex-wrap items-center gap-2 rounded-lg bg-paper px-3 py-2 text-sm" role="status">
              <span>השורות של פקעות {suggestion.map((id) => order.items.find((item) => item.orderId === id)?.jobNo).join(", ")} נראות כמו שלבים של פריט אחד.</span>
              <button type="button" className={small} onClick={() => setMergeAsk(suggestion)}>
                איחוד
              </button>
              <button type="button" className={small} onClick={() => setNoSuggest(true)}>
                להשאיר כך
              </button>
            </p>
          ) : null}
          {edit ? (
            <div className="grid gap-2 sm:grid-cols-3">
              {(
                [
                  ["orderNo", "הזמנת לקוח"],
                  ["contact", "איש קשר"],
                  ["phone", "טלפון"],
                  ["email", "מייל"],
                  ["address", "כתובת"],
                  ["city", "עיר"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="grid gap-0.5 text-xs text-muted">
                  {label}
                  <input className={field} value={head[k]} onChange={(e) => setHead((h) => ({ ...h, [k]: e.target.value }))} aria-label={label} />
                </label>
              ))}
            </div>
          ) : (
            <p className="text-sm">{[order.contact, order.phone, order.email, [order.address, order.city].filter(Boolean).join(", ")].filter(Boolean).join(" · ") || "—"}</p>
          )}
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="px-2 py-1.5 text-right">פקע</th>
                  <th className="px-2 py-1.5 text-right">מק״ט</th>
                  <th className="px-2 py-1.5 text-right">תיאור</th>
                  <th className="px-2 py-1.5 text-right">פרטים</th>
                  <th className="px-2 py-1.5 text-right">כמות</th>
                  <th className="px-2 py-1.5 text-right">אספקה</th>
                  <th className="px-2 py-1.5 text-right">{order.foreign ? `מחיר (${order.currency})` : "מחיר"}</th>
                  <th className="px-2 py-1.5 text-right">מצב</th>
                  {edit ? <th className="px-2 py-1.5 text-right">שורה</th> : null}
                </tr>
              </thead>
              <tbody onKeyDown={copyCellFromAbove}>
                {order.items.map((item, i) => {
                  const line = edit ? lines[i] : undefined;
                  const follow = { woStatus: item.woStatus, combined: item.combined, shipped: item.shipped, cancelled: item.cancelled, aux: item.aux, charged: Boolean(item.chargedDoc) };
                  const going = line && line.action !== "keep" && line.action !== "restore";
                  // שורה שמחזירים נפתחת לעריכה מיד: באותה שמירה גם ההחזרה וגם השינויים (בעלים 2.11)
                  // חומר עזר שחויב כבר נמצא במסמך בחשבשבת: לקריאה בלבד
                  const editable = line && !item.chargedDoc && (item.cancelled ? line.action === "restore" : line.action === "keep");
                  const struck = item.cancelled ? line?.action !== "restore" : going;
                  const issues = edit ? lineIssues(i) : [];
                  return (
                    <Fragment key={item.orderId}>
                    <tr data-row={rowNo(item.orderId)} className={`border-t border-line align-top ${struck ? "text-muted" : ""}`}>
                      <td className={`px-2 py-1.5 font-semibold ${struck ? "line-through" : ""}`}>
                        <span className="flex items-center gap-1.5">
                          {edit && canMerge(item, line) ? <input type="checkbox" checked={picked.includes(item.orderId)} onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, item.orderId] : cur.filter((id) => id !== item.orderId)))} aria-label={`סימון לאיחוד ${item.jobNo}`} /> : null}
                          {item.aux ? "—" : item.jobNo}
                        </span>
                      </td>
                      {editable ? (
                        <>
                          <td className={`px-1 py-1 ${paint(issues, "itemCode")}`}>
                            <input className={`${field} min-w-24`} value={line.itemCode} onChange={(e) => setLine(i, { itemCode: e.target.value })} aria-label={`מק״ט ${item.jobNo}`} />
                            {!line.itemCode.trim() && line.description.trim() ? (
                              <button type="button" className="mt-0.5 text-xs font-semibold text-action-ink underline disabled:opacity-50" disabled={busy} title={t("hashcode.newTitle")} onClick={() => void openGlCode(line.description, line.details, item.aux, (itemCode) => setLine(i, { itemCode }))}>
                                {t("hashcode.new")}
                              </button>
                            ) : null}
                          </td>
                          <td className={`px-1 py-1 ${paint(issues, "description")}`}>
                            <input className={`${field} min-w-48`} value={line.description} onChange={(e) => setLine(i, { description: e.target.value })} aria-label={`תיאור ${item.jobNo}`} />
                            {line.description !== item.description ? <HashCounter value={line.description} limit={IMOVEIN.itemName.len} hard onMove={() => setLine(i, moveRest(line.description, line.details))} /> : null}
                          </td>
                          <td className="px-1 py-1">
                            <DetailsInput value={line.details} onChange={(details) => setLine(i, { details })} label={`פרטים ${item.jobNo}`} />
                            {line.details !== item.details || fileLength(line.details.trim()) > IMOVEIN.lineDetails.len ? (
                              <HashDetailsInput details={line.details} value={line.hashDetails ?? (line.details === item.details && item.hashDetails ? item.hashDetails : undefined)} onChange={(hashDetails) => setLine(i, { hashDetails })} label={`${t("hashlen.details", { limit: IMOVEIN.lineDetails.len })} ${item.jobNo}`} />
                            ) : null}
                          </td>
                          <td className="px-1 py-1">
                            <input className={`${field} w-24`} inputMode="numeric" value={line.qty} onChange={(e) => setLine(i, { qty: e.target.value })} aria-label={`כמות ${item.jobNo}`} />
                          </td>
                        </>
                      ) : (
                        <>
                          <td className={`px-2 py-1.5 ${struck ? "line-through" : ""}`}>{item.itemCode || "—"}</td>
                          <td className={`px-2 py-1.5 ${struck ? "line-through" : ""}`}>
                            {item.description}
                            {item.cancelled && item.cancelReason ? <span className="block text-xs text-muted no-underline">בוטלה — {item.cancelReason}</span> : null}
                          </td>
                          <td className={`whitespace-pre-line px-2 py-1.5 ${struck ? "line-through" : ""}`}>{item.details || "—"}</td>
                          <td className={`px-2 py-1.5 ${struck ? "line-through" : ""}`}>{heNum(item.qty)}</td>
                        </>
                      )}
                      <td className="whitespace-nowrap px-2 py-1.5">
                        {item.aux ? (
                          "—"
                        ) : editable ? (
                          <button type="button" className="underline decoration-dotted hover:text-action-ink" onClick={() => setDue(item)} aria-label={`שינוי תאריך אספקה ${item.jobNo}`}>
                            {item.dueWaiting ? DUE_WAITING_TEXT : item.due ? heDate(item.due) : "—"}
                          </button>
                        ) : item.dueWaiting ? (
                          DUE_WAITING_TEXT
                        ) : item.due ? (
                          heDate(item.due)
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={`px-1 py-1 ${paint(issues, "unitPrice")}`}>
                        {editable ? (
                          <ShownInput className={`${field} w-20`} value={line.unitPrice} shown={unitPriceShown(line.unitPrice)} onValue={(unitPrice) => setLine(i, { unitPrice })} aria-label={`מחיר ${item.jobNo}`} />
                        ) : (
                          <span className="px-1">{unitPriceShown(item.unitPrice) || "—"}</span>
                        )}
                        {/* שורה בלי מחיר יוצאת לחשבשבת ב־0 (CTO 24.11): תג עד שמקלידים מחיר, או 0 לשורה בחינם */}
                        {priceMissing({ itemCode: item.itemCode, unitPrice: editable ? line.unitPrice : item.unitPrice, aux: item.aux, cancelled: item.cancelled }) ? <PriceMissingChip className="mt-1 block w-fit" /> : null}
                        {/* פריט שלא נמצא בחשבשבת בפתיחה (בעלים 25.11): "פריט חסר בחשבשבת", או שאושר לפתוח לו כרטיס */}
                        <HashCardChip mark={item.hashCard} className="mt-1 block w-fit" />
                      </td>
                      <td className="px-2 py-1.5 text-muted">
                        {item.status}
                        {item.mergedFrom ? <span className="mt-1 block whitespace-pre-line text-xs">אוחדה מ:{"\n"}{item.mergedFrom}</span> : null}
                      </td>
                      {line ? (
                        <td className="px-2 py-1">
                          <button type="button" className={`${small} mb-1 block`} onClick={() => copyItem(i)} aria-label={t("orderEdit.copyRowOf", { row: item.aux ? item.itemCode : item.jobNo })} title={t("orderEdit.copyRowTitle")} data-testid="order-edit-copy">
                            {t("orderEdit.copyRow")}
                          </button>
                          {merging(item.orderId) ? (
                            <button type="button" className={small} onClick={() => undoMerge(item.orderId)}>
                              {line.action === "delete" ? "אוחדה · ביטול איחוד" : "שורה מאוחדת · ביטול איחוד"}
                            </button>
                          ) : item.cancelled ? (
                            <button type="button" className={small} onClick={() => setLine(i, { action: line.action === "restore" ? "keep" : "restore" })}>
                              {line.action === "restore" ? "תוחזר · ביטול" : "החזרת השורה"}
                            </button>
                          ) : line.action === "delete" ? (
                            <button type="button" className={small} onClick={() => setLine(i, { action: "keep" })}>
                              תימחק · ביטול
                            </button>
                          ) : line.action === "cancel" ? (
                            <div className="grid min-w-44 gap-1">
                              <input className={field} placeholder="סיבת הביטול (חובה)" value={line.cancelReason} onChange={(e) => setLine(i, { cancelReason: e.target.value })} aria-label={`סיבת ביטול ${item.jobNo}`} autoFocus />
                              <button type="button" className={small} onClick={() => setLine(i, { action: "keep", cancelReason: "" })}>
                                לא לבטל
                              </button>
                            </div>
                          ) : item.aux && canCancel(follow) ? (
                            <button type="button" className={small} onClick={() => setLine(i, { action: "cancel" })} aria-label={`ביטול שורה ${item.itemCode}`}>
                              ביטול שורה
                            </button>
                          ) : canDelete(follow) ? (
                            <button type="button" className={small} onClick={() => setLine(i, { action: "delete" })} aria-label={`מחיקת שורה ${item.jobNo}`}>
                              מחיקה
                            </button>
                          ) : canCancel(follow) ? (
                            <button type="button" className={small} onClick={() => setLine(i, { action: "cancel" })} aria-label={`ביטול שורה ${item.jobNo}`} title="לשורה כבר יש המשך (פקע / משלוח) — היא נשארת בהזמנה כמבוטלת, ומנהל הייצור מקבל משימה">
                              ביטול שורה
                            </button>
                          ) : (
                            <span className="text-xs text-muted">{removeBlock(follow)}</span>
                          )}
                        </td>
                      ) : null}
                    </tr>
                    {edit ? copiesOf(item.orderId).map(addedRow) : null}
                    </Fragment>
                  );
                })}
                {edit ? looseAdded.map(addedRow) : null}
              </tbody>
            </table>
          </div>

          {edit ? (
            <div className="flex flex-wrap items-end gap-2">
              <button type="button" className="h-10 rounded-lg border border-dashed border-line px-3 text-sm font-semibold text-action-ink hover:bg-paper" onClick={addLine}>
                + הוספת שורה
              </button>
              <button type="button" className="h-10 rounded-lg border border-line px-3 text-sm font-semibold text-action-ink hover:bg-paper disabled:opacity-40" disabled={picked.length < 2} onClick={() => setMergeAsk(picked)}>
                איחוד שורות{picked.length ? ` (${picked.length})` : ""}
              </button>
              <label className="grid min-w-64 flex-1 gap-0.5 text-xs text-muted">
                סיבת השינוי (נשמרת ביומן)
                <input className={field} placeholder="למשל: בקשת לקוח במייל" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="סיבת השינוי" />
              </label>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {edit ? (
              <>
                <BarButton disabled={busy || checkingHash} onClick={() => void save()}>
                  {checkingHash ? t("orderHash.checking") : busy ? "שומר…" : "שמירת השינויים"}
                </BarButton>
                <BarButton tone="ghost" disabled={busy} onClick={() => setEdit(false)}>
                  ביטול
                </BarButton>
                {order.cancelled ? null : (
                  <button type="button" className="h-11 rounded-lg border border-danger px-3 text-sm font-semibold text-danger hover:bg-paper" data-testid="order-cancel-open" onClick={() => setCancelAsk(true)}>
                    {t("orderEdit.cancelOrder")}
                  </button>
                )}
              </>
            ) : (
              <>
                <BarButton onClick={startEdit}>שינוי הזמנה</BarButton>
                {order.cancelled ? null : (
                  <button type="button" className="h-11 rounded-lg border border-danger px-3 text-sm font-semibold text-danger hover:bg-paper" data-testid="order-cancel-open" onClick={() => setCancelAsk(true)}>
                    {t("orderEdit.cancelOrder")}
                  </button>
                )}
                <Link to="/order-print/$code" params={{ code: order.orderCode }} className="inline-flex h-11 items-center rounded-lg border border-line px-3 text-sm font-semibold text-action-ink">
                  הדפסה
                </Link>
                <Link to="/order-print/$code" params={{ code: order.orderCode }} search={{ send: true }} className="inline-flex h-11 items-center rounded-lg border border-line px-3 text-sm font-semibold text-action-ink">
                  שליחה לאישור במייל
                </Link>
                {jobsLink ? (
                  <Link to={jobsLink.to} search={jobsLink.search as never} className="inline-flex h-11 items-center rounded-lg border border-line px-3 text-sm font-semibold text-action-ink">
                    {jobsLink.label}
                  </Link>
                ) : null}
                {onCopy ? (
                  <BarButton tone="ghost" onClick={onCopy}>
                    הזמנה חדשה מאותם פרטים
                  </BarButton>
                ) : null}
              </>
            )}
          </div>
          {edit ? <p className="text-xs text-muted" data-testid="order-edit-rows-hint">{t("orderEdit.rowsHint")}</p> : null}
          <p className="text-xs text-muted">
            {edit
              ? "שורה בלי פקע ברצפה — נמחקת. שורה שכבר יש לה פקע ברצפה, איחוד או משלוח — מבוטלת עם סיבה, נשארת בהזמנה כמבוטלת, ומנהל הייצור מקבל משימה. שורה שבוטלה — \"החזרת השורה\" פותחת אותה לעריכה, והיא חוזרת למסך הפתיחה. תאריך אספקה — לחיצה על התאריך. כמות של פקע שכבר ברצפה משנה רק את מה שהלקוח הזמין. איחוד שורות: רק שורות בלי פקע ברצפה, בלי איחוד גיליון ובלי משלוח; נשארת הפקע עם האספקה המאוחרת."
              : "\"הזמנה חדשה מאותם פרטים\" ממלאת את הטופס בלקוח ובשורות, בלי מספר הזמנה."}
          </p>
          {order.history.length ? (
            <details className="rounded-lg border border-line px-3 py-2 text-sm">
              <summary className="cursor-pointer font-semibold">יומן שינויים ({order.history.length})</summary>
              <ol className="mt-2 grid gap-2">
                {order.history.map((h, k) => (
                  <li key={k} className="border-t border-line pt-2 first:border-0 first:pt-0">
                    <p className="text-xs text-muted">
                      {h.revision ? `עדכון ${h.revision}` : "שינוי תאריך אספקה"} · {heDateTime(h.at)}
                      {h.by ? ` · ${h.by}` : ""}
                      {h.reason ? ` · ${h.reason}` : ""}
                    </p>
                    <ul className="list-disc ps-5">
                      {h.changes.map((c, j) => (
                        <li key={j}>{c}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </section>
      </div>
      {hashAsk ? <OrderHashDialog lines={hashAsk} busy={busy} onSave={(d) => void send(d)} onBack={() => setHashAsk(null)} /> : null}
      {mergeAsk ? <MergeLinesDialog lines={mergeAsk.map(asMerge)} currency={order.currency} foreign={order.foreign} onCancel={() => setMergeAsk(null)} onDone={(merged) => applyMerge(mergeAsk, merged)} /> : null}
      {/* מחוץ לרקע של החלון: לחיצה בחלון התאריך לא סוגרת את ההזמנה */}
      {due ? (
        <DueDateDialog
          target={{ orderId: due.orderId, label: `פקע ${due.jobNo}`, current: due.due, waiting: due.dueWaiting }}
          onClose={() => setDue(null)}
          onDone={(text) => {
            setDue(null);
            setNote(text);
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}
