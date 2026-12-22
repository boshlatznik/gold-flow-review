/**
 * "PDF לעריכה" במסך תעודת ייצוא (הבעלים 17.12.2026: "ייצור ה PDF (לא להדפסה) יהיה PDF עם טקסט שניתן לעריכה").
 * מוריד את ה־Packing List שנבנה בשרת (api/delivery-pdf): טקסט אמיתי, וכל ערך שדה שאפשר לערוך בכל קורא PDF. מסומן COPY (המקור נשאר להדפסה),
 * בטיוטה DRAFT. ההדפסה לא משתנה.
 */
import { useState } from "react";
import { deliveryPdf } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { BarButton } from "@/components/mes-ui";

export function NotePdfButton({ id, draft }: { id: string; draft: boolean }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function download() {
    setBusy(true);
    setError("");
    try {
      const res = await deliveryPdf({ data: { id, mark: draft ? "טיוטה" : "העתק" } });
      if (!res.ok) throw new Error(res.error);
      const bytes = Uint8Array.from(atob(res.data.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = res.data.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      setError(t("np.pdfFail", { e: e instanceof Error ? e.message : "?" }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <BarButton tone="deep" disabled={busy} onClick={() => void download()} data-testid="note-pdf">
          {busy ? t("np.pdfBusy") : t("np.pdf")}
        </BarButton>
        <span className="text-xs text-muted">{t("np.pdfHint")}</span>
      </div>
      {error ? (
        <p className="font-semibold text-late-ink" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
