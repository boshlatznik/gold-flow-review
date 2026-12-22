import { fmtDateTime, israelInstant, israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { ilDate, parseHm, parseIlDate } from "@/modules/attendance/rules/punch-lines";

/** Helpers of the attendance screens (the hours page, the clock card, the worker card). */

export type R<T> = { ok: true; data: T } | { ok: false; error: string };

/** a file to the browser's downloads, bytes as they are (adclock.dat is ASCII with CRLF, no BOM) */
export function downloadText(name: string, text: string, type: string) {
  const isAscii = [...text].every((c) => c.charCodeAt(0) < 128);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  const blob = new Blob([isAscii ? bytes : new TextEncoder().encode(text)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function blobOf(base64: string, type: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** a file the server made (xlsx, pdf), base64, to the browser's downloads */
export function downloadBase64(name: string, base64: string, type: string) {
  const url = URL.createObjectURL(blobOf(base64, type));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** the browser's print dialog for a PDF: in a hidden frame; where the browser will not print a PDF frame, the PDF opens in a tab */
export function printPdf(base64: string) {
  const url = URL.createObjectURL(blobOf(base64, "application/pdf"));
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0";
  frame.src = url;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      window.open(url, "_blank", "noopener");
    }
    setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  };
  document.body.appendChild(frame);
}

export const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const at2 = (iso: string) => (iso ? fmtDateTime(iso) : "");

/** an instant as the fix fields show it, in Israel time: DD/MM/YYYY and 24-hour HH:MM (the owner 16.12.2026) */
export function ilFields(iso: string): { date: string; time: string } {
  const d = iso ? new Date(iso) : new Date();
  const m = minuteInIsrael(d);
  return { date: ilDate(israelYmd(d)), time: `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}` };
}

/** the fix fields read as Israel time; "" when the date is not DD/MM/YYYY or the time not HH:MM */
export function fromIlFields(f: { date: string; time: string }): string {
  const day = parseIlDate(f.date);
  const m = parseHm(f.time);
  if (!day || m === null) return "";
  return israelInstant(day, m).toISOString();
}
