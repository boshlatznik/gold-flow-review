// /api/control/nightly — צילום לילי של לוח הבקרה (Vercel Cron, מוגן ב־CRON_SECRET). הלוגיקה ב־src/lib/mes/control-api.ts
// ובאותה הרצה — צעד של השוואת המודלים לתמונות (מה־1 בחודש, מודל בכל לילה; ai/photo-bench.server.ts),
// ותחזוקת מפעלי הניסיון (תזכורות ומחיקה; trial-care.server.ts), והתקציר היומי של Sentry (alerts/sentry.server.ts),
// ופעם בשבוע — קריאה חוזרת של הזמנות שמורות לבחירת המודל הזול שמספיק טוב (ai/model-reeval.server.ts)
import { createFileRoute } from "@tanstack/react-router";
import { nightlySnapshot, regularPlantIds } from "@/lib/mes/control-api";
import { CronRun, cronIncident, handleIncidentPost, type Beat, type CronPath } from "@/lib/incidents/cron-run";
import { groupReadTime } from "@/lib/mes/rules/dispatch-group";

/**
 * Every cron writes its heartbeat (cron_heartbeats) when it opens the database anyway, and an error ends as an incident (the owner 10.12.2026).
 * A different cron watches the heartbeat: meals-tick watches mail-pull, nightly and ops-watch; mail-pull watches meals-tick (src/lib/incidents).
 * POST /api/control/incident: ops-watch (GitHub Actions) reports its heartbeat and every NEW ops-alert issue here (audit #1 and #3).
 */
async function handle(request: Request, path: string): Promise<Response> {
  if (path !== "nightly" && path !== "mail-pull" && path !== "meals-tick") return new Response("not found", { status: 404 });
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response("unauthorized", { status: 401 });
  const cron = path as CronPath;
  const { beat } = await import("@/lib/incidents/incidents.server");
  try {
    return await handleCron(request, new CronRun(cron), beat);
  } catch (e) {
    await beat(cron, "error", e instanceof Error ? e.message : String(e));
    await cronIncident(cron, "run", e, "critical");
    throw e;
  }
}

