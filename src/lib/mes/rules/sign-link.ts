import { waMobile } from "@/lib/mes/rules/wa-sign";
/** קישור WhatsApp עם טקסט מוכן. מספר ישראלי שנכתב כמו שנכתב בכרטיס הופך לפורמט בינלאומי. בלי מספר תקין: בוחרים נמען ב־WhatsApp */
export function whatsappLink(phone: string, text: string): string {
  // the one Israeli-mobile rule (rules/wa-sign); digits only first, so "054-1234567 (נייד)" still works. 00972… now works too
  const number = waMobile(phone.replace(/\D/g, "")) ?? "";
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

/** מייל מוכן בתוכנת המייל של המשרד, לכתובות התעודות שבכרטיס. בלי כתובות: מייל ריק לבחירת נמען */
export function signLinkMail(to: string[], docNo: string, url: string): string {
  const subject = `אישור קבלת סחורה · תעודה ${docNo} · אות הזהב`;
  const body = `שלום,\n\nלאישור קבלת הסחורה לפי תעודת משלוח ${docNo}, נא לחתום בקישור:\n${url}\n\nהקישור אישי לתעודה הזו ותקף 72 שעות.\n\nאות הזהב`;
  // כתובות מהכרטיס כבר נבדקו בשמירה. כאן רק מוודאים שאין בהן תו ששובר את הקישור
  const list = to.map((a) => a.replace(/[^\w.@+-]/g, "")).filter(Boolean).join(",");
  return `mailto:${list}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
