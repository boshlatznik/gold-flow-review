/**
 * Early dedupe fingerprints (INTAKE-E step 1, owner 30.11: "כפילויות ... מבזבז הרבה קרדיט"). Pure, no database, no model.
 *
 * Three identities, each one decided before any AI call:
 * • the file itself: sha256 of the bytes. A renamed file is the same file (the older `contentKey` keys on name + size).
 * • the document inside the file: sha256 of its text layer, whitespace collapsed. ERPs rebuild the PDF at every send (a new creation
 *   date in the bytes), so the bytes differ while the document is the same. Text shorter than `MIN_TEXT` (a scan, a logo page) gives no
 *   text key: two scans are compared by bytes only.
 * • the mail: sender + subject (whole, RE / FW kept: a reply is another mail) + the minute of its Date header, and the same files; with
 *   no file, the same opening of the body (a relay may add a footer). The same message delivered twice under another Message-ID keeps
 *   all of them; a reply written within the same minute does not.
 *
 * A repeat is decided only when EVERY order file of the new mail is a file (or a document) that already came in. A mail that adds one
 * new file goes the usual way: it may be a revised order.
 *
 * Not done here: reading the database and deciding what to do with a repeat (gmail.server.ts `earlyRepeat`).
 */
import { createHash } from "node:crypto";
import { signatureImage } from "./same-mail";

/** A text layer shorter than this is not a document (a scan's page numbers, a logo) and gives no text key */
export const MIN_TEXT = 40;

export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** The document's text, as a key: whitespace and invisible marks out, nothing else changed (one digit apart = another document) */
export function textKey(text: string): string {
  const clean = String(text ?? "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, "");
  return clean.length >= MIN_TEXT ? sha256(clean) : "";
}

export type FilePrint = { name: string; size: number; sha256: string; textSha: string };

/** The files that identify a mail: everything but signature images and logos (`signatureImage`, same rule as `contentKey`) */
export function orderFilePrints(files: { name: string; size: number; content: Uint8Array; text?: string }[]): FilePrint[] {
  return files
    .filter((f) => !signatureImage(f))
    .map((f) => ({ name: f.name, size: f.size, sha256: sha256(f.content), textSha: f.text ? textKey(f.text) : "" }));
}

/** The minute of the Date header, in UTC: "2026-11-30T08:41". Empty without a date */
export function dateBucket(at: Date | null | undefined): string {
  if (!at || Number.isNaN(at.getTime())) return "";
  return at.toISOString().slice(0, 16);
}

/** The subject as one key: case and spacing aside, nothing removed */
export const subjectKey = (subject: string) => String(subject ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** How much of the body's opening must be the same for a mail with no file (whitespace out) */
export const BODY_OPENING = 200;

/** The opening of a body, whitespace out: a relay's footer at the end does not change it */
export function bodyOpening(body: string): string {
  return String(body ?? "").replace(/\s+/g, "").slice(0, BODY_OPENING);
}

/** sender + subject + minute. Empty when any part is missing: never a key made of blanks */
export function mailFingerprint(m: { from: string; subject: string; at: Date | null | undefined }): string {
  const from = String(m.from ?? "").trim().toLowerCase();
  const topic = subjectKey(m.subject);
  const minute = dateBucket(m.at);
  if (!from || topic.length < 3 || !minute) return "";
  return sha256(`${from}\n${topic}\n${minute}`);
}

/** The prints stored on an earlier mail (`mail_messages.attachments`, JSON). Rows from before this have none */
export function storedPrints(attachments: string | null | undefined): { sha256: string; textSha: string }[] {
  try {
    const list = JSON.parse(String(attachments || "[]")) as { sha256?: unknown; textSha?: unknown }[];
    return Array.isArray(list) ? list.map((f) => ({ sha256: String(f?.sha256 ?? ""), textSha: String(f?.textSha ?? "") })).filter((f) => f.sha256 || f.textSha) : [];
  } catch {
    return [];
  }
}

/** How a file of the new mail matched an earlier file: the same bytes, or the same document text */
export type PrintMatch = "bytes" | "text";

/** Every order file of the new mail is in the earlier mail (by bytes, else by text). No files → null (decided by the mail key) */
export function sameFiles(now: FilePrint[], earlier: { sha256: string; textSha: string }[]): PrintMatch | null {
  if (!now.length || !earlier.length) return null;
  let how: PrintMatch = "bytes";
  for (const f of now) {
    if (earlier.some((e) => e.sha256 && e.sha256 === f.sha256)) continue;
    if (f.textSha && earlier.some((e) => e.textSha && e.textSha === f.textSha)) {
      how = "text";
      continue;
    }
    return null;
  }
  return how;
}

/**
 * The same mail by its fingerprint: same sender, subject and minute, AND the same files; with no file on both, the same opening of the
 * body. A mail with the same subject in the same minute but another file, or other words, is a second mail, never a repeat.
 */
export function sameMail(
  now: { fingerprint: string; files: FilePrint[]; body?: string },
  earlier: { fingerprint: string; prints: { sha256: string; textSha: string }[]; fileCount: number; body?: string },
): boolean {
  if (!now.fingerprint || now.fingerprint !== earlier.fingerprint) return false;
  if (!now.files.length) {
    if (earlier.fileCount !== 0) return false;
    const a = bodyOpening(now.body ?? "");
    const b = bodyOpening(earlier.body ?? "");
    // one body is the other one plus a footer (a relay adds it at the end): the shorter is the start of the longer
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.length >= 10 && long.startsWith(short);
  }
  return sameFiles(now.files, earlier.prints) !== null;
}
