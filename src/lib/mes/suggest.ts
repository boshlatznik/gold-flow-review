/** השלמה בזמן הקלדה. דירוג 0 הוא רשומה שכבר קיימת במפעל, דירוג גבוה יותר הוא הצעה מהמשק. */
import { GLUE_TYPES, PAPERS, ZONES } from "@/lib/mes/quote";

import type { SuggestOption } from "./suggest-filter";
export { filterSuggestions, type SuggestOption } from "./suggest-filter";

export function asOptions(values: readonly string[], group: string, rank = 1): SuggestOption[] {
  const seen = new Set<string>();
  const out: SuggestOption[] = [];
  for (const value of values) {
    const text = value.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push({ value: text, group, rank });
  }
  return out;
}

/** Well-known Israeli companies. City is filled only when the form city is still empty. */
export const KNOWN_COMPANIES: { name: string; city: string }[] = [
  { name: "שטראוס", city: "פתח תקווה" },
  { name: "אסם", city: "שוהם" },
  { name: "תנובה", city: "רמת השרון" },
  { name: "עלית", city: "נצרת" },
  { name: "שטראוס גלידות", city: "עכו" },
  { name: "קוקה-קולה ישראל", city: "בני ברק" },
  { name: "טמפו משקאות", city: "נתניה" },
  { name: "יפאורה-תבורי", city: "רחובות" },
  { name: "סודהסטרים", city: "כפר סבא" },
  { name: "לקוח ו", city: "תל אביב" },
  { name: "יוניליוור ישראל", city: "לוד" },
  { name: "מאפיות אנג׳ל", city: "לוד" },
  { name: "סופר-פארם", city: "הרצליה" },
  { name: "שופרסל", city: "ראשון לציון" },
  { name: "רמי לוי", city: "מודיעין" },
  { name: "ויקטורי", city: "ראשון לציון" },
  { name: "יוחננוף", city: "רחובות" },
  { name: "אושר עד", city: "באר שבע" },
  { name: "יינות ביתן", city: "רחובות" },
  { name: "טבע", city: "פתח תקווה" },
  { name: "סנו", city: "הוד השרון" },
  { name: "ד״ר לקוח כח", city: "בני ברק" },
  { name: "נילית", city: "מגדל העמק" },
  { name: "כתר", city: "כרמיאל" },
  { name: "דלתא", city: "כרמיאל" },
  { name: "לקוח כה", city: "עכו" },
  { name: "נטפים", city: "תל אביב" },
  { name: "אינטל ישראל", city: "חיפה" },
  { name: "אינטל קריית גת", city: "קריית גת" },
  { name: "טאואר", city: "מגדל העמק" },
  { name: "אמדוקס", city: "רעננה" },
  { name: "צ׳ק פוינט", city: "תל אביב" },
  { name: "וויקס", city: "תל אביב" },
  { name: "מאנדיי", city: "תל אביב" },
  { name: "נייס", city: "רעננה" },
  { name: "מובילאיי", city: "ירושלים" },
  { name: "סולאראדג׳", city: "הרצליה" },
  { name: "אורמת", city: "יבנה" },
  { name: "אל על", city: "לוד" },
  { name: "התעשייה האווירית", city: "לוד" },
  { name: "אלביט מערכות", city: "חיפה" },
  { name: "רפאל", city: "חיפה" },
  { name: "בנק הפועלים", city: "תל אביב" },
  { name: "בנק לאומי", city: "תל אביב" },
  { name: "בנק דיסקונט", city: "תל אביב" },
  { name: "מזרחי טפחות", city: "רמת גן" },
  { name: "כלל ביטוח", city: "תל אביב" },
  { name: "הראל", city: "רמת גן" },
  { name: "מגדל", city: "פתח תקווה" },
  { name: "הפניקס", city: "גבעתיים" },
  { name: "בזק", city: "חולון" },
  { name: "סלקום", city: "נתניה" },
  { name: "פרטנר", city: "ראשון לציון" },
  { name: "פלאפון", city: "פתח תקווה" },
  { name: "HOT", city: "ירושלים" },
  { name: "yes", city: "כפר סבא" },
  { name: "חברת החשמל", city: "חיפה" },
  { name: "מקורות", city: "תל אביב" },
  { name: "דואר ישראל", city: "מודיעין" },
  { name: "רכבת ישראל", city: "לוד" },
  { name: "אגד", city: "חולון" },
  { name: "דן", city: "תל אביב" },
  { name: "אסותא", city: "תל אביב" },
  { name: "כללית", city: "תל אביב" },
  { name: "מכבי שירותי בריאות", city: "תל אביב" },
  { name: "אלקטרה", city: "רמת גן" },
  { name: "אשטרום", city: "פתח תקווה" },
  { name: "עזריאלי", city: "תל אביב" },
  { name: "פוקס", city: "לוד" },
  { name: "גולף", city: "כפר סבא" },
  { name: "איקאה ישראל", city: "נתניה" },
  { name: "מקס סטוק", city: "טירת כרמל" },
  { name: "נשר", city: "רמלה" },
  { name: "ישרוטל", city: "אילת" },
  { name: "פתאל", city: "תל אביב" },
  { name: "כי״ל", city: "תל אביב" },
];

