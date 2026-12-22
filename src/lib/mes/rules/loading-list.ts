/**
 * רשימת העמסה (LOGIX 0 באג 2, הבעלים 19.11): שבב לכל משטח. פקע בלי תעודה קיבלה קודם שבב אחד לתחנה, והכותרת ספרה 16 משטחים מול 8 שבבים.
 * המשטחים של תחנה: מה שבתעודות שלה (delivery_pallets), ועוד המשטחים של כל חלק פקע בלי תעודה (palletsOfPart).
 * רק כשלתחנה אין אף מספר משטח (תעודה ישנה בלי משטחים רשומים) נשאר שבב אחד "הכול עלה", עם מספר המשטחים.
 */
import { loadingOrder, type PlanStop } from "./route-plan";
import { palletsOfPart, readPartKey, type WaitingJob } from "./job-parts";

export type LoadingRow = { stop: PlanStop; pallets: string[]; count: number };

export function loadingRows(stops: PlanStop[], notes: { id: string; pallets: number; palletNos: string[] }[], jobs: Pick<WaitingJob, "orderId" | "pallets" | "parts">[]): LoadingRow[] {
  return loadingOrder(stops).map((s) => {
    const own = notes.filter((n) => s.noteIds.includes(n.id));
    const fromJobs = s.noteIds.flatMap((id) => {
      const k = readPartKey(id);
      const job = k ? jobs.find((j) => j.orderId === k.orderId) : undefined;
      return job && k ? palletsOfPart(job, k.part).map((p) => p.woNo) : [];
    });
    const pallets = [...new Set([...own.flatMap((n) => n.palletNos), ...fromJobs])];
    // a note's own count when it has one (physical pallets, the owner 15.12 M00478: 8 signs on 3 merged pallets are 3), else its signs
    const fromNotes = own.reduce((a, n) => a + (n.pallets > 0 ? n.pallets : n.palletNos.length), 0);
    const counted = s.pallets ?? fromNotes + fromJobs.length;
    return { stop: s, pallets, count: Math.max(counted, fromNotes + new Set(fromJobs).size) };
  });
}
