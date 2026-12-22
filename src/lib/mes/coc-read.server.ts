/**
 * קריאת מסמכי ספק ל־C.O.C (צד השרת): מפרט קרטון של היצרן, תעודת התאמה של ספק הגלי, רשומת FSC, שרטוט מבלט.
 * כמו קובץ הזמנה: PDF עם שכבת טקסט נקרא מהטקסט, סריקה / תמונה — מהתמונה (orderContent), דרך אותו aiFetch.
 * רשומת FSC מ־search.fsc.org נקראת בלי AI (parseFscRecord). שרטוט מבלט סרוק (עומן לייזר) — תמונת העמוד הראשון.
 *
 * מחזיר הצעה בלבד: המשתמש מאשר במסך, והשמירה ב־api/coc.ts (saveCocFacts).
 */
import { aiFetch } from "@/lib/mes/ai/client";
import { defaultScanModel, orderContent } from "@/lib/mes/scan-read";
import { pdfScanImages } from "@/lib/mes/pdf-images";
import { imageMime } from "@/lib/mes/image-mime";
import { parseFscRecord, type CocRead, type CocReadKind, type FscRecord } from "@/lib/mes/rules/coc";

export function emptyRead(kind: CocReadKind = "other"): CocRead {
  return { kind, maker: "", makerNote: "", grade: "", revision: "", props: [], material: "", code: "", sheetW: 0, sheetL: 0, sheetKg: 0, glue: "", docNo: "", orderNo: "", fsc: [], fscAddress: "", fscCheckedOn: "", drawing: "", how: "" };
}

const PROMPT = (gsm: string) => `You read a supplier document for a packaging plant's Certificate of Conformance. Answer with ONE JSON object only, no prose.
Decide "kind":
- "spec": a board/paper manufacturer's technical data sheet (several grammages in columns).
- "supplierCoc": a supplier's certificate of conformance / delivery certificate (e.g. corrugated single-face sheets).
- "fsc": an FSC certificate or FSC database record.
- "other": anything else.
Fields (use "" or 0 when not in the document — never guess):
{"kind":"spec|supplierCoc|fsc|other","maker":"the company that makes the material","makerNote":"its city/country or activity, short",
"grade":"product / grade name","revision":"the document's date or 'Updated' month as written, e.g. 07.2025",
"props":[{"label":"Hebrew label","value":"value with tolerance as printed","unit":"unit","method":"test method, ISO first"}],
"material":"material as named (Hebrew if the document is Hebrew)","code":"item code","sheetW":0,"sheetL":0,"sheetKg":0,"glue":"glue name/code",
"docNo":"certificate / delivery number","orderNo":"order number","revisionDate":"",
"fsc":[{"org":"","licence":"FSC-C……","cert":"……-COC-……","standard":"FSC-STD-……","validUntil":"YYYY-MM-DD"}]}
For "spec": take ONLY the column of ${gsm ? `${gsm} g/m²` : "the grammage asked for"}; one props entry per row, in this order and with these Hebrew labels when present:
משקל בסיס (Basis weight), עובי (Caliper), קשיחות MD, קשיחות CD, לחות (Moisture), חוזק פנימי (Internal bond), בהירות D65 (טבעי / גבוה), ברק · צד מודפס (Gloss), חלקות · צד מודפס (Smoothness), חספוס PPS, Cobb 60s (מודפס / גב), חוזק פני שטח · קיפול (Surface strength / Folding).
Units: g/m², µm, mN·m, %, J/m², s, m/s. Sheet sizes in mm, sheet weight in kg.`;

