/**
 * פקע בממתין למשלוח בלי תעודה, בלוח הסידור (בעלים 17.11): אפשר לשבץ אותה כולה, או לפצל לפי משטחים לחלקים —
 * לכל חלק משאית, יום ומקום אספקה משלו. משותף לשרת ולמסך.
 */
export type WaitingJobPallet = { woId: string; woNo: string };
export type JobPart = { part: number; woIds: string[]; deviceId: string; day: string; locationId: string; address: string; planPallets?: number | null; planQty?: number | null; /** resolved: the part's own method, else the order's (0335) */ method?: "delivery" | "pickup" };
export type WaitingJob = { orderId: string; jobNo: string; customer: string; description: string; due: string; address: string; pallets: WaitingJobPallet[]; parts: JobPart[]; /** the order's own delivery method */ method?: "delivery" | "pickup" };

/** the delivery method of a part of a waiting job: its own, else the order's (a part with no row yet is the order's) */
export const jobPartMethod = (job: Pick<WaitingJob, "parts" | "method">, part: number): "delivery" | "pickup" => job.parts.find((p) => p.part === part)?.method ?? job.method ?? "delivery";

/** id של חלק בלוח ובסידור: חלק 1 נשאר order:<id> (כמו קודם, גם לתיאום עם הלקוח), חלק נוסף order:<id>:<part> */
export const partKey = (orderId: string, part: number) => (part === 1 ? `order:${orderId}` : `order:${orderId}:${part}`);

export function readPartKey(key: string): { orderId: string; part: number } | null {
  const m = /^order:([^:]+)(?::(\d+))?$/.exec(key);
  return m ? { orderId: m[1]!, part: m[2] ? Number(m[2]) : 1 } : null;
}

/** המשטחים של חלק: מה שנבחר לו, ובחלק 1 בלי בחירה — כל מה שלא נבחר לחלק אחר */
export function palletsOfPart(job: Pick<WaitingJob, "pallets" | "parts">, part: number): WaitingJobPallet[] {
  const own = job.parts.find((p) => p.part === part);
  if (own && own.woIds.length) return job.pallets.filter((p) => own.woIds.includes(p.woId));
  const taken = new Set(job.parts.filter((p) => p.part !== part).flatMap((p) => p.woIds));
  return part === 1 || !own ? job.pallets.filter((p) => !taken.has(p.woId)) : [];
}

/** החלקים שמוצגים: תמיד חלק 1, ועוד כל חלק שנשמר */
export function partsOf(job: Pick<WaitingJob, "parts">): number[] {
  return [...new Set([1, ...job.parts.map((p) => p.part)])].sort((a, b) => a - b);
}