export function customerOptions(
  existing: { id: string; name: string; city?: string; customerNo?: string }[],
): SuggestOption[] {
  const ours: SuggestOption[] = existing
    .filter((row) => row.name.trim())
    .map((row) => ({
      value: row.name.trim(),
      hint: [row.customerNo, row.city].filter(Boolean).join(" · "),
      group: "לקוחות שמורים",
      rank: 0,
      id: row.id,
      extra: row.city ?? "",
    }));
  const known: SuggestOption[] = KNOWN_COMPANIES.map((row) => ({
    value: row.name,
    hint: row.city || "חברה במשק",
    group: "חברות במשק",
    rank: 1,
    extra: row.city,
  }));
  return [...ours, ...known];
}

export function fieldOptions(
  existing: { id: string; name: string; value: string }[],
  group: string,
): SuggestOption[] {
  return existing
    .filter((row) => row.value.trim())
    .map((row) => ({
      value: row.value.trim(),
      hint: row.name,
      group,
      rank: 0,
      id: row.id,
    }));
}

export const CITIES = [...new Set(ZONES.flatMap((zone) => [...zone.places]))];

export const MATERIALS = [
  ...PAPERS.map((paper) => paper.name),
  "בריסטול",
  "בריסטול דו״צ",
  "כרומו",
  "GC1",
  "GC2",
  "SBS",
  "קרטון גלי לבן",
  "מדבקה PP",
  "מדבקה נייר",
];

export const GLUES = [...GLUE_TYPES.map((row) => row.name), "שני כנפונים", "הדבקת שפה", "בלי הדבקה"];

export const PACKS = ["עד 25 בחבילה", "שרינק", "ארגז", "שקית", "משטח", "צרור", "מעורב"];

export const GSMS = ["230", "250", "270", "300", "320", "350", "400"];

export const PANTONES = ["ללא", "Pantone 185 C", "Pantone 186 C", "Pantone 286 C", "Pantone Black C", "כסף", "זהב"];

export const COLOR_COUNTS = ["0", "1", "2", "4", "5", "6"];

export const SHEET_SIZES = ["720×1020", "700×1000", "640×900", "520×720"];

export const UPS = ["1", "2", "4", "6", "8"];

export const WASTE = ["3", "5", "8", "10"];

export const RATES = ["2000", "3000", "4000", "5000", "8000"];

export const MACHINES = [
  "היידלברג",
  "היידלברג CX 102",
  "היידלברג XL 106",
  "קומורי",
  "מנרולנד",
  "בובסט",
  "שטאנץ בובסט",
  "מדביקה ישרה",
  "מדביקה 4 פינות",
  "מדביקה 6 פינות",
  "למינציה",
  "פויל",
  "UV",
  "חלונות",
];

export const SHIP_NOTES = ["דחוף", "לפני 12:00", "טלפון לפני הגעה", "לפרוק במחסן", "להשאיר במשרד"];

export function traitSuggestions(label: string, key: string): SuggestOption[] {
  if (key === "gsm" || label.includes("משקל")) return asOptions(GSMS, "משקלים נפוצים", 0);
  if (label.includes("פנטון")) return asOptions(PANTONES, "פנטונים נפוצים", 0);
  if (label.includes("צבעי פנים") || label.includes("צבעי גב")) return asOptions(COLOR_COUNTS, "צבעים", 0);
  if (label.includes("חלון")) return asOptions(["PET שקוף", "PVC", "מחורר", "אין"], "סוגי חלון", 0);
  if (label.includes("מידה")) return asOptions(SHEET_SIZES, "מידות גיליון", 0);
  if (label.includes("מהדורה")) return asOptions(["מהדורה א׳", "מהדורה ב׳", "עבודה חוזרת"], "מהדורות", 0);
  if (label.includes("יח׳ בצרור") || label.includes("צרורות")) return asOptions(["10", "12", "25", "50"], "כמויות אריזה", 0);
  return [];
}
