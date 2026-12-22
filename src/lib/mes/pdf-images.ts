/**
 * תמונות העמוד מתוך PDF סרוק — בכל קידוד (JPEG, CCITT/JBIG2 של סורקים, Flate). pdf.js (unpdf) מפענח לפיקסלים,
 * וכאן מקודדים ל־PNG כדי לשלוח לקורא ה־AI. עמוד "סרוק" = יש בו תמונה גדולה (כמעט כל העמוד).
 *
 * לא עושה: לא קורא טקסט ולא שולח לשום מקום.
 */
import { deflateSync } from "node:zlib";

/** מתחת לזה זו תמונה קטנה (לוגו, חתימה), לא סריקה של עמוד */
const MIN_SCAN_PIXELS = 400_000;
/** הצלע הארוכה אחרי הקטנה: מספיק לקריאת מק״טים, קטן מספיק לבקשה */
const MAX_SIDE = 2200;
const MAX_PAGES = 3;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** PNG מפיקסלים (אפור / RGB / RGBA) */
export function encodePng(data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 1 | 3 | 4): Buffer {
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

/** הקטנה בממוצע של בלוקים (שומרת קווים דקים של טקסט טוב יותר מדילוג) */
function shrink(img: { data: Uint8ClampedArray; width: number; height: number; channels: 1 | 3 | 4 }) {
  const k = Math.ceil(Math.max(img.width, img.height) / MAX_SIDE);
  if (k <= 1) return img;
  const w = Math.floor(img.width / k);
  const h = Math.floor(img.height / k);
  const c = img.channels;
  const out = new Uint8ClampedArray(w * h * c);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let ch = 0; ch < c; ch++) {
        let sum = 0;
        for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) sum += img.data[((y * k + dy) * img.width + (x * k + dx)) * c + ch]!;
        out[(y * w + x) * c + ch] = sum / (k * k);
      }
    }
  }
  return { data: out, width: w, height: h, channels: c };
}

/** תמונות העמודים הסרוקים כ־PNG (עד 3 עמודים). ריק — לא סרוק (או שלא ניתן לפענח) */
export async function pdfScanImages(bytes: Uint8Array): Promise<Buffer[]> {
  const { getDocumentProxy, extractImages } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const pages: Buffer[] = [];
  for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
    const images = await extractImages(pdf, n).catch(() => []);
    const page = images.filter((i) => i.width * i.height >= MIN_SCAN_PIXELS).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (!page) continue;
    const small = shrink(page);
    pages.push(encodePng(small.data, small.width, small.height, small.channels));
  }
  return pages;
}
