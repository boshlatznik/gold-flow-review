// The WhatsApp linking QR, drawn on this computer (the owner 2.12, lesson 4 of §11: the code must show even when the site cannot be reached).
// A module hands the core the text to scan; the core turns it into the code's squares here and writes ONE line on stdout for the host:
//   {"t":"qr","module":"whatsapp","size":N,"rows":["0101…", …]}   or   {"t":"qr","module":"whatsapp","rows":null} once linked
// The host keeps the last one in memory and gives it only to the status window over the local pipe (Administrators and the service).
// The text and the squares are never logged and never sent to the site: whoever has them can link a phone.
import qrcode from "qrcode/lib/core/qrcode.js";

/** the code's squares as rows of "0"/"1" (1 = dark), error correction M; null for no text */
export function qrRows(text) {
  if (typeof text !== "string" || !text) return null;
  const m = qrcode.create(text, { errorCorrectionLevel: "M" }).modules;
  const rows = [];
  for (let y = 0; y < m.size; y++) {
    let r = "";
    for (let x = 0; x < m.size; x++) r += m.get(y, x) ? "1" : "0";
    rows.push(r);
  }
  return rows;
}

/** the line the host reads */
export function qrLine(module, text) {
  const rows = qrRows(text);
  return JSON.stringify({ t: "qr", module, size: rows ? rows.length : 0, rows });
}
