/**
 * מודול הרכש, חלק 6: קריאת תעודת משלוח / חשבונית של ספק ב־AI (צד השרת). כמו קריאת מסמכי ה־C.O.C של הליבה:
 * PDF עם טקסט — מהטקסט; סריקה / צילום — מהתמונה (orderContent), דרך aiFetch (Gateway, ואם נגמר הקרדיט — xAI ישירות).
 * נכשל — הודעה בעברית שאפשר להמשיך ידנית, ומשימה אחת לבעלים כשנגמר הקרדיט (photo-guard). הקריאה היא הצעה בלבד.
 */
import { aiFetch } from "@/lib/mes/ai/client";
import { MesError } from "@/lib/mes/api/core";
import { noteAiCredit, photoAiTrouble } from "@/lib/mes/ai/photo-guard.server";
import { defaultScanModel, orderContent } from "@/lib/mes/scan-read";
import { INVOICE_PROMPT, NOTE_PROMPT, invoiceReadAnswer, noteReadAnswer, type InvoiceRead, type NoteRead } from "@/modules/purchasing/rules/doc-read";

export type DocFile = { bytes: Buffer; mime: string; name: string };
type DocAi = (kind: "note" | "invoice", file: DocFile) => Promise<string>;

let forced: DocAi | null = null;
/** לבדיקות: תשובת מודל מזויפת (null — המודל האמיתי) */
export function useDocAi(ai: DocAi | null) {
  forced = ai;
}

async function pdfText(bytes: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const extracted = await extractText(pdf, { mergePages: true });
  return Array.isArray(extracted.text) ? extracted.text.join("\n") : String(extracted.text ?? "");
}

const realAi: DocAi = async (kind, file) => {
  const isPdf = file.mime.includes("pdf") || file.name.toLowerCase().endsWith(".pdf");
  const text = isPdf ? await pdfText(file.bytes).catch(() => "") : "";
  const content = await orderContent(file.bytes, file.mime, file.name, text.trim().length > 200 ? text : "");
  const response = await aiFetch(
    { model: defaultScanModel(), temperature: 0, max_tokens: 4000, messages: [{ role: "user", content: [{ type: "text", text: kind === "note" ? NOTE_PROMPT : INVOICE_PROMPT }, ...content] }] },
    { signal: AbortSignal.timeout(90_000) },
  );
  if (!response.ok) throw new Error(`קריאת המסמך נכשלה (${response.status})`);
  const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
  const raw = body.choices?.[0]?.message?.content;
  return typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((p) => (typeof p === "string" ? p : String((p as { text?: unknown })?.text ?? ""))).join("") : "";
};

/** data:…;base64,… → קובץ */
export function fileOfDataUrl(dataUrl: string, name = "doc"): DocFile | null {
  const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) return null;
  return { bytes: Buffer.from(m[2]!, "base64"), mime: m[1]!, name };
}

async function failure(e: unknown, plantId: string): Promise<unknown> {
  const trouble = photoAiTrouble(e);
  if (!trouble) return e instanceof MesError ? e : new MesError(e instanceof Error && /[א-ת]/.test(e.message) ? e.message : "קריאת המסמך נכשלה — אפשר להמשיך ידנית");
  console.error("[purchase-doc-ai]", trouble, e instanceof Error ? e.message : e);
  if (trouble === "credit") await noteAiCredit(plantId).catch((err) => console.error("[purchase-doc-ai] owner task", err));
  return new MesError(
    trouble === "credit"
      ? "קריאה אוטומטית לא זמינה: נגמר הקרדיט ב־AI. ממשיכים ידנית (נפתחה משימה לבעלים)"
      : trouble === "timeout"
        ? "קריאת המסמך לקחה יותר מדי זמן — אפשר לנסות שוב או להמשיך ידנית"
        : "קריאה אוטומטית לא זמינה עכשיו — ממשיכים ידנית",
  );
}

export async function readNote(plantId: string, file: DocFile): Promise<NoteRead> {
  try {
    return noteReadAnswer(await (forced ?? realAi)("note", file));
  } catch (e) {
    throw await failure(e, plantId);
  }
}

export async function readInvoice(plantId: string, file: DocFile): Promise<InvoiceRead> {
  try {
    return invoiceReadAnswer(await (forced ?? realAi)("invoice", file));
  } catch (e) {
    throw await failure(e, plantId);
  }
}