/** התשובה של המודל → CocRead. JSON שבור / חסר — ריק עם kind other */
export function cocReadAnswer(answer: string): CocRead {
  const at = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  let o: Record<string, unknown> = {};
  try {
    o = at >= 0 && end > at ? (JSON.parse(answer.slice(at, end + 1)) as Record<string, unknown>) : {};
  } catch {
    o = {};
  }
  const s = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  const n = (v: unknown) => {
    const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.]/g, ""));
    return Number.isFinite(x) && x > 0 ? x : 0;
  };
  const kind: CocReadKind = o.kind === "spec" || o.kind === "supplierCoc" || o.kind === "fsc" ? o.kind : "other";
  const props = (Array.isArray(o.props) ? o.props : [])
    .map((p) => (p && typeof p === "object" ? (p as Record<string, unknown>) : {}))
    .map((p) => ({ label: s(p.label, 60), value: s(p.value, 40), unit: s(p.unit, 16), method: s(p.method, 60) }))
    .filter((p) => p.label && p.value)
    .slice(0, 12);
  const fsc = (Array.isArray(o.fsc) ? o.fsc : [])
    .map((f) => (f && typeof f === "object" ? (f as Record<string, unknown>) : {}))
    .map((f) => ({ org: s(f.org), licence: s(f.licence, 20), cert: s(f.cert, 40), standard: s(f.standard, 60), validUntil: /^\d{4}-\d{2}-\d{2}$/.test(s(f.validUntil)) ? s(f.validUntil) : "" }))
    .filter((f) => /^FSC-C\d+/.test(f.licence))
    .slice(0, 6);
  return {
    ...emptyRead(kind),
    maker: s(o.maker),
    makerNote: s(o.makerNote, 80),
    grade: s(o.grade),
    revision: s(o.revision, 40),
    props,
    material: s(o.material),
    code: s(o.code, 40),
    sheetW: n(o.sheetW),
    sheetL: n(o.sheetL),
    sheetKg: n(o.sheetKg),
    glue: s(o.glue, 60),
    docNo: s(o.docNo, 40),
    orderNo: s(o.orderNo, 40),
    fsc,
  };
}

function fromFscRecord(r: FscRecord): CocRead {
  return {
    ...emptyRead("fsc"),
    maker: r.org,
    fsc: [{ org: r.org, licence: r.licence, cert: r.cert, standard: r.standard, validUntil: r.validUntil, status: r.status }],
    fscAddress: r.address,
    fscCheckedOn: r.checkedOn,
    how: r.status === "valid" ? "רשומת FSC נקראה מהקובץ" : "רשומת FSC נקראה — התעודה אינה בתוקף",
  };
}

async function pdfText(bytes: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const extracted = await extractText(pdf, { mergePages: true });
  return Array.isArray(extracted.text) ? extracted.text.join("\n") : String(extracted.text ?? "");
}

/**
 * קריאת מסמך. want = מה המסך ביקש ("drawing" — שרטוט; אחרת כל מסמך חומר). gsm — העמודה במפרט.
 * deps.fetcher — לבדיקות (תשובת מודל מזויפת).
 */
export async function readCocFile(file: { bytes: Buffer; mime: string; name: string }, opts: { want?: "drawing" | "doc"; gsm?: string; fetcher?: typeof fetch } = {}): Promise<CocRead> {
  const isPdf = file.mime.includes("pdf") || file.name.toLowerCase().endsWith(".pdf");
  const isImage = Boolean(imageMime(file.bytes));
  if (opts.want === "drawing") {
    const image = isImage ? file.bytes : isPdf ? ((await pdfScanImages(new Uint8Array(file.bytes)).catch(() => [] as Buffer[]))[0] ?? null) : null;
    const mime = image ? imageMime(image) : null;
    if (!image || !mime) throw new Error("לא נמצאה תמונת שרטוט בקובץ. מעלים תמונה (JPG / PNG) או PDF סרוק של המבלט");
    if (image.length > 1_500_000) throw new Error("תמונת השרטוט גדולה מדי (עד 1.5MB)");
    return { ...emptyRead("drawing"), drawing: `data:${mime};base64,${image.toString("base64")}`, how: "שרטוט נלקח מהקובץ" };
  }
  const text = isPdf ? await pdfText(file.bytes).catch(() => "") : "";
  const fsc = text ? parseFscRecord(text) : null;
  if (fsc) return fromFscRecord(fsc);
  const content = await orderContent(file.bytes, file.mime, file.name, text.trim().length > 200 ? text : "");
  const response = await aiFetch(
    { model: defaultScanModel(), temperature: 0, max_tokens: 4000, messages: [{ role: "user", content: [{ type: "text", text: PROMPT(opts.gsm ?? "") }, ...content] }] },
    { fetcher: opts.fetcher },
  );
  if (!response.ok) throw new Error(`קריאת המסמך נכשלה (${response.status})`);
  const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
  const raw = body.choices?.[0]?.message?.content;
  const answer = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((p) => (typeof p === "string" ? p : String((p as { text?: unknown })?.text ?? ""))).join("") : "";
  const read = cocReadAnswer(answer);
  const how = { spec: "מפרט יצרן נקרא", supplierCoc: "תעודת ספק נקראה", fsc: "תעודת FSC נקראה", other: "לא זוהה מסמך חומר", drawing: "" }[read.kind];
  return { ...read, how };
}
