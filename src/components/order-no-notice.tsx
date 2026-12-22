/**
 * פתיחת הזמנה: מספר הזמנת לקוח שכבר נקלט (בעלים 11.11.2026). מופיע אחרי שעוזבים את השדה, לא חוסם.
 * ההזמנות שנמצאו — מספר פנימי, לקוח, תאריך פתיחה, פקעות — וקישור לכל אחת (בלשונית חדשה: הטופס נשאר כמו שהוא).
 * המילים ב־rules/order-no-match (orderNoNotice).
 */
import { Link } from "@tanstack/react-router";
import { heDate, heDateTime } from "@/lib/mes/rules/delivery-status";
import { orderNoNotice, type OrderNoCheck } from "@/lib/mes/rules/order-no-match";

export function OrderNoNotice({ check, customer, onClose }: { check: OrderNoCheck; customer: string; onClose: () => void }) {
  const notice = orderNoNotice(check, customer);
  if (!notice) return null;
  const warn = notice.tone === "warn";
  return (
    <div
      className={`no-print rounded-lg border border-line border-s-4 px-3 py-2 text-sm text-ink ${warn ? "border-s-action bg-setup" : "border-s-muted bg-card"}`}
      role="status"
      aria-live="polite"
      data-testid="order-no-notice"
    >
      <div className="flex items-start gap-2">
        <p className="flex-1 font-semibold text-title">{notice.title}</p>
        <button type="button" onClick={onClose} className="-m-1 h-8 shrink-0 rounded px-2 text-muted hover:bg-paper" aria-label="סגירת ההתראה">
          ✕
        </button>
      </div>
      {check.orders.length ? (
        <ul className="mt-1 space-y-1">
          {check.orders.map((o, i) =>
            o.hidden ? (
              <li key={`h${i}`} className="text-muted">
                הזמנה של לקוח שאינו שלך
              </li>
            ) : (
              <li key={o.orderCode || `${o.orderNo}${i}`} className="flex flex-wrap items-center gap-x-2">
                <span>
                  {o.orderCode ? <bdi dir="ltr" className="font-semibold">{o.orderCode}</bdi> : null}
                  {[o.customer, o.openedAt ? `נפתחה ${heDate(o.openedAt)}` : "", o.jobNos.length ? `${o.jobNos.length === 1 ? "פקע" : "פקעות"} ${o.jobNos.join(", ")}` : "", o.cancelled ? "בוטלה" : "", o.archived && !o.cancelled ? "בארכיון" : ""]
                    .filter(Boolean)
                    .map((part) => ` · ${part}`)
                    .join("")}
                  {o.orderNo.trim() !== check.orderNo.trim() ? (
                    <>
                      {" · נכתב "}
                      <bdi dir="ltr">{o.orderNo}</bdi>
                    </>
                  ) : null}
                </span>
                {o.orderCode ? (
                  <Link to="/lookup" search={{ orderNo: o.orderCode } as never} target="_blank" rel="noopener" className="font-semibold text-action-ink underline">
                    לפתוח את ההזמנה
                  </Link>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : null}
      {check.drafts.length ? (
        <ul className="mt-1 space-y-1 text-muted">
          {check.drafts.map((d) => (
            <li key={d.id}>
              {`טיוטה: ${d.title}${d.updatedAt ? ` · עודכנה ${heDateTime(d.updatedAt)}` : ""}${d.by ? ` · ${d.by}` : ""}`}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1 text-xs text-muted">{notice.hint}</p>
    </div>
  );
}
