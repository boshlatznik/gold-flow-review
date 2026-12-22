/**
 * אישור הזמנה ותעודה: לאיזו מדפסת, ואיזה מקום אספקה (בעלים 1.11.2026).
 */

/**
 * "ברירת המחדל משרד איש ה־IT לשעבר ... אם יש משרד אחרת היא שנייה". אחר כך הראשונה שזמינה. אין — "".
 * אפשר לבחור אחרת לאותה הדפסה; בפעם הבאה שוב משרד איש ה־IT לשעבר.
 */
export function orderPrinter(printers: { id: string; name: string; location?: string; ready: boolean }[]): string {
  const ready = printers.filter((p) => p.ready);
  const where = (p: { name: string; location?: string }) => `${p.name} ${p.location ?? ""}`;
  return (ready.find((p) => /משרד איש ה־IT לשעבר/.test(where(p))) ?? ready.find((p) => /משרד/.test(where(p))) ?? ready[0])?.id ?? "";
}

export type CardSite = { label: string; address: string; contact: string; phone: string; hours: string; needsCoord: boolean };

/** שדות האספקה בהזמנה ממקום בכרטיס הלקוח */
export function deliveryFromSite(site: CardSite): { deliverTo: string; deliverAddress: string; deliverContact: string; deliverPhone: string; shipHours: string; shipCoordinate: string } {
  return { deliverTo: site.label, deliverAddress: site.address, deliverContact: site.contact, deliverPhone: site.phone, shipHours: site.hours, shipCoordinate: site.needsCoord ? "כן" : "" };
}

/**
 * מקום אספקה חדש שהוקלד בטופס ההזמנה (הבעלים 13.12: "ניתן רק לבחור מהרשימה - נדרשת אפשרות להכנסת מקום חדש") ונשמר בכרטיס הלקוח.
 * הכתובת עם העיר (כשהעיר עוד לא בה); בלי כתובת, או באיסוף עצמי, אין מה לשמור.
 */
export function shipPlaceToSave(spec: { shipAddress?: string; shipToCity?: string; shipToName?: string; shipToContact?: string; shipToPhone?: string; shipHours?: string; deliveryMethod?: string }): { label: string; address: string; contactName: string; contactPhone: string; hours: string } | null {
  if (String(spec.deliveryMethod ?? "").trim().toLowerCase() === "pickup") return null;
  const street = String(spec.shipAddress ?? "").trim();
  if (!street) return null;
  const city = String(spec.shipToCity ?? "").trim();
  const address = city && !street.includes(city) ? `${street}, ${city}` : street;
  return {
    label: String(spec.shipToName ?? "").trim(),
    address,
    contactName: String(spec.shipToContact ?? "").trim(),
    contactPhone: String(spec.shipToPhone ?? "").trim(),
    hours: String(spec.shipHours ?? "").trim(),
  };
}

/** שדות האספקה שבטופס כבר מתאימים למקום מהכרטיס (אותה כתובת): אין מה לשמור */
export function siteMatchesHead(sites: CardSite[], head: { deliverAddress: string }): boolean {
  const address = norm(head.deliverAddress);
  return !!address && sites.some((site) => norm(site.address) === address);
}

/** מה שהטופס ממלא לבד: לא הופך טופס ריק לטיוטה */
const AUTO_HEAD = new Set(["openedOn", "dueDate"]);

/**
 * בעלים 3.11: "כל הזמנה שהוקלדה ובתהליך פתיחה תשמר כטיוטה". הוקלד: שדה בראש שהשתנה מהטופס הריק, שורה עם פריט, ברקוד, תיאור, כמות, מחיר או פרטים, או הערה לתחנה.
 */
export function orderDraftHasContent(
  head: object,
  blank: object,
  lines: { itemCode?: string; barcode?: string; description?: string; qty?: string; unitPrice?: string; details?: string }[],
  stationNote: Record<string, string>,
): boolean {
  const before = blank as Record<string, unknown>;
  if (Object.entries(head).some(([key, value]) => !AUTO_HEAD.has(key) && value !== before[key])) return true;
  if (lines.some((l) => [l.itemCode, l.barcode, l.description, l.qty, l.unitPrice, l.details].some((v) => String(v ?? "").trim()))) return true;
  return Object.values(stationNote).some((note) => String(note ?? "").trim());
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9א-ת]+/g, " ").trim();

/**
 * "בכרטיס הלקוח יש כמה — בחירה מרשימה. אם מזוהה אחד המקומות מההזמנה הוא נבחר אוטומטית".
 * מזהים לפי השם או הכתובת של המקום בתוך מה שכתוב בהזמנה. שני מקומות מתאימים: לא מנחשים.
 * בלי כלום בהזמנה ובלי בחירה: רק אם יש מקום אחד בכרטיס.
 */
export function siteForOrder(sites: CardSite[] | null | undefined, said: { name?: string; address?: string; city?: string }): CardSite | null {
  const list = sites ?? [];
  if (!list.length) return null;
  const text = ` ${norm([said.name, said.address, said.city].filter(Boolean).join(" "))} `;
  if (!text.trim()) return list.length === 1 ? list[0]! : null;
  const inText = (value: string) => {
    const v = norm(value);
    return v.length >= 3 && text.includes(` ${v} `);
  };
  const hits = list.filter((s) => inText(s.label) || inText(s.address));
  return hits.length === 1 ? hits[0]! : null;
}
