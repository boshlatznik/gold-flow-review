// לבדיקות: תיבת Gmail מחוברת לשליחה ושליחה מדומה (כל מענה יוצא דרך Gmail)
import { raw } from "@/lib/db";
import { sealSecret } from "@/lib/mes/mail/secret.server";
import { setMailSender, setSentChecker, type OutMail } from "@/lib/mes/mail/send.server";

export async function fakeGmailOut(plantId: string, sent: { mail?: OutMail; [k: string]: unknown }[], opts: { fail?: () => boolean } = {}) {
  await raw(
    `insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'user4@example.com', 'connected', 'gmail', $3)
     on conflict (id) do update set status = 'connected', secret_enc = excluded.secret_enc`,
    [`gmail-${plantId}`, plantId, sealSecret("abcdabcdabcdabcd")],
  );
  setMailSender(async (_from, mail) => {
    if (opts.fail?.()) throw new Error("Gmail 503");
    sent.push({ mail });
  });
  setSentChecker(async (_from, ref) => sent.some((s) => s.mail?.ref === ref));
}

export function resetGmailOut() {
  setMailSender(null);
  setSentChecker(null);
}
