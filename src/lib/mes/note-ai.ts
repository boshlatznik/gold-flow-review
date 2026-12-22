/**
 * הערות לתחנות מתוך טקסט ההזמנה: מיון לפי תחנה (AI, עם טיוטה לפי מילות מפתח), וכלל "תחנה עם הערה נכנסת לניתוב".
 *
 * לא עושה: לא שומר הערות ולא קובע ניתוב בעצמו — release.ts קורא ל־mergeNotedCenters.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { CENTERS, isCenterId } from "./catalog";

export type StationNote = { centerId: string; text: string };

const FLOW = [
  "prepress",
  "paper",
  "print",
  "uv",
  "foil",
  "lam",
  "die",
  "windows",
  "glue",
  "cut",
  "mount",
  "pack",
  "ship",
  "recv",
];

const CENTER_LIST = CENTERS.map((c) => `${c.id}=${c.name}`).join(", ");

export function mergeNotedCenters(chosen: string[], notes: StationNote[]): string[] {
  const out = [...chosen];
  for (const id of FLOW) {
    if (!notes.some((n) => n.centerId === id) || out.includes(id)) continue;
    const at = FLOW.indexOf(id);
    let insert = out.length;
    for (let i = 0; i < out.length; i++) {
      const pos = FLOW.indexOf(out[i] ?? "");
      if (pos === -1 || pos > at) {
        insert = i;
        break;
      }
    }
    out.splice(insert, 0, id);
  }
  return out;
}

export function notedCenters(notes: StationNote[]): string[] {
  return FLOW.filter((id) => notes.some((n) => n.centerId === id));
}

export function parseStationNotes(raw: unknown): StationNote[] {
  let value = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return [];
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out: StationNote[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const centerId = typeof row.centerId === "string" ? row.centerId : "";
    const text = typeof row.text === "string" ? row.text.trim().slice(0, 400) : "";
    if (!isCenterId(centerId) || !text) continue;
    if (out.some((n) => n.centerId === centerId && n.text === text)) continue;
    out.push({ centerId, text });
  }
  return out.slice(0, 24);
}

export async function sortOrderNotes(raw: string, opts: { preferAi?: boolean } = {}): Promise<StationNote[]> {
  const text = raw.trim().slice(0, 4000);
  if (text.length < 8) return [];
  const base = heuristic(text);
  const apiKey = aiKeyPresent();
  // preferAi: טקסט חופשי (גוף מייל) — xAI ממיין, והמיון המהיר רק כגיבוי
  if ((base.length && !opts.preferAi) || !apiKey) return base;
  try {
    return await askGrok(apiKey, text);
  } catch {
    return base;
  }
}

async function askGrok(apiKey: string, text: string): Promise<StationNote[]> {
  const res = await aiFetch(
    {
      model: "grok-4.5",
      temperature: 0,
      max_tokens: 500,
      messages: [
        {
          role: "system",
          content:
            "You sort Hebrew print-plant order remarks into work instructions. " +
            `Stations: ${CENTER_LIST}. ` +
            "Put each remark on every station it constrains: pack and ship for package marking and pallets, ship for delivery hours and appointments, paper and ship for material standards, prepress for artwork and for printing a code on the box. Skip payment terms, invoicing, greetings, signatures and receipt confirmations. " +
            "Text read from a PDF may have each line's words in reverse order — write every instruction as correct Hebrew. " +
            "A line that only repeats the ordered quantity is not an instruction — omit it. Keep the customer's Hebrew wording. " +
            'Reply with JSON only: {"notes":[{"centerId":"prepress","text":"..."}]}.',
        },
        {
          role: "user",
          content: text,
        },
      ],
    },
    { signal: AbortSignal.timeout(8000) },
  );
  if (!res.ok) return [];
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content ?? "";
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(content.slice(start, end + 1)) as { notes?: unknown };
    return parseStationNotes(parsed.notes);
  } catch {
    return [];
  }
}

/** מיון מיידי בלי קריאה לשרת, כדי לפתוח רק את התחנות שיש להן הוראה. */
export function draftStationNotes(raw: string): StationNote[] {
  return heuristic(raw);
}

/** הוראות שלא שויכו לאף תחנה באופן חד־משמעי: נשארות על העבודה ומסומנות לאישור, לא נזרקות */
export function unassignedInstructions(raw: string): string[] {
  return sortInstructions(raw).unassigned;
}

function heuristic(text: string): StationNote[] {
  return sortInstructions(text).notes;
}

