/** שם, ח.פ. וכתובת רשמיים מרשם החברות. תיאור המוצר לא נוגעים בו. */
import type { PulledOrder } from "@/lib/mes/po-read";

const RESOURCE = "f004176c-b85f-4542-8901-7b3176f9a054";
/** מאגר השותפויות של רשם החברות (מספר שותפות מתחיל ב־55). חברות בע״מ לא שם, שותפויות לא במאגר החברות */
const PARTNERSHIPS = "139aa193-fabb-4f6b-a71b-0bb40fd73eb2";
const OURS = /אות\s*הזהב|הזהב\s*תעשי|gold[\s-]*letter/i;
/** אנחנו (אות הזהב) — לא לקוח: בשם או בח.פ. 519000038 */
export function isOurCompany(name: string, taxId = ""): boolean {
  return OURS.test(name) || taxId.replace(/\D/g, "") === "519000038";
}

type Row = {
  "מספר חברה"?: number;
  "שם חברה"?: string;
  "שם באנגלית"?: string;
  "סטטוס חברה"?: string;
  "שם עיר"?: string;
  "שם רחוב"?: string;
  "מספר בית"?: string;
  "ת.ד."?: string;
};

export type RegistryCard = { name: string; taxId: string; address: string; city: string };

function tidyName(value: string): string {
  return value.replace(/~/g, '"').replace(/בע\s*,\s*מ/g, 'בע"מ').replace(/\s+/g, " ").trim();
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/בע["״'~]?מ|בערבון מוגבל|limited|ltd|inc|llc/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2 && !/^(של|the|and|co)$/.test(token));
}

function score(query: string, row: Row): number {
  const wanted = tokens(query);
  if (!wanted.length) return 0;
  const hebrew = tokens(row["שם חברה"] ?? "");
  const english = tokens(row["שם באנגלית"] ?? "");
  const hit = (pool: string[]) => wanted.filter((token) => pool.includes(token)).length / wanted.length;
  return Math.max(hit(hebrew), hit(english));
}

function card(row: Row): RegistryCard | null {
  const taxId = String(row["מספר חברה"] ?? "").replace(/\D/g, "");
  if (taxId.length !== 9) return null;
  const name = tidyName(row["שם חברה"] ?? "");
  if (!name || OURS.test(`${name} ${row["שם באנגלית"] ?? ""}`)) return null;
  const street = [row["שם רחוב"], row["מספר בית"]].map((part) => String(part ?? "").trim()).filter(Boolean).join(" ");
  const box = String(row["ת.ד."] ?? "").trim();
  return {
    name,
    taxId,
    address: [street, box ? `ת.ד. ${box}` : ""].filter(Boolean).join(", "),
    city: String(row["שם עיר"] ?? "").trim(),
  };
}

async function search(params: Record<string, string>, resource = RESOURCE): Promise<Row[]> {
  const url = new URL("https://data.gov.il/api/3/action/datastore_search");
  url.searchParams.set("resource_id", resource);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return [];
  const body = (await response.json()) as { success?: boolean; result?: { records?: Row[] } };
  return body.success ? body.result?.records ?? [] : [];
}

/** שותפות: מספר שמתחיל ב־55 */
export function isPartnership(taxId: string): boolean {
  return /^55\d{7}$/.test(taxId.replace(/\D/g, ""));
}

/** שורה ממאגר השותפויות, באותה צורה כמו שורת חברה */
function partnershipRow(row: Record<string, unknown>): Row {
  return {
    "מספר חברה": Number(row["מספר שותפות"]),
    "שם חברה": String(row["שם שותפות"] ?? ""),
    "שם באנגלית": String(row["שם באנגלית"] ?? ""),
    "סטטוס חברה": String(row["סטטוס תאגיד"] ?? ""),
    "שם עיר": String(row["ישוב"] ?? ""),
    "שם רחוב": String(row["רחוב"] ?? ""),
    "מספר בית": String(row["מספר בית"] ?? ""),
    "ת.ד.": String(row["ת.ד"] ?? ""),
  };
}

async function byNumber(taxId: string): Promise<RegistryCard | null> {
  const number = Number(taxId.replace(/\D/g, ""));
  if (isPartnership(taxId)) {
    const rows = (await search({ filters: JSON.stringify({ "מספר שותפות": number }), limit: "1" }, PARTNERSHIPS)) as unknown as Record<string, unknown>[];
    if (rows[0]) return card(partnershipRow(rows[0]));
  }
  const rows = await search({ filters: JSON.stringify({ "מספר חברה": number }), limit: "1" });
  return rows[0] ? card(rows[0]) : null;
}

async function byName(name: string): Promise<RegistryCard | null> {
  const query = name.replace(/\s*(בע["״']?מ|בערבון מוגבל|ltd\.?|limited).*$/i, "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (query.length < 3 || OURS.test(query)) return null;
  const generic = /^(electronics|technologies|industries|printers|advanced|תעשיות|מוצרים|חברה|חד|פעמיים)$/;
  const distinctive = tokens(query).filter((token) => token.length >= 4 && !generic.test(token));
  const tries = [query, distinctive[0] ?? ""].filter((item, index, all) => item && all.indexOf(item) === index);
  const rows: Row[] = [];
  for (const term of tries) {
    rows.push(...(await search({ q: term, limit: "8" })));
    const hit = pick(query, rows);
    if (hit) return hit;
  }
  return null;
}

function pick(query: string, rows: Row[]): RegistryCard | null {
  const ranked = rows
    .map((row) => ({ row, score: score(query, row), active: /פעילה/.test(row["סטטוס חברה"] ?? "") }))
    .filter((item) => item.score >= 0.66 && !OURS.test(`${item.row["שם חברה"] ?? ""} ${item.row["שם באנגלית"] ?? ""}`))
    .sort((a, b) => b.score - a.score || Number(b.active) - Number(a.active));
  const best = ranked[0];
  const next = ranked[1];
  if (!best) return null;
  const wanted = tokens(query);
  if (wanted.length < 2 && !(best.score === 1 && best.active && (wanted[0]?.length ?? 0) >= 6)) return null;
  if (next && next.score >= best.score - 0.05 && next.active === best.active && next.row["מספר חברה"] !== best.row["מספר חברה"]) return null;
  return card(best.row);
}

export async function completeParty(pulled: PulledOrder): Promise<PulledOrder> {
  if (!pulled.taxId.trim() && (!pulled.customer.trim() || OURS.test(pulled.customer))) return pulled;
  try {
    // יש ח.פ. במסמך: מזהים רק לפיו. חיפוש לפי שם עלול להחזיר חברה אחרת עם אותו מותג (לקוח י ≠ לקוח י טכנולוגיות)
    const taxId = pulled.taxId.replace(/\D/g, "");
    const hit = taxId ? await byNumber(taxId) : await byName(pulled.customer);
    if (!hit) {
      return taxId ? { ...pulled, registryNote: `ח.פ. ${taxId} לא נמצא ברשם החברות והשותפויות. השם נשאר כמו במסמך — בדקו אותו` } : pulled;
    }
    const place = [hit.address, hit.city].filter(Boolean).join(", ");
    return {
      ...pulled,
      customer: hit.name,
      taxId: hit.taxId,
      address: hit.address || pulled.address,
      city: hit.city || pulled.city,
      registryNote: `לפי רשם החברות: ${hit.name} · ח.פ. ${hit.taxId}${place ? ` · ${place}` : ""}`,
    };
  } catch {
    return pulled;
  }
}

/** רשומה מהרשם לקליטת לקוח: עם הסטטוס ("פעילה", "מחוקה"…) */
export type RegistryHit = RegistryCard & { status: string; active: boolean };

function hit(row: Row): RegistryHit | null {
  const c = card(row);
  const status = String(row["סטטוס חברה"] ?? "").trim();
  return c ? { ...c, status, active: /פעילה/.test(status) } : null;
}

/**
 * חיפוש ברשם החברות והשותפויות לקליטת לקוח: לפי מספר (ח.פ. / שותפות) — הרשומה; לפי שם — עד 6 המתאימות ביותר
 * (חברות ושותפויות), פעילות קודם. בלי רשת / שגיאה — רשימה ריקה (ממלאים ידנית).
 */
export async function registrySearch(q: string): Promise<RegistryHit[]> {
  const query = q.trim();
  try {
    const compact = query.replace(/[\s-]/g, "");
    if (/^\d{8,9}$/.test(compact)) {
      const number = Number(compact);
      const rows = isPartnership(compact)
        ? ((await search({ filters: JSON.stringify({ "מספר שותפות": number }), limit: "1" }, PARTNERSHIPS)) as unknown as Record<string, unknown>[]).map(partnershipRow)
        : await search({ filters: JSON.stringify({ "מספר חברה": number }), limit: "1" });
      const one = rows[0] ? hit(rows[0]) : null;
      return one ? [one] : [];
    }
    const name = query.replace(/\s*(בע["״']?מ|בערבון מוגבל|ltd\.?|limited).*$/i, "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (name.length < 2 || OURS.test(name)) return [];
    const [companies, partnerships] = await Promise.all([
      search({ q: name, limit: "12" }),
      search({ q: name, limit: "6" }, PARTNERSHIPS).then((rows) => (rows as unknown as Record<string, unknown>[]).map(partnershipRow)),
    ]);
    const seen = new Set<string>();
    const out: RegistryHit[] = [];
    const ranked = [...companies, ...partnerships]
      .map((row) => ({ row, score: score(name, row), active: /פעילה/.test(row["סטטוס חברה"] ?? "") }))
      .filter((item) => item.score > 0 && !OURS.test(item.row["שם חברה"] ?? ""))
      .sort((a, b) => b.score - a.score || Number(b.active) - Number(a.active));
    for (const item of ranked) {
      const one = hit(item.row);
      if (!one || seen.has(one.taxId)) continue;
      seen.add(one.taxId);
      out.push(one);
      if (out.length === 6) break;
    }
    return out;
  } catch {
    return [];
  }
}
