/**
 * "הזמנת לקוח": פותח את קובץ ההזמנה של הלקוח (PDF / תמונה) בלשונית חדשה, מכל שלב של הפקע (הבעלים 16.12.2026) — פתיחת פקע, שחרור,
 * שאילתא. קובץ אחד — נפתח מיד; כמה — בוחרים מרשימה קצרה. הלשונית נפתחת עוד לפני הטעינה, כך שחוסם החלונות לא עוצר אותה. מנהל בלבד.
 */
import { useState } from "react";
import { getOrderFile, listOrderFiles, type OrderDoc } from "@/lib/mes/api/order-docs";
import { BarButton } from "@/components/mes-ui";
import { showToast } from "@/components/toast";
import { useT } from "@/lib/i18n";

type Ref = { woId?: string; orderId?: string; orderCode?: string };

function openBytes(win: Window, base64: string, mime: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || "application/pdf" }));
  win.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

export function OrderFileButton({ refTo, disabled, link }: { refTo: Ref; disabled?: boolean; link?: boolean }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<OrderDoc[] | null>(null);
  const has = Boolean(refTo.woId || refTo.orderId || refTo.orderCode);

  async function openDoc(doc: OrderDoc, win: Window | null) {
    const w = win ?? window.open("", "_blank");
    if (!w) return showToast(t("orderDoc.popup"), "error");
    const res = await getOrderFile({ data: { ...refTo, id: doc.id } }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!res.ok) {
      w.close();
      return showToast(res.error, "error");
    }
    openBytes(w, res.data.data, res.data.mime);
  }

  async function start() {
    // הלשונית נפתחת בתוך הלחיצה עצמה (חוסם חלונות קופצים), ונסגרת אם אין מה להציג בה
    const win = window.open("", "_blank");
    setBusy(true);
    try {
      const res = await listOrderFiles({ data: refTo }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
      if (!res.ok) {
        win?.close();
        return showToast(res.error, "error");
      }
      if (res.data.length === 0) {
        win?.close();
        return showToast(t("orderDoc.none"), "error");
      }
      if (res.data.length === 1) return await openDoc(res.data[0]!, win);
      win?.close();
      setChoices(res.data);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {link ? (
        <button type="button" disabled={disabled || busy || !has} onClick={() => void start()} className="font-semibold text-action-ink hover:underline disabled:opacity-50" data-testid="order-file">
          {busy ? t("orderDoc.loading") : t("orderDoc.open")}
        </button>
      ) : (
        <BarButton tone="ghost" disabled={disabled || busy || !has} onClick={() => void start()} data-testid="order-file">
          {busy ? t("orderDoc.loading") : t("orderDoc.open")}
        </BarButton>
      )}
      {choices ? (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setChoices(null)}>
          <div className="grid w-full max-w-md gap-2 rounded-xl bg-card p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="font-bold">{t("orderDoc.pick")}</div>
            {choices.map((doc) => (
              <button
                key={doc.id}
                type="button"
                className="rounded-md border border-line px-3 py-2 text-start hover:bg-paper"
                onClick={() => {
                  setChoices(null);
                  void openDoc(doc, null);
                }}
              >
                <bdi dir="ltr" className="font-semibold">
                  {doc.name}
                </bdi>
                <span className="ms-2 text-xs text-muted">{t(doc.source === "mail" ? "orderDoc.fromMail" : "orderDoc.fromUpload")}</span>
              </button>
            ))}
            <BarButton tone="ghost" onClick={() => setChoices(null)}>
              {t("orderDoc.close")}
            </BarButton>
          </div>
        </div>
      ) : null}
    </>
  );
}
