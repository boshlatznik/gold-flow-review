// Fixtures for the setup import wizard (customers, items, dies, open jobs). Generated in memory — no customer data, no binary files.
import { makeXlsx } from "./xlsx-fixture.ts";

/** Windows-1255 bytes of a text: ASCII as is, Hebrew letters U+05D0..U+05EA → 0xE0..0xFA, a few punctuation marks. What an Israeli Excel writes for "CSV (comma delimited)". */
export function encode1255(text: string): ArrayBuffer {
  const bytes: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) bytes.push(c);
    else if (c >= 0x05d0 && c <= 0x05ea) bytes.push(c - 0x05d0 + 0xe0);
    else if (c === 0x05f3) bytes.push(0xd7);
    else if (c === 0x05f4) bytes.push(0xd8);
    else if (c === 0x20aa) bytes.push(0xa4);
    else bytes.push(0x3f);
  }
  return new Uint8Array(bytes).buffer;
}

export const utf8 = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** UTF-16LE with a BOM, "Unicode Text" of Excel */
export function utf16le(text: string): ArrayBuffer {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    out[2 + i * 2] = text.charCodeAt(i) & 0xff;
    out[3 + i * 2] = text.charCodeAt(i) >> 8;
  }
  return out.buffer;
}

export const CUSTOMER_CSV = ["שם לקוח,ח.פ.,עיר", "אקמה בע״מ,514000009,חיפה", "בטא,,עכו"].join("\r\n");

/** a title banner and a blank-ish line above the real header (a report exported from the old system) */
export const BANNER_ROWS: string[][] = [
  ["דוח לקוחות", "", ""],
  ["הופק ב־08/12/2026", "", ""],
  ["", "", ""],
  ["שם לקוח", "ח.פ.", "עיר"],
  ["אקמה בע״מ", "514000009", "חיפה"],
  ["בטא", "", "עכו"],
];

/** a customer name merged over three rows of delivery addresses (Excel "merge & center") */
export const MERGED_ROWS: string[][] = [
  ["שם לקוח", "ח.פ.", "כתובת אספקה"],
  ["אקמה בע״מ", "514000009", "הרצל 1 חיפה"],
  ["", "", "ביאליק 5 עכו"],
  ["", "", "נמל 3 אשדוד"],
  ["בטא", "", "הנשיא 2 נתניה"],
];
export const MERGED_XLSX = (): Buffer => makeXlsx("לקוחות", MERGED_ROWS, ["A2:A4", "B2:B4"]);
export const buf = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
