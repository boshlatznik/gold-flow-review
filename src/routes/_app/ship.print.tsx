import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { copyMarks } from "@/components/delivery-docs";
import { DeliverySheet } from "@/components/packing-list";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { getDelivery, logDeliveryPrint, type DeliveryDoc } from "@/lib/mes/api";
import { printAfterPaint } from "@/lib/next-paint";
import { addA4Page, useA4Print } from "@/lib/print-page";

/**
 * הדפסה מרובה מהרשימה: כל התעודות שסומנו, בעבודת הדפסה אחת מהדפדפן. לכל תעודה מקור + העתק,
 * ותעודה שכבר הודפסה יוצאת בשני עותקים מסומנים "העתק" (copyMarks).
 * לא מנפיק טיוטות: טיוטה מודפסת כפי שהיא, וההנפקה (וקובץ חשבשבת) נשארת במסך התעודה.
 */
export const Route = createFileRoute("/_app/ship/print")({
  validateSearch: (search: Record<string, unknown>): { ids?: string } => (typeof search.ids === "string" ? { ids: search.ids } : {}),
  component: BulkPrintPage,
});

function BulkPrintPage() {
  useA4Print();
  const { ids = "" } = Route.useSearch();
  const list = ids.split(",").map((v) => v.trim()).filter(Boolean).slice(0, 50);
  const [docs, setDocs] = useState<DeliveryDoc[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void Promise.all(list.map((id) => getDelivery({ data: id }))).then((results) => {
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) setError(failed.error);
      setDocs(results.flatMap((r) => (r.ok ? [r.data] : [])));
    });
  }, [ids]);

  function print() {
    if (!docs?.length) return;
    void logDeliveryPrint({ data: { ids: docs.map((d) => d.id), what: "הדפסה מרובה" } });
    document.body.dataset.print = "note";
    const removePage = addA4Page();
    const done = () => {
      document.body.dataset.print = "";
      removePage();
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    printAfterPaint();
  }

  const drafts = docs?.filter((d) => d.status === "draft").length ?? 0;

  return (
    <Shell
      title={`הדפסת ${list.length} תעודות משלוח`}
      backTo="/ship"
      actions={
        <BarButton disabled={!docs?.length} onClick={print}>
          הדפסה ({docs?.length ?? 0} תעודות · {(docs?.length ?? 0) * 2} דפים)
        </BarButton>
      }
    >
      <div className="mx-auto flex w-full max-w-[220mm] flex-1 flex-col gap-4 p-4">
        <Note text={error} />
        {drafts ? (
          <Note text={`${drafts} מהתעודות עדיין טיוטה. הן יודפסו כמו שהן, בלי הנפקה ובלי קובץ חשבשבת. להנפקה פותחים את התעודה.`} />
        ) : null}
        {!docs ? <p className="text-sm text-muted">טוען את התעודות…</p> : null}
        {docs?.map((doc) => (
          <div key={doc.id} className="screen-only">
            <DeliverySheet doc={doc} mark={copyMarks(doc)[0]!} />
          </div>
        ))}
        <div className="print-only">
          {docs?.flatMap((doc) =>
            copyMarks(doc).map((mark, index) => (
              <div key={`${doc.id}-${index}`} className="delivery-copy">
                <DeliverySheet doc={doc} mark={mark} />
              </div>
            )),
          )}
        </div>
      </div>
    </Shell>
  );
}
