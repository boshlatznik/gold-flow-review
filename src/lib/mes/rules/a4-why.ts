/**
 * למה אי אפשר להדפיס עכשיו במדפסת A4 של המפעל ("" = אפשר), במילים שאומרות מה לעשות.
 *
 * בעלים 16.12.2026 08:06: מדבקת משטח לא הודפסה, וההודעה הייתה "מחשב ההדפסה לא רואה אותה (לא מותקנת או כבויה)".
 * בפועל GOLD SERVER אותחל ב־07:56 וסוכן ההדפסה בו לא עלה, וה־NUC המחובר מכיר את אותה מדפסת בשם תור אחר. ההודעה
 * לא אמרה איזה מחשב, מאז מתי, ומה עושים. עכשיו: אם מחשב שראה את המדפסת לא מחובר, אומרים את שמו, מאז מתי, ומה לעשות.
 *
 * לא עושה: לא קורא למסד (printer-api.a4Why מביא את הסוכנים) ולא משנה כלום.
 */

import { printerFindings } from "./gold-server.ts";

export type A4Agent = {
  /** שם הסוכן בניהול ("מחשב הדפסה") */
  name: string;
  /** שם המחשב ב־Windows ("GOLD-SERVER") */
  computer: string;
  online: boolean;
  /** מתי נראה לאחרונה, כבר כטקסט לתצוגה ("16.12 07:59"), או "" */
  seen: string;
  /** היעדים (win:...) שהסוכן ראה בסריקה האחרונה שלו */
  targets: string[];
};

/** a server's last hello younger than this: alive (it says hello about every minute) */
export const SERVER_PRINT_FRESH_MIN = 5;
/** the print module states of a server that takes jobs (starting / error / off do not) */
const SERVER_PRINT_LIVE = new Set(["watching", "backup", "printing"]);

/**
 * A plant server as a print computer: online when its hello is fresh and its print module runs; it sees the queues its service sees
 * (discovery local findings, not the ones seen only in a user's profile), as win:<queue>.
 */
export function serverA4Agent(r: { name: string; computer: string; status: unknown; fresh: boolean; seen: string }): A4Agent {
  const st = r.status && typeof r.status === "object" ? (r.status as Record<string, unknown>) : {};
  const mods = st.modules && typeof st.modules === "object" ? (st.modules as Record<string, unknown>) : {};
  const print = mods.print && typeof mods.print === "object" ? (mods.print as Record<string, unknown>) : {};
  const state = typeof print.state === "string" ? print.state : "";
  const targets = printerFindings(st).local.filter((f) => f.name && !f.seenOnlyBy).map((f) => `win:${f.name}`);
  return { name: r.name, computer: r.computer, online: r.fresh && SERVER_PRINT_LIVE.has(state), seen: r.seen, targets };
}

export function a4Reason(queueName: string, location: string, agents: A4Agent[]): string {
  if (/כבוי/.test(location)) return "מסומנת בניהול ככבויה. כדי להדפיס בה: ניהול ← מדפסות ← עריכה, ומוחקים את \"כבויה\" מהמיקום";
  if (!queueName.startsWith("win:")) return "לא מותקנת במחשב ההדפסה (כתובת IP) — בניהול ← מדפסות בוחרים לה win:";
  const q = queueName.toLowerCase();
  const sees = (a: A4Agent) => a.targets.some((t) => t.toLowerCase() === q);
  const online = agents.filter((a) => a.online);
  if (online.some(sees)) return "";
  // מחשב שמכיר את המדפסת אבל לא מחובר — זו הסיבה, ואומרים בדיוק מה לעשות בו
  const away = agents.filter((a) => !a.online && sees(a));
  if (away.length) {
    const who = away.map((a) => (a.seen ? `${a.computer || a.name} (נראה לאחרונה ${a.seen})` : a.computer || a.name)).join(", ");
    return `המחשב שהמדפסת מותקנת בו לא מחובר: ${who}. מה לעשות: 1) לוודא שהמחשב דלוק וסיים לעלות (אחרי אתחול או עדכון); 2) להיכנס אליו ל־Windows, כדי שסוכן ההדפסה יעלה; 3) לחכות דקה ולנסות שוב`;
  }
  if (!online.length) return "אין מחשב הדפסה מחובר. מה לעשות: להדליק את מחשב ההדפסה (GOLD SERVER) ולהיכנס אליו ל־Windows, ולנסות שוב בעוד דקה";
  const names = online.map((a) => a.computer || a.name).join(", ");
  return `אף מחשב הדפסה מחובר (${names}) לא רואה אותה בשם הזה. מה לעשות: 1) לוודא שהמדפסת דלוקה ומחוברת לרשת; 2) בניהול ← מדפסות ← עריכה, לבחור לה תור שאחד המחשבים האלה רואה; 3) לנסות שוב`;
}
