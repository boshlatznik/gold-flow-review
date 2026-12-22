/**
 * אותו מספר הזמנה בכתיבים שונים (תוכנית הקליטה T1, 22.11.2026): הלקוח כותב "0154333", "PO-154333" או "73/051340", ובמערכת נשמר
 * "154333" או "051340". ההשוואה של duplicates.ts (normOrderNo) שמרה אפסים מובילים וקידומות, ולכן הזמנה שכבר נפתחה לא נמצאה.
 *
 * orderNoVariants — כל הכתיבים של מספר אחד, כאסימונים שלמים:
 *   • בלי רווחים, מקפים ונקודות ("PO-7001" → "po7001").
 *   • בלי קידומת אותיות PO / SO ("po262710" → "262710").
 *   • בלי אפסים מובילים ("0154333" → "154333").
 *   • בלי קידומת סדרה של שתי ספרות ומפריד: "73/051340", "13/019790", "26-00119" → גם "051340" / "51340" (וגם המספר הדבוק "73051340").
 *   • בלי סיומת מהדורה של ספרה אחת אחרי מקף: "5383-3" → "5383".
 * sameOrderNo — "exact" כשיש כתיב משותף. תמיד אסימון שלם: 153275 אינו 5327, ו־1933 אינו 19330.
 *   "loose" — רק למקרה אחד: הזנב של הסדרה (5 ספרות ומעלה אחרי המפריד) הוא הסוף של המספר האחר, ומה שלפניו הוא תחילת קידומת הסדרה
 *   ("7051340" מול "73/051340": זנב 051340, והראש "7" הוא תחילת "73"). זו התאמה חלשה: היא לא מספיקה לבדה לשום דבר.
 *
 * טהור: לא ניגש למסד.
 */
const SERIES = /^(\d{2})\s*[/\\-]\s*(\d{4,})$/;

const clean = (v: string) => String(v ?? "").toLowerCase().replace(/[^a-z0-9א-ת/\\-]/g, "");
const alnum = (v: string) => v.replace(/[^a-z0-9א-ת]/g, "");
const noZeros = (v: string) => v.replace(/^0+(?=\d)/, "");

export function orderNoVariants(no: string | null | undefined): string[] {
  let s = clean(String(no ?? "").trim());
  if (!alnum(s)) return [];
  const out = new Set<string>();
  const add = (v: string) => {
    const k = alnum(v);
    if (k.length < 3) return;
    out.add(k);
    out.add(noZeros(k));
    const bare = k.replace(/^(?:po|so)(?=\d)/, "");
    if (bare.length >= 3) {
      out.add(bare);
      out.add(noZeros(bare));
    }
  };
  add(s);
  // סיומת מהדורה: ספרה אחת אחרי מקף, אחרי מספר של 4 ספרות ומעלה
  const rev = /^(.*\d{4,})-\d$/.exec(s);
  if (rev) {
    s = rev[1]!;
    add(s);
  }
  const series = SERIES.exec(s.replace(/^(?:po|so)-?/, ""));
  if (series) add(series[2]!);
  return [...out].filter((v) => v.length >= 3);
}

/** הזנב של מספר עם קידומת סדרה, והקידומת: "73/051340" → { head: "73", tail: "051340" } */
function seriesOf(no: string): { head: string; tail: string } | null {
  const m = SERIES.exec(clean(no).replace(/^(?:po|so)-?/, "").replace(/-\d$/, ""));
  return m && m[2]!.length >= 5 ? { head: m[1]!, tail: m[2]! } : null;
}

function looseOneWay(series: string, plain: string): boolean {
  const s = seriesOf(series);
  const p = alnum(clean(plain));
  if (!s || !/^\d+$/.test(p) || !p.endsWith(s.tail)) return false;
  const head = p.slice(0, p.length - s.tail.length);
  return head.length > 0 && s.head.startsWith(head);
}

export function sameOrderNo(a: string | null | undefined, b: string | null | undefined): "exact" | "loose" | "" {
  const x = orderNoVariants(a);
  const y = new Set(orderNoVariants(b));
  if (!x.length || !y.size) return "";
  if (x.some((v) => y.has(v))) return "exact";
  return looseOneWay(String(a ?? ""), String(b ?? "")) || looseOneWay(String(b ?? ""), String(a ?? "")) ? "loose" : "";
}
