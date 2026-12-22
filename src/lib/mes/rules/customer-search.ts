/**
 * חיפוש לקוח מהיר במסך פתיחת הזמנה (במקום רשימה ארוכה): לפי שם, ח.פ. או מספר לקוח, תוצאות תוך כדי הקלדה.
 * סדר: שם שמתחיל במה שהוקלד, שם שמכיל אותו, ואז ח.פ. / מספר לקוח. ח.פ. מושווה בספרות בלבד (51-900003-8 = 519000038).
 * לא עושה: לא ניגש למסד — מחפש ברשימת הלקוחות שכבר נטענה.
 */
export type CustomerHit<T> = { card: T; why: "name" | "taxId" | "customerNo" };

type Searchable = { name: string; taxId: string; customerNo: string };

const digits = (s: string) => s.replace(/\D/g, "");

export function findCustomers<T extends Searchable>(cards: T[], query: string, limit = 8): CustomerHit<T>[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const qd = digits(q);
  const scored: { hit: CustomerHit<T>; rank: number }[] = [];
  for (const card of cards) {
    const name = card.name.toLowerCase();
    if (name.startsWith(q)) scored.push({ hit: { card, why: "name" }, rank: 0 });
    else if (name.includes(q)) scored.push({ hit: { card, why: "name" }, rank: 1 });
    else if (qd.length >= 3 && digits(card.taxId).includes(qd)) scored.push({ hit: { card, why: "taxId" }, rank: 2 });
    else if (card.customerNo && card.customerNo.toLowerCase().includes(q)) scored.push({ hit: { card, why: "customerNo" }, rank: 3 });
  }
  return scored
    .sort((a, b) => a.rank - b.rank || a.hit.card.name.localeCompare(b.hit.card.name, "he"))
    .slice(0, limit)
    .map((s) => s.hit);
}

/** שם הטיוטה ברשימה: לקוח · הזמנה · המק״ט / התיאור הראשון */
export function draftTitle(head: { customer: string; orderNo: string }, lines: { itemCode: string; description: string }[]): string {
  const first = lines.find((l) => l.itemCode.trim() || l.description.trim());
  return [head.customer.trim(), head.orderNo.trim(), first ? first.itemCode.trim() || first.description.trim().slice(0, 40) : ""].filter(Boolean).join(" · ") || "טיוטה בלי פרטים";
}
