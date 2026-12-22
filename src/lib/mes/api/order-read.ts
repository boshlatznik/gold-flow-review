/**
 * קליטת הזמנה מקובץ בזרימה: המסך מתמלא תוך כדי זיהוי, לא רק בסוף.
 *
 * • readOrderStream: מחזירה זרם שורות JSON (partial / wait / done / idle / error). כל פרט שזוהה נשלח מיד.
 *   אין עבודת רקע ואין שמירה בטבלה — הכל בבקשה אחת. עצירה בדפדפן מבטלת את הבקשה, ומה שכבר הגיע נשאר במסך.
 *   הזמן נחתך רק כשאין התקדמות (order-read.server.ts → scan-read.ts).
 * • מפעל ניסיון (api/trial.ts): צילום האריזה וצילום ההזמנה עוברים באותו קורא. כל קריאה נספרת (8 למפעל, גם אם נכשלה),
 *   הזרם נפתח באירוע trial (מזהה הקריאה ומה שנותר), מה שזוהה נרשם לקריאה, ובלי השוואת מודלים — קריאה אחת ל־AI.
 *   ההנחיה למודל בשם מפעל הניסיון ("ההזמנה נשלחה אלינו") — לא בשם אות הזהב.
 *
 * לא עושה: לא פותח הזמנה ולא שומר את הקובץ (זה createPurchaseOrder).
 */
import { createServerFn } from "@tanstack/react-start";
import { trialAuthMiddleware } from "@/lib/auth/middleware";
import type { PulledOrder } from "@/lib/mes/po-read";
import type { ReadEvent } from "@/lib/mes/order-read.server";
import { finishTrialReading, isTrialPlant, takeTrialReading } from "@/lib/mes/trial-hook";
import { MesError, obj, requireManager, requireMember, str } from "./core";

export const readOrderStream = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 180), mime: str(o.mime, 80), data: str(o.data, 8_000_001), kind: o.kind === "pack" ? ("pack" as const) : ("order" as const) };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Response> => {
    const member = await requireMember(context.userId, { trial: true });
    requireManager(member);
    if (!data.data) throw new MesError("לא נבחר קובץ");
    if (data.data.length > 8_000_000) throw new MesError("הקובץ גדול מדי. עד כ־6MB");
    const bytes = Buffer.from(data.data, "base64");
    if (bytes.length < 20) throw new MesError("הקובץ ריק");
    const trial = isTrialPlant(member) ? await takeTrialReading(member, { kind: data.kind, name: data.name, mime: data.mime }) : null;
    const { readOrderEvents } = await import("@/lib/mes/order-read.server");
    const stop = new AbortController();
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (event: unknown) => {
          try {
            controller.enqueue(enc.encode(`${JSON.stringify(event)}\n`));
          } catch {
            // הדפדפן כבר עצר
          }
        };
        let last: PulledOrder | null = null;
        const track = (event: ReadEvent) => {
          if ("pulled" in event && event.pulled) last = event.pulled;
          emit(event);
        };
        // מה שהקורא נתן נשמר בשרת, והמסך מקבל רק את המזהה: בשמירת ההזמנה משווים מולו כל שדה (order-audit.server.ts).
        // כשל בשמירה הזו לא נוגע בקריאה: האירוע נשלח בלי מזהה
        let saving: Promise<void> = Promise.resolve();
        const keep = (event: ReadEvent) => {
          if (event.type !== "done") return emit(event);
          saving = import("@/lib/mes/order-audit.server")
            .then((m) => m.saveOrderRead(member.plantId, member.userId, event.pulled, data.name))
            .then((readId) => emit(readId ? { ...event, readId } : event))
            .catch(() => emit(event));
        };
        if (trial) emit({ type: "trial", fileId: trial.id, used: trial.used, limit: trial.limit });
        // מפעל ניסיון: ההזמנה נשלחה אליו, לא לאות הזהב — ההנחיה למודל בשם המפעל שלו (scan-read.ts orderPrompt)
        // a file this plant already read (dropped before, or came by mail) comes back from that read with no AI (mail/read-cache.server.ts)
        const opts = trial ? { compare: false, us: { name: member.plantName } } : { reuse: true };
        void readOrderEvents(member.plantId, { bytes, mime: data.mime, name: data.name }, trial ? track : keep, stop.signal, opts).finally(async () => {
          await saving;
          if (trial) await finishTrialReading(member.plantId, trial.id, last).catch(() => undefined);
          try {
            controller.close();
          } catch {
            // נסגר כבר
          }
        });
      },
      cancel() {
        stop.abort();
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
  });
