/**
 * The GOLD FLOW OUT mailbox for the core: /start (api/onboarding.ts) and support mail (support-mail.server.ts) send from the same mailbox
 * as the trial, through these lazy loads of the trial's mail file only (release-1209: #469/#479 were written before #466 moved it into
 * src/modules/trial_demo). A file of its own, like trial-recovery-hook.ts: trial-hook.ts also loads the trial's whole API, and support
 * mail is reached from api/core, so going through it closed an import cycle back to hash-query.server (hash-bell.test.ts).
 */
const mailFile = () => import("@/modules/trial_demo/server/mail.server");

export async function outSiteUrl(): Promise<string> {
  const mail = await mailFile();
  return mail.trialSiteUrl(await mail.requestOrigin());
}

export async function sendOutMail(to: string, lang: "he" | "en", mail: { subject: string; intro: string; link?: { url: string; label: string }; note: string }, why: string): Promise<boolean> {
  return (await mailFile()).sendTrialMail(to, lang, mail, why);
}

/** a ready mail (subject, text, HTML) from the OUT mailbox — the IT mail of /start step 5 (#484) */
export async function sendPreparedOutMail(to: string, mail: { subject: string; text: string; html: string }, why: string): Promise<boolean> {
  return (await mailFile()).sendOutMail(to, mail, why);
}

/** the same escaping as the trial's mail file (pure, so it is not loaded for it) */
import { escapeHtml } from "@/lib/html-escape";
export { escapeHtml };

/** which regular plant's connected mailbox sends GOLD FLOW's own mail */
export async function outPlant(): Promise<string | null> {
  return (await mailFile()).trialOutPlant();
}

/** the engine's station names in English (the trial's table; /start names the built-in stations with it) */
export { CENTER_EN } from "@/modules/trial_demo/rules/trial-text";
