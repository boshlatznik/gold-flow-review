// Adkanit 2000 attendance file (adclock.dat): one punch per line, 30 characters each.
// Pure: no DB, no I/O. Times are Israel local time (Asia/Jerusalem), to the minute.
//
// Line: "01" + card no (7 digits, zero-padded; positions 3–9) + "00000" + DD-MM-YY + "001" + HHMM + ("B" in | "E" out)
// Every line, the last included, ends with CRLF. ASCII only, no BOM.

// cardNo = positions 3–9: the worker's CARD number (Adkanit CardNum). Adkanit also accepts the employee
// number there, but GOLD FLOW sends the card number. Card numbers are recycled over the years, so callers must
// pass the card the worker holds now.
export type AdkanitPunch = { cardNo: number | string; at: Date; type: "in" | "out" };

const IL_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Jerusalem",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function ilParts(at: Date): { dd: string; mm: string; yy: string; hh: string; mi: string } {
  const parts = IL_FORMAT.formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return {
    dd: get("day"),
    mm: get("month"),
    yy: get("year").slice(-2),
    hh: get("hour"),
    mi: get("minute"),
  };
}

function cardDigits(cardNo: number | string): string {
  const text = typeof cardNo === "number" ? (Number.isInteger(cardNo) ? String(cardNo) : "") : cardNo;
  if (!/^\d{1,7}$/.test(text) || Number(text) <= 0) throw new Error(`bad card number: ${String(cardNo)}`);
  return text.padStart(7, "0");
}

export function adkanitLine(p: AdkanitPunch): string {
  const card = cardDigits(p.cardNo);
  if (!(p.at instanceof Date) || Number.isNaN(p.at.getTime())) throw new Error("bad punch time");
  if (p.type !== "in" && p.type !== "out") throw new Error(`bad punch type: ${String(p.type)}`);
  const { dd, mm, yy, hh, mi } = ilParts(p.at);
  const line = `01${card}00000${dd}-${mm}-${yy}001${hh}${mi}${p.type === "in" ? "B" : "E"}`;
  if (line.length !== 30) throw new Error(`bad line length ${line.length}: ${line}`);
  return line;
}

// Earliest punch first; equal times keep their input order. Every line, the last included, ends with CRLF.
export function buildAdclockFile(punches: AdkanitPunch[]): string {
  return punches
    .map((p, i) => ({ at: p.at, i, line: adkanitLine(p) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.i - b.i)
    .map((x) => `${x.line}\r\n`)
    .join("");
}
