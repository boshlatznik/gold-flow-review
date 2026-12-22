// The monitor module's logic (docs/specs/gold-flow-server.md §5, §10): the uptime watch of public/monitor/gold-flow-monitor.ps1 (owner,
// 25.10.2026: "התראה כשהאתר נופל"), without PowerShell. Every 2 minutes it asks the site's /api/health. Two failed checks in a row
// (~4 minutes) → one phone message through ntfy, and again every 30 minutes while the site stays down; when it answers again, a
// "back" message with how long it was down. No internet in the plant → nothing is sent (it cannot), the log says so.
//
// `step` is pure (state in, state and actions out) so the tests run the whole story with no clock and no network. In `watch` mode the
// old task is the real monitor: this one computes the same decisions and reports them as `wouldAlert`, and sends nothing.
import { redact } from "./redact.mjs";

export const EVERY_MS = 120_000;
export const FAILURES_TO_ALERT = 2;
export const REPEAT_MINUTES = 30;
export const TOPIC_RE = /^[A-Za-z0-9_-]{6,64}$/;

export const freshState = () => ({ failures: 0, downSince: "", lastAlert: "", alerted: false });

/** a stored state, or the fresh one when it is missing or damaged */
export function readState(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const date = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : "");
  return { failures: Number.isInteger(s.failures) && s.failures >= 0 ? s.failures : 0, downSince: date(s.downSince), lastAlert: date(s.lastAlert), alerted: s.alerted === true };
}

/**
 * One check's result → the next state and what to do.
 * probe: { ok: boolean, why: string }; internet: whether the plant has internet (asked only after a failure)
 * @returns {{ state: object, actions: { type: "down" | "repeat" | "recovered", why?: string, since?: string, minutes?: number }[], note: string }}
 */
export function step(state, probe, internet, now) {
  const s = { ...state };
  const actions = [];
  if (probe.ok) {
    if (s.alerted) actions.push({ type: "recovered", minutes: Math.round((now.getTime() - Date.parse(s.downSince)) / 60_000), since: s.downSince });
    return { state: freshState(), actions, note: s.failures > 0 && !s.alerted ? `ok again after ${s.failures} failure(s), no alert was needed` : "" };
  }
  // the check failed and so does the plant's internet: it cannot send, and the site is not to blame
  if (!internet) return { state: s, actions, note: `check failed and there is no internet here: ${probe.why}` };
  s.failures += 1;
  if (!s.downSince) s.downSince = now.toISOString();
  const due = s.failures >= FAILURES_TO_ALERT && (!s.lastAlert || (now.getTime() - Date.parse(s.lastAlert)) / 60_000 >= REPEAT_MINUTES);
  if (due) {
    actions.push({ type: s.alerted ? "repeat" : "down", why: probe.why, since: s.downSince });
    s.lastAlert = now.toISOString();
    s.alerted = true;
  }
  return { state: s, actions, note: `failure ${s.failures}: ${probe.why}` };
}

/** the check: GET <site>/api/health. ok = the site answers {ok:true} */
export async function probeSite(site, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${site}/api/health`, { signal: AbortSignal.timeout(25_000), redirect: "error", headers: { "user-agent": "gold-flow-server-monitor" } });
    if (res.status === 503) {
      const j = await res.json().catch(() => null);
      return { ok: false, why: j?.error ? `המסד לא עונה (${String(j.error).slice(0, 80)})` : "המסד לא עונה" };
    }
    if (!res.ok) return { ok: false, why: `האתר מחזיר שגיאה ${res.status}` };
    const j = await res.json().catch(() => null);
    return j?.ok === true ? { ok: true, why: "" } : { ok: false, why: `המסד לא עונה (${String(j?.error ?? "").slice(0, 80)})` };
  } catch {
    return { ok: false, why: "האתר לא עונה" };
  }
}

export async function hasInternet(fetchFn = fetch) {
  try {
    const res = await fetchFn("https://www.gstatic.com/generate_204", { signal: AbortSignal.timeout(10_000), redirect: "error" });
    return res.status === 204 || res.ok;
  } catch {
    return false;
  }
}

const hhmm = (iso) => new Date(iso).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", hour12: false });

/** the phone message of an action: the old script's words */
export function message(action, site) {
  if (action.type === "recovered") return { title: "GOLD FLOW חזר לעבוד", message: `האתר עונה שוב. התקלה נמשכה כ־${action.minutes} דקות.`, priority: 3, tags: ["white_check_mark"], click: site };
  return { title: "GOLD FLOW לא עונה", message: `${action.why} מאז ${hhmm(action.since)}. הרצפה לא יכולה לדווח עד שזה יחזור.`, priority: 5, tags: ["rotating_light"], click: site };
}

/** ntfy: one JSON post to https://ntfy.sh/ . The topic is a secret (whoever knows it can read the alerts) and is never logged */
export async function sendAlert(topic, msg, fetchFn = fetch) {
  const res = await fetchFn("https://ntfy.sh/", { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ topic, ...msg }), signal: AbortSignal.timeout(20_000), redirect: "error" });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
}

export const safeNote = (text) => redact(text);
