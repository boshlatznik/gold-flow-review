/**
 * The meals WhatsApp primary moves to GOLD FLOW Server (integration 10.12.2026, the owner: "התוכנה צריכה להחליף את כל הצרכים של האתר על כל
 * מחשב"). Today the bots' computer (wa.py + worker.mjs, worker `bot-box`) is the primary and the program's `whatsapp` module (worker
 * `gold-server`, STANDBY_WORKER) is the standby that takes jobs only when the primary is silent. The cutover SWAPS the two roles in
 * meal_relay_workers: nothing on the bots' computer is switched off, it becomes the standby, so the lunch automation keeps a backup.
 *
 *   watch  — the program is the standby (as today); the bar is not met yet.
 *   parity — the program is still the standby and the bar is met: its WhatsApp is connected now and a test message from it reached a
 *            phone in the last 24 hours (the real send path, the owner's "הודעת ניסיון"). The owner may switch.
 *   live   — the program is the primary, the bots' computer the standby. Undo is the same switch, at any time, with a reason.
 * Pure: the screen, the server function and the tests use it.
 */
export const PRIMARY_TEST_HOURS = 24;
export const PRIMARY_CONNECTED_MINUTES = 5;

export type PrimaryMode = "watch" | "parity" | "live";
export type PrimaryWhy = "no-server" | "not-connected" | "no-test";
export type PrimaryCutover = { mode: PrimaryMode; ready: boolean; why: PrimaryWhy[] };

type W = { workerId: string; role: "primary" | "standby"; okAt: string | null; waState: string };
type T = { workerId: string; status: string; at: string };

export function primaryCutover(serverWorker: string, workers: W[], tests: T[], now: Date): PrimaryCutover {
  const me = workers.find((w) => w.workerId === serverWorker);
  if (me?.role === "primary") return { mode: "live", ready: true, why: [] };
  const why: PrimaryWhy[] = [];
  if (!me) why.push("no-server");
  else if (me.waState !== "connected" || !me.okAt || now.getTime() - Date.parse(me.okAt) > PRIMARY_CONNECTED_MINUTES * 60_000) why.push("not-connected");
  const test = tests.find((x) => x.workerId === serverWorker);
  if (!test || test.status !== "sent" || now.getTime() - Date.parse(test.at) > PRIMARY_TEST_HOURS * 3_600_000) why.push("no-test");
  return { mode: why.length ? "watch" : "parity", ready: !why.length, why };
}
