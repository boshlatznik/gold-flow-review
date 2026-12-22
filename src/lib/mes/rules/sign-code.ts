/**
 * הקוד האקראי של תעודת משלוח: 12 תווים, בלי תווים שמתבלבלים (I, O, 0, 1). אי אפשר לנחש אותו כמו מספר תעודה.
 * ה־QR בתחתית התעודה מכיל כתובת עם הקוד. מי שסורק בלי להיות מחובר רואה דף כללי בלבד (routes/n.$code.tsx).
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SIGN_ORIGIN = "https://gold-mes.vercel.app";
const CODE = /^[A-HJ-NP-Z2-9]{12}$/;

export function newSignCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let code = "";
  for (const b of bytes) code += ALPHABET[b % ALPHABET.length];
  return code;
}

export function signUrl(code: string): string {
  return `${SIGN_ORIGIN}/n/${code}`;
}

/** הקוד מתוך מה שנסרק או הוקלד: הכתובת שעל התעודה, או הקוד לבדו. כל דבר אחר: "" */
export function readSignCode(text: string): string {
  const t = text.trim();
  const bare = t.startsWith(`${SIGN_ORIGIN}/n/`) ? t.slice(SIGN_ORIGIN.length + 3) : t;
  const code = bare.toUpperCase();
  return CODE.test(code) ? code : "";
}
