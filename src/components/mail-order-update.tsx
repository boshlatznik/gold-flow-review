/**
 * כרטיס בתור האישורים להזמנה שהמספר שלה כבר קיים (mail/order-update.ts): "כבר נפתחה" עם הפקעות שלה,
 * או עדכון עם ההבדלים שורה־שורה — מה שבמערכת מול מה שבמסמך. רק מציג: שום דבר לא נכתב מכאן.
 */
import { Link } from "@tanstack/react-router";
import { FileDiff, FolderCheck } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import type { DiffField, OrderUpdate, UpdateMarker } from "@/lib/mes/mail/order-update";

const FIELD: Record<DiffField, MessageKey> = {
  qty: "mailUpdate.fieldQty",
  due: "mailUpdate.fieldDue",
  item: "mailUpdate.fieldItem",
  price: "mailUpdate.fieldPrice",
  barcode: "mailUpdate.fieldBarcode",
  cancel: "mailUpdate.fieldCancel",
};
const MARKER: Record<UpdateMarker, MessageKey> = {
  change: "mailUpdate.markChange",
  cancel: "mailUpdate.markCancel",
  repeat: "mailUpdate.markRepeat",
  recall: "mailUpdate.markRecall",
};

export function OrderUpdateBox({ update }: { update: OrderUpdate }) {
  const { t } = useT();
  const already = update.kind === "already_open";
  const Icon = already ? FolderCheck : FileDiff;
  return (
    <div className={`rounded-lg border-2 px-3 py-2 ${already ? "border-line bg-paper" : "border-[#b45309]/50 bg-hold"}`} data-testid="mail-order-update" data-kind={update.kind}>
      <p className="flex items-center gap-2 font-semibold">
        <Icon className="size-4 shrink-0" aria-hidden />
        {t(update.basis === "die" ? "mailUpdate.titleDie" : update.basis === "content" ? "mailUpdate.titleContent" : already ? "mailUpdate.titleAlready" : "mailUpdate.titleUpdate", { no: update.orderNo || "—" })}
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="text-muted">{update.basis === "die" || update.basis === "content" ? update.text : t(update.basis === "document" ? "mailUpdate.basisDoc" : "mailUpdate.basisOrder")}</span>
        {update.state === "finished" ? <span className="rounded bg-wait px-1.5 py-0.5 font-semibold">{t("mailUpdate.finished")}</span> : null}
        {update.markers.map((m) => (
          <span key={m} className="rounded bg-setup px-1.5 py-0.5 font-semibold">
            {t(MARKER[m])}
          </span>
        ))}
      </p>
      <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm" data-testid="mail-order-update-jobs">
        {update.jobs.slice(0, 12).map((j) => (
          <li key={j.jobNo} className="flex items-center gap-1">
            {j.screen === "open" ? (
              <Link to="/open" search={{ q: j.jobNo, jobs: "" }} className="font-semibold text-action-ink underline">
                {t("mailUpdate.job", { no: j.jobNo })}
              </Link>
            ) : (
              <Link to="/lookup" search={{ woNo: j.jobNo }} className="font-semibold text-action-ink underline">
                {t("mailUpdate.job", { no: j.jobNo })}
              </Link>
            )}
            <span className="text-xs text-muted">
              <bdi dir="ltr">{j.itemCode}</bdi>
            </span>
          </li>
        ))}
      </ul>
      {update.diffs.length ? (
        <table className="mt-2 w-full text-start text-sm" data-testid="mail-order-update-diff">
          <thead>
            <tr className="text-xs text-muted">
              <th className="text-start font-normal">{t("mailUpdate.colLine")}</th>
              <th className="text-start font-normal">{t("mailUpdate.colWhat")}</th>
              <th className="text-start font-normal">{t("mailUpdate.colOld")}</th>
              <th className="text-start font-normal">{t("mailUpdate.colNew")}</th>
            </tr>
          </thead>
          <tbody>
            {update.diffs.map((d, i) => (
              <tr key={i} className="border-t border-line align-top">
                <td>
                  <bdi dir="ltr">{d.field === "cancel" ? "" : d.line}</bdi>
                  {d.jobNo ? <span className="text-xs text-muted"> · {t("mailUpdate.job", { no: d.jobNo })}</span> : null}
                </td>
                <td className="font-semibold">{d.change === "added" ? t("mailUpdate.added") : d.change === "removed" ? t("mailUpdate.removed") : t(FIELD[d.field])}</td>
                <td>
                  <bdi>{d.old}</bdi>
                </td>
                <td className="font-semibold">
                  <bdi>{d.new}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : !already ? (
        <p className="mt-1 text-sm">{t("mailUpdate.noLineDiff")}</p>
      ) : null}
      {!already ? <p className="mt-2 text-xs text-muted">{t("mailUpdate.howTo")}</p> : null}
    </div>
  );
}
