/**
 * הקישור ללקוח ל־PDF של הצעה מדף הסוכן (בעלים, 24.10: "וואטסאפ לא נפתח"): דפדפן שלא משתף קובץ PDF שולח לוואטסאפ קישור.
 * הקוד נוצר ונשמר (כגיבוב) ב־agentSaveQuotePdf (api/agent.ts); כאן — ה־PDF לפי הקוד, בלי כניסה (api/quote/$).
 * שרת בלבד.
 */
import { createHash } from "node:crypto";
import { getSql } from "@/lib/db";

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** ה־PDF של הצעה לפי הקוד שבקישור ללקוח — בלי כניסה; קוד לא מוכר / שפג — לא קיים (api/quote/$) */
export async function quotePdfByLink(code: string): Promise<Response> {
  const token = code.replace(/\.pdf$/i, "");
  const missing = () => new Response("Not found", { status: 404 });
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return missing();
  const sql = await getSql();
  const row = (await sql<{ quote_no: string; share_pdf: string }>`
    select quote_no, share_pdf from agent_quotes where share_hash = ${hashToken(token)} and share_until > now()
  `)[0];
  if (!row?.share_pdf) return missing();
  const { readStored } = await import("@/lib/mes/files/blob.server");
  const file = await readStored(row.share_pdf);
  if (!file) return missing();
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="quote-${row.quote_no.replace(/\//g, "-")}.pdf"`,
      "Cache-Control": "private, max-age=3600",
      "X-Robots-Tag": "noindex",
    },
  });
}
