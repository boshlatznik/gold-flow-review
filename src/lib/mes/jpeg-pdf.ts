/**
 * PDF מתמונות JPEG — עמוד A4 לכל תמונה, בלי ספרייה. משמש לצירוף מכתב הצעת המחיר למייל:
 * המכתב מצויר במסך (html-to-image) ונעטף כאן כ־PDF. רץ גם בדפדפן וגם בשרת (Uint8Array בלבד).
 */

const A4 = { w: 595.28, h: 841.89 };

/** רוחב וגובה מתוך כותרת ה־JPEG (SOF0..SOF15, בלי DHT/JPG/DAC) */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("לא JPEG");
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = bytes[i + 1]!;
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
    }
    i += 2 + len;
  }
  throw new Error("לא נמצאו מידות בתמונה");
}

const enc = new TextEncoder();

/** PDF: כל JPEG בעמוד A4 משלו, ברוחב מלא (ומוקטן אם הוא גבוה מהעמוד). landscape: A4 לרוחב */
export function jpegsToPdf(pages: Uint8Array[], opts: { landscape?: boolean } = {}): Uint8Array {
  if (!pages.length) throw new Error("אין עמודים");
  const sheet = opts.landscape ? { w: A4.h, h: A4.w } : A4;
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (chunk: Uint8Array | string) => {
    const b = typeof chunk === "string" ? enc.encode(chunk) : chunk;
    parts.push(b);
    length += b.length;
  };
  const obj = (n: number, body: (string | Uint8Array)[]) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    for (const b of body) push(b);
    push("\nendobj\n");
  };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  // 1 קטלוג, 2 עמודים; לכל עמוד: עמוד, תוכן, תמונה
  const kids = pages.map((_, i) => 3 + i * 3);
  obj(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  obj(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`]);
  pages.forEach((jpeg, i) => {
    const page = 3 + i * 3;
    const { width, height } = jpegSize(jpeg);
    let w = sheet.w;
    let h = (sheet.w * height) / width;
    if (h > sheet.h) {
      w = (sheet.h * width) / height;
      h = sheet.h;
    }
    const x = (sheet.w - w) / 2;
    const y = sheet.h - h;
    const content = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`;
    obj(page, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${sheet.w} ${sheet.h}] /Resources << /XObject << /Im0 ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R >>`]);
    obj(page + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    obj(page + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      "\nendstream",
    ]);
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** base64 של Uint8Array (בדפדפן ובשרת) */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
