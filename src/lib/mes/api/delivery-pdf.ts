/**
 * תעודת ייצוא (Packing List) כ־PDF עם טקסט ושדות לעריכה (הבעלים 17.12.2026), נבנה בשרת (packing-pdf.server.ts).
 * משמש את המייל ללקוח (תעודה אחת וכמה תעודות) ואת הכפתור "PDF לעריכה" במסך התעודה. ההדפסה נשארת מה־HTML.
 * תעודה בעברית: לא כאן (שלב הבא); המסך ממשיך לצלם אותה כמו קודם.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { readDelivery } from "./delivery";

export type DeliveryPdf = { fileName: string; base64: string };

export const deliveryPdf = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const mark = o.mark === "מקור" || o.mark === "טיוטה" ? (o.mark as "מקור" | "טיוטה") : ("העתק" as const);
    return { id: str(o.id, 80), mark };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DeliveryPdf>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const doc = await readDelivery(member, data.id);
      if (doc.lang !== "en") throw new MesError("PDF לעריכה קיים כרגע רק לתעודת ייצוא (Packing List). תעודה בעברית: הדפסה ← שמירה כ־PDF");
      const sql = await getSql();
      const [{ loadDocProfile }, { packingPdf, imageBytes }, { siteOrigin }, { readStored, BLOB_PREFIX }] = await Promise.all([
        import("@/lib/mes/plant-profile.server"),
        import("@/lib/mes/packing-pdf.server"),
        import("@/lib/incidents/incidents.server"),
        import("@/lib/mes/files/blob.server"),
      ]);
      const profile = await loadDocProfile(sql, member.plantId, { inline: true });
      const origin = siteOrigin();
      // חתימת המקבל: מה ש־readDelivery כבר נתן (podUrl): data URL, או /api/files/<נתיב> של Blob, שנקרא כאן ישירות (הכתובת דורשת משתמש מחובר בדפדפן)
      let recipient: Uint8Array | null = null;
      if (doc.podUrl && doc.podMime.startsWith("image/")) {
        const blobPath = doc.podUrl.startsWith("/api/files/") ? doc.podUrl.slice("/api/files/".length).split("/").map(decodeURIComponent).join("/") : "";
        const stored = await readStored(blobPath ? `${BLOB_PREFIX}${blobPath}` : doc.podUrl).catch(() => null);
        recipient = stored ? new Uint8Array(stored.bytes) : null;
      }
      const [mark, companySignature] = await Promise.all([imageBytes(profile.markUrl, origin), imageBytes(profile.signatureEnUrl, origin)]);
      const bytes = await packingPdf(doc, data.mark, profile, { mark, companySignature, recipientSignature: recipient });
      const label = doc.docNo.replace(/^(\d{2})\/(.+)$/, "$2-$1");
      return { fileName: `Packing-List-${label}.pdf`, base64: Buffer.from(bytes).toString("base64") };
    });
  });