async function handleCron(request: Request, run: CronRun, beat: Beat): Promise<Response> {
  // משיכת תיבת ההזמנות כל 10 דקות, בלי תלות בסוכן של GOLD-SERVER (18.11.2026: הסוכן לא פנה מאז 7.11 ושום מייל לא נקלט).
  // המשיכה עצמה רצה רק כשהיא בשלה (שעה; 2 דקות כשנשאר תור), ואחריה בדיקת ההתראה (mail/stale-alert.server.ts)
  // אוטומציית הארוחות (26.11, src/modules/meals/server/automation.server.ts): כל 5 דקות. מחוץ לימי ההזמנה ולשעות — בלי לפתוח את המסד
  if (run.cron === "meals-tick") {
    // the heartbeat only in work hours: at night this tick does not open the database (Neon sleeps), so it is not watched then
    const { isWorkTime } = await import("@/lib/mes/rules/agent-wait");
    const work = isWorkTime(new Date());
    if (work) await beat("meals-tick", "start");
    const lines = await run.step("meals", async () => (await import("@/modules/meals/server/automation.server")).tick(), [] as unknown[]);
    if (lines.length) console.log(`[meals-tick] ${JSON.stringify(lines)}`);
    // incidents (src/lib/incidents): re-alerts, the other crons' heartbeats, the agents, the channel's self-test, the weekly summary
    const incidents = await run.step("incidents", async () => (await import("@/lib/incidents/incidents.server")).incidentTick(new Date(), { except: "meals-tick" }), {} as Record<string, string>);
    if (Object.keys(incidents).length) console.log(`[incidents] ${JSON.stringify(incidents)}`);
    // התראות וואטסאפ למנהלים (מודול notify, הבעלים 2.12.2026): באותו טיק. בלי NOTIFY_WA_ENABLED=true — חוזר מיד, בלי לפתוח את המסד
    const notify = await run.step("notify", async () => (await import("@/modules/notify/server/notify.server")).notifyTick(), {} as Record<string, string>);
    if (Object.keys(notify).length) console.log(`[notify-tick] ${JSON.stringify(notify)}`);
    // פניות תמיכה רגילות שחיכו רבע שעה (הבעלים 9.12): רק כשסומן שיש מה לשלוח — אחרת בלי לפתוח את המסד
    const support = await run.step("support", async () => (await import("@/lib/mes/support-mail.server")).supportTick({ scan: false }), null, "normal");
    if (support?.sent) console.log(`[support] ${JSON.stringify(support)}`);
    // חריגי נוכחות (מודול attendance, הבעלים 9.12.2026): המשימה היומית לאדמיניסטרציה והתראות לקבוצת הוואטסאפ. מדלג על מפעל שהמודול כבוי בו
    // קבוצת המשלוחים לבוט הלוגיסטיקה (הבעלים 15.12.2026): קריאה של הקבוצה כל ~5 דקות בשעות הקבוצה, רק במפעל שבחר קבוצה ויש לו מפתח לבוט
    const group = await run.step("dispatch-group", async () => (groupReadTime(new Date()) ? (await import("@/lib/mes/dispatch-group.server")).queueGroupReads(await (await import("@/lib/db")).getSql(), new Date()) : 0), 0);
    if (group) console.log(`[dispatch-group] reads queued ${group}`);
    // the weekly backup drill of the plant servers (the owner 16.12.2026, rules/server-duty.ts): Saturday from 21:00, judged 6 minutes later
    const drills = await run.step("server-drill", async () => (await import("@/lib/mes/gold-server-duty.server")).drillTick(async () => (await import("@/lib/db")).getSql(), new Date()), [] as string[], "normal");
    if (drills.length) console.log(`[server-drill] ${JSON.stringify(drills)}`);
    const attendance = await run.step("attendance", async () => (await import("@/modules/attendance/server/alerts-tick.server")).attendanceTick(), {} as Record<string, string>);
    if (Object.keys(attendance).length) console.log(`[attendance-tick] ${JSON.stringify(attendance)}`);
    return run.end(beat, { plants: lines, notify, attendance, incidents }, { beat: work });
  }
  if (run.cron === "mail-pull") {
    // מחוץ לשעות העבודה: פעם בשעה (מפרט 03a). הבדיקה בזיכרון הזמני בלבד — בלי לייבא את המשיכה ובלי חיבור למסד, כדי ש־Neon יירדם
    const { mailPullGate } = await import("@/lib/mes/cron-gate.server");
    const { skipLine } = await import("@/lib/mes/rules/cron-gate");
    const gate = await mailPullGate();
    if (!gate.run) {
      // שורת [mail-pull] גם לדילוג (בלי מסד): בלי זה אי אפשר להבדיל בלילה "דולגה בכוונה" מ"ה־cron לא רץ"
      console.log(skipLine(new Date()));
      return new Response(JSON.stringify({ ok: true, skipped: "off-hours" }), { headers: { "content-type": "application/json" } });
    }
    await beat("mail-pull", "start");
    // הסימון בכל ריצה שעברה את ה־gate, גם כשהמשיכה "עוד לא בשלה" או נכשלה (החלטת ה־CTO על #88): בלי זה כל טיק של 10 דקות היה פותח את המסד
    let plants: unknown[];
    try {
      plants = await run.step("pull", async () => (await import("@/lib/mes/mail/cron-pull.server")).cronMailPull() as Promise<unknown[]>, []);
    } finally {
      await gate.mark();
    }
    // a mailbox whose pull failed: an incident per plant (mail intake), cleared when it pulls again
    await (await import("@/lib/mes/mail/pull-incidents.server")).mailPullIncidents(plants);
    // דרישות רכש (PURCHASING-V2): מה שלא אושר בייצור עד השעה שנקבעה עובר למשרד. רק אחרי ה־gate, כשהמסד כבר פתוח
    const req = await run.step(
      "purchase-req",
      async () => (await import("@/lib/mes/purchase-req-hook")).purchaseReqTick(await regularPlantIds(), false),
      {} as Record<string, string>,
      "normal",
    );
    if (Object.keys(req).length) console.log(`[purchase-req] ${JSON.stringify(req)}`);
    // חתימה בוואטסאפ ללקוחות (הבעלים 2.12): תעודות שחלון האיחוד שלהן עבר — הודעה אחת ללקוח. רק במפעל שהמתג שלו דולק
    const wa = await run.step(
      "wa-sign",
      async () => {
        const { flushPending } = await import("@/lib/mes/wa-sign.server");
        const { getSql } = await import("@/lib/db");
        return flushPending(await getSql(), new URL(request.url).origin);
      },
      {} as Record<string, unknown>,
    );
    if (Object.keys(wa).length) console.log(`[wa-sign] ${JSON.stringify(wa)}`);
    // פניות תמיכה של מפעלי לקוח (הבעלים 9.12): מצבים תקועים (שרת שלא אמר hello, הדפסה שנכשלה, פקע בלי תחנה הבאה) ומיילים שהגיע זמנם
    const support = await run.step("support", async () => (await import("@/lib/mes/support-mail.server")).supportTick(), null, "normal");
    if (support && (support.stuck || support.sent || support.skipped)) console.log(`[support] ${JSON.stringify(support)}`);
    // the meals tick and ops-watch are watched from here too (a cron cannot watch itself; at night only this cron opens the database)
    const w = await run.step(
      "watch",
      async () => {
        const { watchCrons } = await import("@/lib/incidents/incidents.server");
        const { getSql } = await import("@/lib/db");
        return watchCrons(await getSql(), new Date(), "mail-pull");
      },
      [] as string[],
    );
    if (w.length) console.log(`[incidents] ${w.join(",")}`);
    // where the GitHub checks run (the owner 14.12): GOLD SERVER's runner while it is live, GitHub's otherwise (src/lib/ci/runner-route.server.ts)
    const ci = await run.step(
      "ci-runner",
      async () => {
        const { ciRunnerTick } = await import("@/lib/ci/runner-route.server");
        const { getSql } = await import("@/lib/db");
        return ciRunnerTick(await getSql(), new Date());
      },
      "error",
      "normal",
    );
    if (ci !== "no-token" && !ci.startsWith("kept")) console.log(`[ci-runner] ${ci}`);
    return run.end(beat, { plants });
  }
  await beat("nightly", "start");
  // the snapshot is per plant: one plant that fails is reported and the others still get theirs (audit #5)
  const plants = await run.step("snapshot", () => nightlySnapshot(), {} as Record<string, string>, "high");
  for (const [plantId, result] of Object.entries(plants)) if (result !== "ok") await run.step(`snapshot:${plantId}`, () => Promise.reject(new Error(`plant ${plantId}: ${result}`)), null);
  const photo = await run.step(
    "photo-bench",
    async () => {
      const { nightlyPhotoBench } = await import("@/lib/mes/ai/photo-bench.server");
      const out: Record<string, string> = {};
      // בלי מפעלי ניסיון (api/trial.ts) — כמו הצילום הלילי
      for (const id of await regularPlantIds()) out[id] = await nightlyPhotoBench(id);
      return out;
    },
    {} as Record<string, string>,
    "normal",
  );
  // מפעלי ניסיון: תזכורות לפני הנעילה ולפני המחיקה, ומחיקה 60 יום אחרי הנעילה (trial-care.server.ts)
  const trial = await run.step("trial-care", async () => (await import("@/lib/mes/trial-hook")).trialHousekeepingTick(new Date(), new URL(request.url).origin), {} as Record<string, number | string>, "normal");
  // התקציר היומי של Sentry (alerts/sentry.server.ts): משימה אחת לבעלים כשהגיע משהו ב־24 השעות האחרונות. כבוי עד SENTRY_ALERTS=1
  const sentry = await run.step("sentry-digest", async () => (await import("@/lib/mes/alerts/sentry.server")).sentryDigest(new Date()), {} as Record<string, number | string>, "normal");
  // דרישות רכש (PURCHASING-V2): החישוב המלא של החוסרים בח״צ להצמדה, לכל מפעל שהמודול דולק בו
  const req = await run.step("purchase-req", async () => (await import("@/lib/mes/purchase-req-hook")).purchaseReqTick(await regularPlantIds(), true), {} as Record<string, string>, "normal");
  // Once a week, last (its model calls must not delay the steps above): stored mail orders are read again in the models that have not
  // read them, for the choice of the cheapest good model. Only plants whose switch is not off; capped by calls and by time (ai/model-reeval.server.ts)
  const reeval = await run.step("model-reeval", async () => (await import("@/lib/mes/ai/model-reeval.server")).nightlyReeval(await regularPlantIds()), {} as Record<string, string>, "low");
  return run.end(beat, { plants, photo, trial, sentry, req, reeval });
}

export const Route = createFileRoute("/api/control/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, String(params._splat ?? "")),
      POST: ({ request, params }) => (String(params._splat ?? "") === "incident" ? handleIncidentPost(request) : Promise.resolve(new Response("not found", { status: 404 }))),
    },
  },
});
