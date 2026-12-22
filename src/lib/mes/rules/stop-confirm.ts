/**
 * תיאום עם הלקוח לפני משלוח (בעלים 10.11): הודעה בוואטסאפ או במייל עם קישור אישי, ותשובה שנכנסת לתכנון.
 * בלי רשת ובלי מסד: הנוסח, וההשפעה של תשובה על התחנה.
 */
import { clockText } from "./receiving-hours";

export type ConfirmAnswer = "" | "confirm" | "change" | "decline";
export type Confirmation = { answer: ConfirmAnswer; address: string; contact: string; phone: string; fromMinute: number | null; toMinute: number | null; note: string };

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

/** "יום שלישי 12.11" */
export function dayText(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  return `יום ${DAYS[d.getUTCDay()]} ${d.getUTCDate()}.${d.getUTCMonth() + 1}`;
}

export function confirmMessage(input: { label: string; day: string; around: string; url: string }): string {
  const when = input.around ? `${dayText(input.day)}, בסביבות ${input.around}` : dayText(input.day);
  return `שלום, כאן אות הזהב. ההזמנה שלכם (${input.label}) מוכנה, והאספקה מתוכננת ל${when}.\nנא לאשר בקישור את ההגעה, הכתובת, איש הקשר, הטלפון ובין אילו שעות אפשר לקבל:\n${input.url}\nתודה!`;
}

export function confirmMail(to: string[], input: { label: string; day: string; around: string; url: string }): string {
  const list = to.map((a) => a.replace(/[^\w.@+-]/g, "")).filter(Boolean).join(",");
  const subject = `תיאום אספקה · ${input.label} · אות הזהב`;
  return `mailto:${list}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(confirmMessage(input))}`;
}

/** מה תשובה עושה לתחנה: שעות לאותו יום, כתובת חדשה, ואזהרה למשרד. בלי תשובה: האזהרה בלבד */
export function applyConfirmation(c: Confirmation | null, current: { address: string; hours: string }): { address: string; hours: string; warning: string; declined: boolean } {
  if (!c) return { ...current, warning: "", declined: false };
  if (!c.answer) return { ...current, warning: "הלקוח עוד לא אישר", declined: false };
  if (c.answer === "decline") return { ...current, warning: `הלקוח ביקש לא להגיע ביום הזה${c.note ? `: ${c.note}` : ""}`, declined: true };
  const hours = c.fromMinute !== null && c.toMinute !== null && c.fromMinute < c.toMinute ? `${clockText(c.fromMinute)}–${clockText(c.toMinute)}` : current.hours;
  const address = c.address.trim() || current.address;
  const changed = [address !== current.address ? "כתובת" : "", hours !== current.hours ? "שעות" : ""].filter(Boolean);
  const warning = c.answer === "change" ? `הלקוח ביקש שינוי${changed.length ? ` (${changed.join(", ")})` : ""}${c.note ? `: ${c.note}` : ""}` : "";
  return { address, hours, warning, declined: false };
}
