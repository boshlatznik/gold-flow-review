/**
 * Early dedupe, database side (INTAKE-E step 1). Runs in `ingestOne` after the Message-ID and `contentKey` checks and BEFORE the gate
 * (`routeMail`) and the reader: a repeat costs no model call. The rules are pure in `fingerprint.ts`.
 *
 * Where the prints live: in `mail_messages.attachments` (JSON, per file `sha256` + `textSha`), written by every insert of a mail with
 * files. No new column: the mail fingerprint is rebuilt from columns that are already stored (sender, subject, received_at).
 * A mail stored before this has no prints and is never matched by them (the older `contentKey` still is).
 *
 * Window: `SAME_MAIL_DAYS` (14), the window of `contentKey`. Tenant: every query is on `plant_id`.
 * Files decide only against a mail that entered the queue (state not `skipped`); a filtered mail is matched only as the same mail.
 */
import { getSql } from "@/lib/db";
import { mailFingerprint, orderFilePrints, sameFiles, sameMail, storedPrints, type FilePrint, type PrintMatch } from "./fingerprint";
import { SAME_MAIL_DAYS, signatureImage } from "./same-mail";

export type EarlyRepeat = {
  /** the earlier mail row */
  messageId: string;
  /** its first proposal (the draft / queue item the repeat is noted on), "" when it had none */
  proposalId: string;
  /** the earlier mail was recorded "not an order": the repeat is too */
  skipped: boolean;
  from: string;
  /** what matched: the bytes of every file, the document text of every file, or the mail itself (sender + topic + minute) */
  by: PrintMatch | "mail";
};

/** The text layer of each PDF (no model). A file that is not a PDF, or cannot be read, has none */
export async function pdfTexts(files: { name: string; mime: string; size: number; content: Uint8Array }[]): Promise<string[]> {
  const out: string[] = [];
  for (const f of files) {
    const isPdf = /pdf/i.test(f.mime) || /\.pdf$/i.test(f.name);
    if (!isPdf || f.size >= 8_000_000 || signatureImage(f)) {
      out.push("");
      continue;
    }
    try {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const got = await extractText(await getDocumentProxy(new Uint8Array(f.content)), { mergePages: true });
      out.push(Array.isArray(got.text) ? got.text.join("\n") : String(got.text ?? ""));
    } catch {
      out.push("");
    }
  }
  return out;
}

/** The prints of a mail's files, ready to store in `attachments` (index-aligned with `files`; a signature image gets none) */
export async function printsOf(files: { name: string; mime: string; size: number; content: Uint8Array }[]): Promise<(FilePrint | null)[]> {
  const texts = await pdfTexts(files);
  return files.map((f, i) => (signatureImage(f) ? null : orderFilePrints([{ name: f.name, size: f.size, content: f.content, text: texts[i] }])[0] ?? null));
}

/**
 * An earlier mail of this plant that this one repeats, or null. `prints` are the new mail's order files (no signature images).
 * `skipId` — a row being re-checked (it is not its own twin).
 */
export async function earlyRepeat(
  plantId: string,
  mail: { from: string; subject: string; at: Date | null; prints: FilePrint[]; body: string; skipId?: string },
): Promise<EarlyRepeat | null> {
  const fingerprint = mailFingerprint({ from: mail.from, subject: mail.subject, at: mail.at });
  if (!mail.prints.length && !fingerprint) return null;
  const sql = await getSql();
  const at = mail.at && !Number.isNaN(mail.at.getTime()) ? mail.at.toISOString() : null;
  const rows = await sql<{ id: string; from_address: string; subject: string; received_at: Date | string | null; attachments: string; state: string; excerpt: string; proposal_id: string | null }>`
    select m.id, m.from_address, m.subject, m.received_at, m.attachments, m.state, m.excerpt,
           (select p.id from mail_proposals p where p.plant_id = m.plant_id and p.message_id = m.id order by p.created_at limit 1) as proposal_id
    from mail_messages m
    where m.plant_id = ${plantId} and m.created_at > now() - make_interval(days => ${SAME_MAIL_DAYS}) and m.id <> ${mail.skipId ?? ""}
      and (
        (${mail.prints.length > 0} and m.state <> 'skipped' and m.attachments like '%"sha256"%')
        or (${Boolean(fingerprint && at)} and m.from_address = ${mail.from.toLowerCase()} and date_trunc('minute', m.received_at) = date_trunc('minute', ${at}::timestamptz))
      )
    order by m.created_at
    limit 300
  `;
  for (const r of rows) {
    const prints = storedPrints(r.attachments);
    // files decide only against a mail that entered the queue: a filtered mail (a die supplier's drawing, our own document) is routed by
    // its subject and file names, which a renamed copy changes; the exact same mail (below) is the same mail whatever was decided
    const byFiles = r.state === "skipped" ? null : sameFiles(mail.prints, prints);
    const by: EarlyRepeat["by"] | null = byFiles ?? (sameMail(
      { fingerprint, files: mail.prints, body: mail.body },
      {
        fingerprint: mailFingerprint({ from: r.from_address, subject: r.subject, at: r.received_at ? new Date(r.received_at) : null }),
        prints,
        fileCount: fileCount(r.attachments),
        body: r.excerpt,
      },
    )
      ? "mail"
      : null);
    if (by) return { messageId: r.id, proposalId: r.proposal_id ?? "", skipped: r.state === "skipped", from: r.from_address, by };
  }
  return null;
}

function fileCount(attachments: string): number {
  try {
    const list = JSON.parse(attachments || "[]") as { name?: string; size?: number }[];
    return Array.isArray(list) ? list.filter((f) => !signatureImage({ name: String(f?.name ?? ""), size: Number(f?.size) || 0 })).length : 0;
  } catch {
    return 0;
  }
}

/** Hebrew line for the mail log: which earlier mail, by what */
export function repeatText(r: EarlyRepeat, m: { from: string; subject: string }): string {
  const how = r.by === "bytes" ? "אותו קובץ" : r.by === "text" ? "אותו מסמך (טקסט זהה, קובץ שנבנה מחדש)" : "אותו מייל (שולח, נושא, דקה ותוכן)";
  return `חזרה — ${how}, קודם מ־${r.from || "?"} (מ־${m.from}): ${m.subject || "(בלי נושא)"} — לא נקרא שוב, בלי AI${r.proposalId ? " · צורף לפריט הקיים" : ""}`;
}
