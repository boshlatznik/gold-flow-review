/**
 * שער ההזמנות של תיבת ה־Gmail: xAI מחליט על כל מייל שנמשך אם יש בו הזמנה. בלי ההחלטה הזו המייל לא עובר לאישור.
 *
 * • דואר מערכת של Google (התראת אבטחה, אימות דו־שלבי, App Password, הגדרות חשבון) — "לא הזמנה" עוד לפני המודל.
 * • המודל רואה: שולח, נושא, גוף, וכל קובץ (טקסט ה־PDF, או תמונה של עמוד סרוק / צילום).
 * • הזמנה = המודל אמר הזמנה, ויש לקוח, ועוד פריט עם כמות או מספר הזמנה מפורש. אחרת "לא הזמנה".
 * • דוגמאות: מה שהמנהל דחה (שלילי) ומה שסונן ונפתח ידנית (חיובי) — נכנסות לבקשה בכל משיכה.
 * לא עושה: לא שומר ולא מוחק. כשל (אין מפתח / שגיאה) = אין החלטה, והמייל נשאר בתיבה לפעם הבאה.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { logoImage, pdfsForText, pickOrderFiles } from "@/lib/mes/mail/order-files";
import { getSql } from "@/lib/db";

export type GateFile = { name: string; mime: string; size: number; content: Buffer };
/**
 * question — מה שואלים, לפי מי השולח (ניתוב בספקים ולקוחות):
 * full — שולח לא מוכר: האם זו הזמנה של לקוח · direction — לקוח וגם ספק: מי הנפיק את המסמך ולמי ·
 * topic — לקוח בלבד: הזמנה חדשה או שרשור בנושא אחר. context — מה שידוע על השולח, במשפט.
 */
export type GateQuestion = "full" | "direction" | "topic";
export type GateInput = { from: string; fromName: string; subject: string; body: string; files: GateFile[]; question?: GateQuestion; context?: string };
export type GateVerdict = {
  isOrder: boolean;
  reason: string;
  customer: string;
  orderNo: string;
  items: { item: string; qty: string }[];
  by: "rule" | "xai";
  /** customer_order / our_purchase_order / supplier_document / other_topic / not_order */
  docType?: string;
};
/** note — למה (סיבת הדחייה של המנהל / "נפתחה ידנית" / בדיקת קליטה) */
export type Example = { kind: "positive" | "negative"; sender: string; subject: string; fileShape: string; note?: string };

/** דואר מערכת של גוגל: לא הזמנה, בלי לשאול את המודל */
export function googleSystemMail(from: string, subject: string): string {
  const sender = from.toLowerCase();
  const s = subject.toLowerCase();
  const googleSender = /@(accounts\.)?google\.com$|@googlemail\.com$|^no-?reply@.*google/.test(sender);
  const securityWords = /security alert|התראת אבטחה|2-step|אימות דו[־-]?שלבי|app password|סיסמת אפליקציה|סיסמאות אפליקציה|sign-in|כניסה חדשה|critical security|your google account|חשבון google|verification code|קוד אימות/.test(s);
  if (googleSender) return "דואר מערכת של Google";
  if (securityWords) return "התראת אבטחה / חשבון — לא הזמנה";
  return "";
}