/** כותרת של קבוצת הוראות ("פרטי הדפסה:", "גימור:") — לא הוראה בעצמה */
const HEADING = /^[\u0590-\u05FF"״׳' ]{2,24}:\s*$/;

function sortInstructions(text: string): { notes: StationNote[]; unassigned: string[] } {
  const unassigned: string[] = [];
  let heading = "";
  const chunks = text
    // שתי הוראות שנדבקו לשורה אחת ("... CMYK | מדיה: כרומו ...") — נפרדות בתווית של התחנה
    .replace(/\s*\|\s*(?=(?:מדיה|נייר|הדפסה|למינציה|הצמדה|לכה|פויל|הדבקה)\s*:)/g, "\n")
    .split(/\n+/)
    .flatMap((row) => {
      const flat = row.replace(/[ \t]+/g, " ").trim();
      const parts = flat.split(/(?=(?:\(\d+\)|(?<![:\d])\d{1,2}\)\s|(?<![:\d])\d{1,2}\.\s|(?<![:\d])\d{1,2}\())/);
      return (parts.length > 1 ? parts : [flat]).map((part) =>
        // מספור רשימה בלבד ("1." "(2)"), לא מידה כמו 34.5/34.5
        part.replace(/^\(?\d+\s*[).]?(?![\d./])\s*/, "").replace(/^\d+\(\s*/, "").replace(/^[\s()]+/, "").trim(),
      );
    })
    .filter((part) => part.length > 4);
  const notes: StationNote[] = [];
  for (const line of chunks) {
    if (HEADING.test(line)) {
      heading = line;
      continue;
    }
    // "שם עבודה: מקט X" הוא המק״ט של העבודה, לא הוראה לתחנה
    if (/שם\s*עבודה/.test(line) && /מק["״'׳]?ט/.test(line)) continue;
    // כותרת שנדבקה לשורה ("גימור: למינציה: ...") — יורדת, וההוראה נשארת
    const body = line.replace(/^(?:פרטי\s+הדפסה|גימור|גמר|פרטים)\s*:\s*(?=\S+\s*:)/, "");
    let ids = labeled(body) ?? classify(body);
    // תחת "פרטי הדפסה:" (שורה בלי תווית מוכרת) — להדפסה
    if (!ids.length && /הדפס/.test(heading) && !/(?:ללא|בלי)\s+הדפס/.test(body)) ids = ["print"];
    if (!ids.length) {
      if (line.length > 6 || /\d/.test(line)) unassigned.push(line.slice(0, 400));
      continue;
    }
    for (const centerId of ids) notes.push({ centerId, text: body.slice(0, 400) });
  }
  return { notes: parseStationNotes(notes), unassigned: [...new Set(unassigned)] };
}

/**
 * שורה שמתחילה בתווית ("מדיה:", "למינציה:", "הצמדה:") שייכת לתחנה של התווית בלבד:
 * "הצמדה: קרטון איפלוט" היא הוראת הצמדה, לא הוראת נייר.
 */
const LABELS: [RegExp, string][] = [
  [/^(?:מדיה|נייר|חומר|מצע|קרטון)$/, "paper"],
  [/^הדפסה$/, "print"],
  [/^למינציה$/, "lam"],
  [/^הצמדה$/, "mount"],
  [/^(?:לכה|UV)$/i, "uv"],
  [/^פויל$/, "foil"],
  [/^(?:הדבקה|הדבקות)$/, "glue"],
  [/^(?:שטנץ|שטאנץ|ריצת שטנץ|מבלט)$/, "die"],
  [/^(?:אריזה|אספקה)$/, "pack"],
];

function labeled(line: string): string[] | null {
  const label = line.match(/^([^:|]{2,20}):/)?.[1]?.trim();
  if (!label) return null;
  const hit = LABELS.find(([re]) => re.test(label));
  return hit ? [hit[1]] : null;
}

function classify(line: string): string[] {
  if (/הזמנו|כמות מוזמנת/.test(line) && !/ארוז|אריז|גרפי|אספק|משלוח|משטח/.test(line)) return [];
  const ids: string[] = [];
  const add = (id: string, when: boolean) => {
    if (when && !ids.includes(id)) ids.push(id);
  };
  add("prepress", /אישור גרפי|גרפי|קדם דפוס|עימוד|לוחות|להדפיס מק|על תחתית|ליד העין/.test(line));
  add(
    "pack",
    /ארוז|אריז|חבילה|שרינק|על גבי כל|משטח|מוצרים המסופקים|מסופק\s|פרוס|שטוח|קיפול|הקמה|packing list|per pallet/i.test(line) ||
      (/מק["״']?ט/.test(line) && !/להדפיס|תחתית|עין|בעטיפה|בתעוד/.test(line)),
  );
  add(
    "ship",
    /אספק|לספק|תסופק|משלוח|דנלוג|לדנלוג|שליח|משטח|לתאם|בתיאום|מחסנ|קבלת סחורה|הזמנת רכש|צ['׳]ק|ציוד מגן|אפוד|נעלי בטיחות|לא יתקבל|לשנות מחיר|מסופקים|על גבי כל|COA|COT|COC|MSDS|shipping method|do not ship|goods are ready/i.test(line),
  );
  add("foil", /פויל|הטבע/.test(line));
  add("die", /שטאנץ|שטנץ|ביג|מבלט|פורמט/.test(line));
  add("glue", /הדבק/.test(line));
  // "מט פוליפרופילן ציפוי" = למינציה (BOPP); "ציפוי" עם UV / לכה הוא של ה־UV
  add("lam", /למינצ|פוליפרופ|BOPP/i.test(line) || (/ציפוי/.test(line) && !/לכה|\bUV\b|יו\.?\s?וי/i.test(line)));
  add("uv", /לכה|\bUV\b|יו\.?\s?וי/.test(line));
  add("windows", /חלון/.test(line));
  add("cut", /חיתוך|גיליוטינ/.test(line));
  // "ללא הדפסה" אינו הוראה להדפסה
  add("print", /הדפס|פנטון|פרוצס/.test(line.replace(/(?:ללא|בלי)\s+הדפס\S*/g, "")));
  add("mount", /הצמד/.test(line));
  add("paper", /נייר|בריסטול|גרם|גר['׳]|כרומו|איפלוט|מדיה|חומרי הגלם|תקנים הישראליים/.test(line) && !/הצמד/.test(line));
  return ids;
}