/** צורת הקבצים, ללמידה: סוג ותבנית השם (ספרות → #) */
export function fileShape(files: { name: string; mime: string }[]): string {
  return files
    .map((f) => {
      const ext = (f.name.split(".").pop() ?? "").toLowerCase() || f.mime.split("/").pop() || "?";
      const pattern = f.name.replace(/\d/g, "#").replace(/#{2,}/g, "#").slice(0, 40);
      return `${ext}:${pattern}`;
    })
    .join(", ");
}

export async function loadExamples(plantId: string): Promise<Example[]> {
  const sql = await getSql();
  // דחייה בגלל כפילות (אותה הזמנה כבר נקלטה) לא מלמדת שזו "לא הזמנה" — לא נכנסת לדוגמאות
  // וגם הזמנה אמיתית שהלקוח ביטל אחר כך ("לא רלוונטי – בוטלה"): היא הייתה הזמנה, ואסור שתלמד שהזמנות של הלקוח הזה אינן הזמנות
  const rows = await sql<{ kind: "positive" | "negative"; sender: string; subject: string; file_shape: string; note: string }>`
    (select kind, sender, subject, file_shape, note from mail_examples where plant_id = ${plantId} and kind = 'positive' order by created_at desc limit 15)
    union all
    (select kind, sender, subject, file_shape, note from mail_examples where plant_id = ${plantId} and kind = 'negative' and note not ilike '%כפיל%' and note not ilike '%duplicate%'
       and note not ilike '%בוטל%' and note not ilike '%לא רלוונטי%' and note not ilike '%cancel%' order by created_at desc limit 15)
  `;
  return rows.map((r) => ({ kind: r.kind, sender: r.sender, subject: r.subject, fileShape: r.file_shape, note: r.note }));
}

const PROMPT = `אתה מסנן תיבת דואר של בית דפוס/אריזות שמרכזת הזמנות רכש מלקוחות.
החלט אם המייל הזה הוא הזמנה (הזמנת רכש / הזמנת עבודה מלקוח). התראות אבטחה, אימות דו־שלבי, סיסמאות אפליקציה, דואר מערכת, פרסומות, ניוזלטרים, חשבוניות לתשלום, אישורי משלוח ושאלות כלליות — אינם הזמנה.
אות הזהב (Gold Letter, ח.פ. 519000038) היא בית הדפוס. השאלה היא מי קונה ממי:
• הזמנה של לקוח (customer_order) — חברה אחרת קונה מאות הזהב. המסמך (הזמנת רכש / הזמנת טובין / Purchase Order / PO) הונפק על ידי הלקוח, ואות הזהב מופיעה בו כספק ("ספק: אות הזהב", "לכבוד אות הזהב", Vendor). זו הזמנה גם כשכתוב בה "ספק" — הספק הוא אות הזהב.
• הזמנת רכש של אות הזהב (our_purchase_order) — אות הזהב קונה: המסמך הונפק על ידי אות הזהב (הלוגו / הכתובת / "המזמין" של אות הזהב), והחברה השנייה היא הספק ("ח.פ. ספק" שאינו 519000038).
• מסמך של ספק (supplier_document) — חברה מוכרת לאות הזהב ושולחת מסמך משלה: אישור הזמנה, חשבונית, הצעת מחיר, תעודת משלוח — ואות הזהב בו היא הלקוח.
הזמנה רק אם יש לקוח מזוהה, ובנוסף פריט עם כמות או מספר הזמנה מפורש.
docType: "customer_order" (לקוח מזמין מאיתנו) / "our_purchase_order" (אנחנו מזמינים מספק) / "supplier_document" (מסמך של ספק אלינו) / "other_topic" (שרשור בנושא אחר: סטטוס, תלונה, גרפיקה, הצעת מחיר) / "not_order" (כל השאר).
החזר JSON בלבד: {"docType": "", "isOrder": true/false, "reason": "משפט קצר בעברית", "customer": "", "orderNo": "", "items": [{"item": "", "qty": ""}]}`;

/** השאלה לפי מי השולח — כדי שהמודל יבדוק את מה שבאמת לא ידוע */
const QUESTION: Record<GateQuestion, string> = {
  full: "השולח לא ברשימת הספקים והלקוחות. בדוק קודם מי הנפיק את המסמך ולמי, ורק אז אם זו הזמנה.",
  direction:
    "השולח הוא גם לקוח וגם ספק של אות הזהב. השאלה העיקרית: מי קונה ממי במסמך הזה. אם הם הנפיקו הזמנת רכש ואות הזהב מופיעה בה כספק — הם קונים מאיתנו: הזמנה של לקוח. אם אות הזהב הנפיקה את ההזמנה והם הספק, או שזה אישור הזמנה / חשבונית / תעודת משלוח שלהם — לא הזמנה.",
  topic:
    "השולח הוא לקוח של אות הזהב — הזמנת רכש / הזמנת טובין ממנו היא הזמנה של לקוח (הוא קונה, אות הזהב הספק). השאלה העיקרית: האם יש כאן הזמנה (קובץ הזמנה, או פריטים וכמויות), או שרשור בנושא אחר בלי הזמנה — שאלת סטטוס, תלונה, אישור גרפיקה, בקשת הצעת מחיר (other_topic).",
};

type Fetcher = typeof fetch;
let fetcher: Fetcher = (...args) => fetch(...args);
/** לבדיקות: החלפת הקריאה ל־xAI */
export function setGateFetcher(fn: Fetcher | null) {
  fetcher = fn ?? ((...args) => fetch(...args));
}

/** טקסט ה־PDF של כל קובץ (בלי AI) — לכללים שלפני השאלה למודל. סרוק / תמונה — "" */
export async function fileTexts(files: GateFile[]): Promise<string[]> {
  const out: string[] = [];
  // כל קובצי ההזמנה שבמייל (לא רק ארבעת הראשונים: custr שולחת שש הזמנות במייל אחד), ואחריהם שאר ה־PDF הקטנים
  for (const f of pdfsForText(files)) {
    if (!(/pdf/.test(f.mime) || /\.pdf$/i.test(f.name)) || f.size >= 8_000_000) continue;
    try {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const got = await extractText(await getDocumentProxy(new Uint8Array(f.content)), { mergePages: true });
      out.push(Array.isArray(got.text) ? got.text.join("\n") : String(got.text ?? ""));
    } catch {
      out.push("");
    }
  }
  return out;
}

export { imageMime } from "@/lib/mes/image-mime";
import { imageMime } from "@/lib/mes/image-mime";

async function fileParts(files: GateFile[]): Promise<Array<Record<string, unknown>>> {
  const parts: Array<Record<string, unknown>> = [];
  // הקבצים לפי הכלל המשותף (order-files.ts): כל קובצי ה־PDF של ההזמנה, ותמונות רק כשאין PDF. תמונות חתימה / לוגו לא נשלחות
  // (לא אומרות כלום על ההזמנה, ועלולות להיות פסולות), וגרפיקה נשלחת בשם בלבד
  const pick = pickOrderFiles(files);
  const named = files.filter((x) => !pick.chosen.includes(x) && !logoImage(x)).slice(0, 8);
  for (const f of named) parts.push({ type: "text", text: `קובץ ${f.name} (${f.mime}, ${Math.round(f.size / 1024)}KB) — תוכן לא נקרא` });
  for (const f of pick.chosen) {
    const isPdf = /pdf/.test(f.mime) || /\.pdf$/i.test(f.name);
    const isImage = /^image\/(jpeg|png|webp)/.test(f.mime) || /\.(jpe?g|png|webp)$/i.test(f.name);
    if (isPdf && f.size < 8_000_000) {
      let text = "";
      try {
        const { extractText, getDocumentProxy } = await import("unpdf");
        const out = await extractText(await getDocumentProxy(new Uint8Array(f.content)), { mergePages: true });
        text = Array.isArray(out.text) ? out.text.join("\n") : String(out.text ?? "");
      } catch {
        text = "";
      }
      if (text.trim().length > 40) parts.push({ type: "text", text: `קובץ ${f.name} (PDF):\n${text.slice(0, 6000)}` });
      else {
        // PDF סרוק: העמוד הראשון כתמונה (כמו בקליטת הזמנה מקובץ)
        const { orderContent } = await import("@/lib/mes/scan-read");
        try {
          parts.push({ type: "text", text: `קובץ ${f.name} (PDF סרוק):` }, ...(await orderContent(f.content, f.mime, f.name)).slice(0, 1));
        } catch {
          parts.push({ type: "text", text: `קובץ ${f.name} (PDF בלי טקסט קריא)` });
        }
      }
    } else if (isImage && f.size < 6_000_000) {
      const mime = imageMime(f.content);
      if (mime) parts.push({ type: "text", text: `קובץ ${f.name} (תמונה):` }, { type: "image_url", image_url: { url: `data:${mime};base64,${f.content.toString("base64")}`, detail: "high" } });
      else parts.push({ type: "text", text: `קובץ ${f.name} (תמונה בפורמט שלא נקרא)` });
    } else {
      parts.push({ type: "text", text: `קובץ ${f.name} (${f.mime}, ${Math.round(f.size / 1024)}KB) — תוכן לא נקרא` });
    }
  }
  return parts;
}

/**
 * למה השער לא החליט בפעם האחרונה (gateOrder החזיר null):
 * down — ה־AI עצמו לא זמין: אין מפתח, סירוב (401 / 402 אין קרדיט / 403), עומס (408 / 429), שגיאת שרת (5xx), או שהקריאה נפלה / לא נענתה בזמן.
 * mail — ה־AI ענה, אבל לא על המייל הזה: בקשה שנדחתה (400 וכו׳, למשל תמונה פסולה) או תשובה שאינה JSON.
 * ההבדל קובע מה קורה למייל (gmail.server.ts): "mail" נספר, ואחרי 3 פעמים נרשם "לבדיקה ידנית"; "down" לא נספר — המייל מחכה ל־AI.
 */
export type GateTrouble = { kind: "" | "down" | "mail"; detail: string };
let lastTrouble: GateTrouble = { kind: "", detail: "" };
export function gateTrouble(): GateTrouble {
  return lastTrouble;
}

/** סטטוס שאומר שה־AI לא זמין (ולא שהבקשה הזו פסולה) */
function downStatus(status: number): boolean {
  return status === 401 || status === 402 || status === 403 || status === 408 || status === 429 || status >= 500;
}

/**
 * בדיקה קצרה שה־AI עונה בכלל (שאלה של מילה אחת, בלי המייל). נקראת רק אחרי שמייל נכשל עם "down", כדי להבדיל בין
 * AI שלא זמין (המייל מחכה) לבין מייל אחד שמפיל את הקריאה (נספר, ואחרי 3 פעמים לא תוקע את התיבה — התקלה של 14.10).
 */
export async function aiAnswers(): Promise<boolean> {
  if (!aiKeyPresent()) return false;
  const model = process.env.XAI_GATE_MODEL?.trim() || "grok-4-1-fast-non-reasoning";
  try {
    const response = await aiFetch({ model, temperature: 0, max_tokens: 5, messages: [{ role: "user", content: "ענה במילה אחת: כן" }] }, { signal: AbortSignal.timeout(20000), fetcher, fallbacks: [] });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * ההחלטה. null = אין החלטה (אין מפתח / שגיאה / תשובה לא קריאה) — המייל לא עובר לאישור ונשאר בתיבה; הסיבה ב־gateTrouble().
 */
export async function gateOrder(input: GateInput, examples: Example[]): Promise<GateVerdict | null> {
  lastTrouble = { kind: "", detail: "" };
  const system = googleSystemMail(input.from, input.subject);
  if (system) return { isOrder: false, reason: system, customer: "", orderNo: "", items: [], by: "rule" };
  const key = aiKeyPresent();
  if (!key) {
    lastTrouble = { kind: "down", detail: "אין מפתח AI בהגדרות האתר" };
    return null;
  }
  const learned = examples.length
    ? `\nדוגמאות מההחלטות הקודמות של המנהל (השתמש בהן כדי לא לחזור על טעות):\n${examples
        .map((e) => `• ${e.kind === "positive" ? "כן הזמנה" : "לא הזמנה"} — שולח ${e.sender || "?"} · נושא "${e.subject}" · קבצים: ${e.fileShape || "אין"}${e.note ? ` · למה: ${e.note}` : ""}`)
        .join("\n")}`
    : "";
  const ask = [PROMPT, input.context ? `\nמה שידוע על השולח: ${input.context}` : "", `\n${QUESTION[input.question ?? "full"]}`, learned].join("");
  const content: Array<Record<string, unknown>> = [
    { type: "text", text: ask },
    { type: "text", text: `שולח: ${input.fromName} <${input.from}>\nנושא: ${input.subject}\nגוף:\n${input.body.slice(0, 4000)}` },
    ...(await fileParts(input.files)),
  ];
  // מה קרה בכל מודל: אם אחד מהם ענה (גם תשובה לא קריאה) — התקלה במייל, לא ב־AI
  let answered = false;
  let down = "";
  let mailTrouble = "";
  for (const model of [process.env.XAI_GATE_MODEL?.trim() || "grok-4-1-fast-non-reasoning", "grok-4.5"]) {
    let gotResponse = false;
    try {
      // המודלים כאן מנוסים אחד אחרי השני — בלי גיבוי נוסף של ה־Gateway
      let response = await aiFetch({ model, temperature: 0, max_tokens: 800, response_format: { type: "json_object" }, messages: [{ role: "user", content }] }, { signal: AbortSignal.timeout(60000), fetcher, fallbacks: [] });
      // המודל דחה את הבקשה (400 — למשל invalid_image): שוב, בלי התמונות — הטקסט והשמות מספיקים לרוב ההחלטות
      if (response.status === 400 && content.some((p) => p.type === "image_url")) {
        const textOnly = content.map((p) => (p.type === "image_url" ? { type: "text", text: "(תמונה שלא נשלחה)" } : p));
        response = await aiFetch({ model, temperature: 0, max_tokens: 800, response_format: { type: "json_object" }, messages: [{ role: "user", content: textOnly }] }, { signal: AbortSignal.timeout(60000), fetcher, fallbacks: [] });
      }
      if (!response.ok) {
        console.warn(`gate: ${model} answered ${response.status}`);
        if (downStatus(response.status)) down = `${model} ענה ${response.status}${response.status === 402 ? " (נגמר הקרדיט)" : ""}`;
        else mailTrouble = `${model} דחה את הבקשה (${response.status})`;
        continue;
      }
      gotResponse = true;
      answered = true;
      const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content ?? "";
      const raw = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Partial<GateVerdict>;
      const items = Array.isArray(raw.items) ? raw.items.map((i) => ({ item: String(i?.item ?? "").trim(), qty: String(i?.qty ?? "").trim() })).filter((i) => i.item || i.qty) : [];
      const customer = String(raw.customer ?? "").trim();
      const orderNo = String(raw.orderNo ?? "").trim();
      // הכלל שלנו מעל המודל: לקוח, ועוד פריט עם כמות או מספר הזמנה מפורש
      const complete = Boolean(customer) && (Boolean(orderNo) || items.some((i) => i.item && /\d/.test(i.qty)));
      const docType = String((raw as { docType?: unknown }).docType ?? "").trim();
      // המודל אמר שזה לא הזמנה של לקוח (הזמנה שלנו לספק, מסמך של ספק, נושא אחר) — לא הזמנה גם אם סימן isOrder
      const isOrder = raw.isOrder === true && complete && (!docType || docType === "customer_order");
      return {
        isOrder,
        reason: String(raw.reason ?? "").trim().slice(0, 300) || (isOrder ? "זוהתה הזמנה" : raw.isOrder === true ? "חסר לקוח, פריט וכמות או מספר הזמנה" : "לא הזמנה"),
        customer,
        orderNo,
        items,
        by: "xai",
        ...(docType ? { docType } : {}),
      };
    } catch (error) {
      // ענה אבל התשובה לא נקראה — תקלה של המייל; לא ענה בכלל (רשת / פסק זמן) — ה־AI לא זמין
      if (gotResponse) mailTrouble = `${model} החזיר תשובה לא קריאה`;
      else down = `${model} לא ענה (${error instanceof Error ? error.name : "שגיאה"})`;
      continue;
    }
  }
  lastTrouble = answered || mailTrouble ? { kind: "mail", detail: mailTrouble || "תשובה לא קריאה" } : { kind: "down", detail: down || "ה־AI לא ענה" };
  return null;
}

const PUBLIC_DOMAINS = /^(gmail|googlemail|yahoo|hotmail|outlook|live|walla|icloud|me)\./;

/**
 * פספוס: הזמנה נפתחה ידנית, ומייל מהשבועיים האחרונים בתיבת ה־Gmail סומן "לא הזמנה" — אותו מספר הזמנה בנושא/בגוף,
 * או שולח של אותו לקוח (אותה כתובת, או אותו דומיין עסקי). השולח, הנושא וצורת הקובץ נשמרים כדוגמה חיובית.
 */
export async function learnMissedOrder(plantId: string, order: { orderNo: string; customer: string }): Promise<number> {
  const sql = await getSql();
  const no = String(order.orderNo ?? "").trim();
  const card = order.customer ? (await sql<{ email: string }>`select email from customers where plant_id = ${plantId} and name = ${order.customer} limit 1`)[0] : undefined;
  const email = (card?.email ?? "").trim().toLowerCase();
  const domain = email.split("@")[1] ?? "";
  const businessDomain = domain && !PUBLIC_DOMAINS.test(domain) ? domain : "";
  if (!no && !email) return 0;
  const missed = await sql<{ id: string; from_address: string; subject: string; attachments: string }>`
    select m.id, m.from_address, m.subject, m.attachments
    from mail_messages m join mailboxes b on b.id = m.mailbox_id
    where m.plant_id = ${plantId} and b.source = 'gmail' and m.state = 'skipped' and m.skip_reason like 'not_order:%'
      and m.created_at > now() - interval '14 days'
      and (
        (${no} <> '' and (m.subject ilike ${`%${no}%`} or m.excerpt ilike ${`%${no}%`}))
        or (${email} <> '' and lower(m.from_address) = ${email})
        or (${businessDomain} <> '' and lower(m.from_address) like ${`%@${businessDomain}`})
      )
    limit 5
  `;
  for (const m of missed) {
    let files: { name: string; contentType?: string }[] = [];
    try {
      files = JSON.parse(m.attachments || "[]") as { name: string; contentType?: string }[];
    } catch {
      files = [];
    }
    await sql`
      insert into mail_examples (id, plant_id, kind, message_id, sender, subject, file_shape, note)
      values (${crypto.randomUUID()}, ${plantId}, 'positive', ${m.id}, ${m.from_address}, ${m.subject.slice(0, 200)},
              ${fileShape(files.map((f) => ({ name: f.name, mime: f.contentType ?? "" })))}, ${`נפתחה ידנית: ${no || order.customer}`})
      on conflict (plant_id, message_id, kind) do nothing
    `;
  }
  return missed.length;
}

/** דחייה של המנהל במסך האישור: השולח, הנושא וצורת הקבצים — דוגמה שלילית */
export async function learnRejected(plantId: string, proposalId: string, reason: string): Promise<void> {
  const sql = await getSql();
  const row = (await sql<{ message_id: string; from_address: string; subject: string; attachments: string; source: string; kind: string }>`
    select m.id as message_id, m.from_address, m.subject, m.attachments, b.source, p.kind
    from mail_proposals p join mail_messages m on m.id = p.message_id join mailboxes b on b.id = m.mailbox_id
    where p.id = ${proposalId} and p.plant_id = ${plantId}
  `)[0];
  if (!row || row.source !== "gmail" || row.kind !== "new_order") return;
  let files: { name: string; contentType?: string }[] = [];
  try {
    files = JSON.parse(row.attachments || "[]") as { name: string; contentType?: string }[];
  } catch {
    files = [];
  }
  await sql`
    insert into mail_examples (id, plant_id, kind, message_id, sender, subject, file_shape, note)
    values (${crypto.randomUUID()}, ${plantId}, 'negative', ${row.message_id}, ${row.from_address}, ${row.subject.slice(0, 200)},
            ${fileShape(files.map((f) => ({ name: f.name, mime: f.contentType ?? "" })))}, ${reason.slice(0, 200)})
    on conflict (plant_id, message_id, kind) do nothing
  `;
}
