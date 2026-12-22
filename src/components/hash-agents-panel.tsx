/**
 * הגדרות → חשבשבת → סוכנים מחשבשבת (בעלים 29.10.2026: "תשייך כל לקוח לסוכן שלו"). מעלים את קובץ הסוכנים מחשבשבת
 * (gold-flow-hash-agents.csv), בוחרים לכל סוכן בחשבשבת את הסוכן שלו ב־GOLD FLOW (מוצע לפי השם), ומשייכים. ההתאמה בשרת.
 * סוכן פעיל בלי משתמש ב־GOLD FLOW — נרשם בכרטיס כ"סוכן חשבשבת" (בעלים 30.10: "לרשום על הלקוח את סוכן חשבשבת").
 */
import { useMemo, useState } from "react";
import { applyHashAgents, hashAsk, hashWait, previewHashAgents, type HashAgentsPreview } from "@/lib/mes/api";
import type { HashAnswers, HashKind } from "@/lib/mes/rules/hash-query";

const HOW: Record<"key" | "tax" | "name", string> = { key: "מס׳ לקוח", tax: "ח.פ.", name: "שם" };
/** בחירה לסוכן בחשבשבת: "" — לא לשייך, HASH_ONLY — רק סוכן חשבשבת בכרטיס, אחרת — משתמש ב־GOLD FLOW */
const HASH_ONLY = "hash";

export function HashAgentsPanel() {
  const [view, setView] = useState<HashAgentsPreview | null>(null);
  const [pick, setPick] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** פתיחת כרטיס ללקוחות של הסוכנים שנבחרו, שאין להם כרטיס כאן */
  const [createCards, setCreateCards] = useState(false);

  async function check(f: File | undefined) {
    if (!f) return;
    setMsg(null);
    setView(null);
    setBusy("קורא את הקובץ…");
    const res = await previewHashAgents({ data: { csv: await f.text() } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setView(res.data);
    setPick(Object.fromEntries(res.data.agents.map((a) => [a.no, a.suggestedUserId || HASH_ONLY])));
  }

  /** שאלה אחת לחשבשבת דרך הסוכן בשרת, כמו במסכי הדוחות */
  async function ask<K extends HashKind>(kind: K, params: Record<string, unknown>): Promise<HashAnswers[K]> {
    const started = Date.now();
    let got = await hashAsk({ data: { kind, params } });
    while (got.ok && !got.data.done && Date.now() - started < 120_000) got = await hashWait({ data: got.data.id });
    if (!got.ok) throw new Error(got.error);
    if (!got.data.done) throw new Error("חשבשבת לא ענתה. ייתכן שהשרת כבוי או שהסוכן בשרת לא רץ");
    return got.data.data as HashAnswers[K];
  }

  /**
   * משיכה ישירה מחשבשבת, בלי קובץ (בעלים 8.11). תשובה אחת מחזירה עד 400 לקוחות, אז שואלים לפי כל אות בשם ומאחדים לפי מפתח החשבון.
   */
  async function pull() {
    setMsg(null);
    setView(null);
    try {
      setBusy("מושך את רשימת הסוכנים מחשבשבת…");
      const { agents } = await ask("agents", {});
      const active = new Map(agents.map((a) => [a.no, a.active]));
      const seen = new Map<string, HashAnswers["customers"]["accounts"][number]>();
      const letters = ["", ..."אבגדהוזחטיכלמנסעפצקרשתabcdefghijklmnoprstuvwy0123456789"];
      for (const [i, q] of letters.entries()) {
        setBusy(`מושך לקוחות מחשבשבת… ${i + 1} מתוך ${letters.length} · ${seen.size} לקוחות`);
        for (const a of (await ask("customers", { q })).accounts) seen.set(a.key, a);
      }
      setBusy("משווה לכרטיסים…");
      const accounts = [...seen.values()].map((a) => ({ key: a.key, name: a.name, city: a.city, taxId: a.taxId, phone: a.phone, agentNo: a.agent, agentName: a.agentName, agentActive: active.get(a.agent) !== false, lastDoc: a.lastDate }));
      const res = await previewHashAgents({ data: { csv: "", accounts } });
      if (!res.ok) throw new Error(res.error);
      setView(res.data);
      setPick(Object.fromEntries(res.data.agents.map((a) => [a.no, a.suggestedUserId || HASH_ONLY])));
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "המשיכה מחשבשבת נכשלה" });
    } finally {
      setBusy("");
    }
  }

  const assignments = useMemo(() => {
    if (!view) return [];
    return view.rows
      .filter((r) => {
        const choice = pick[r.agentNo];
        if (!choice) return false;
        const user = choice === HASH_ONLY ? "" : choice;
        return r.currentHashAgentNo !== r.agentNo || (user && user !== r.currentUserId);
      })
      .map((r) => ({ customerId: r.customerId, agentUserId: pick[r.agentNo] === HASH_ONLY ? "" : pick[r.agentNo]!, hashAgentNo: r.agentNo, hashAgentName: r.agentName }));
  }, [view, pick]);
  const toCreate = (view?.missing ?? []).filter((c) => pick[c.agentNo]).map((c) => ({ ...c, agentUserId: pick[c.agentNo] === HASH_ONLY ? "" : pick[c.agentNo]! }));
  const replacing = view
    ? view.rows.filter((r) => pick[r.agentNo] && pick[r.agentNo] !== HASH_ONLY && r.currentUserId && pick[r.agentNo] !== r.currentUserId).length
    : 0;

  async function apply() {
    setBusy("משייך…");
    const res = await applyHashAgents({ data: { assignments, create: createCards ? toCreate : [] } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setMsg({ ok: true, text: `שויכו ${res.data.customers} לקוחות לסוכנים שלהם${res.data.created ? `, ונפתחו ${res.data.created} כרטיסים חדשים` : ""}.` });
    setView(null);
  }

  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label="סוכנים מחשבשבת">
      <h2 className="text-lg font-bold text-title">סוכנים מחשבשבת</h2>
      <p className="text-sm text-muted">
        מעלים את קובץ הסוכנים מחשבשבת (gold-flow-hash-agents.csv — נכתב בשרת חשבשבת, קריאה בלבד). כל לקוח שנמצא בחשבשבת (לפי מס׳ לקוח, ח.פ. או שם)
        מקבל בכרטיס את הסוכן שלו שם, ומשויך לסוכן שבחרתם ב־GOLD FLOW. סוכן בלי משתמש ב־GOLD FLOW — נרשם בכרטיס כסוכן חשבשבת; כשתוסיפו
        אותו כמנהל מכירות בעובדים ומנהלים, מעלים את הקובץ שוב ובוחרים אותו.
      </p>
      <label className="grid max-w-md gap-0.5 text-xs text-muted">
        קובץ הסוכנים (CSV)
        <input type="file" accept=".csv,text/csv" className="text-sm" aria-label="קובץ הסוכנים מחשבשבת" disabled={Boolean(busy)} onChange={(e) => void check(e.target.files?.[0])} />
      </label>
      <button type="button" className="h-10 w-fit rounded-lg bg-action px-4 text-sm font-semibold text-title disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void pull()}>
        משיכה ישירה מחשבשבת
      </button>
      {busy ? (
        <p className="text-sm text-muted" role="status">
          {busy}
        </p>
      ) : null}
      {msg ? (
        <p className={`text-sm font-semibold ${msg.ok ? "text-run-ink" : "text-late-ink"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
      {view ? (
        <div className="grid gap-2" aria-label="שיוך הסוכנים">
          <p className="text-sm">
            במערכת {view.customers} לקוחות; נמצאו בחשבשבת {view.matched}, מהם <b>{view.rows.length} עם סוכן</b> ו־{view.noAgent} בלי סוכן.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-xs text-muted">
                  <th className="p-1 text-start">סוכן בחשבשבת</th>
                  <th className="p-1 text-start">לקוחות שם</th>
                  <th className="p-1 text-start">נמצאו כאן</th>
                  <th className="p-1 text-start">הסוכן ב־GOLD FLOW</th>
                </tr>
              </thead>
              <tbody>
                {view.agents.map((a) => {
                  const mine = view.rows.filter((r) => r.agentNo === a.no);
                  return (
                    <tr key={a.no} className="border-t border-line align-top">
                      <td className="p-1">
                        <span className="font-semibold">{a.name}</span> <span className="text-xs text-muted">({a.no})</span>
                        {a.active ? null : <span className="ms-1 rounded bg-late/15 px-1 text-xs text-late-ink">לא פעיל בחשבשבת</span>}
                        {mine.length ? (
                          <details className="mt-0.5 text-xs text-muted">
                            <summary className="cursor-pointer">הלקוחות</summary>
                            <p>{mine.map((r) => `${r.name} (${HOW[r.how]})`).join(" · ")}</p>
                          </details>
                        ) : null}
                      </td>
                      <td className="p-1 tabular-nums">{a.accounts}</td>
                      <td className="p-1 tabular-nums">{a.cards}</td>
                      <td className="p-1">
                        <select
                          className="h-9 rounded-md border border-line bg-card px-1"
                          value={pick[a.no] ?? ""}
                          onChange={(e) => setPick((cur) => ({ ...cur, [a.no]: e.target.value }))}
                          aria-label={`הסוכן ב־GOLD FLOW ל${a.name}`}
                          disabled={!a.accounts}
                        >
                          <option value="">לא לשייך</option>
                          <option value={HASH_ONLY}>סוכן חשבשבת בלבד (בלי משתמש)</option>
                          {view.users.map((u) => (
                            <option key={u.userId} value={u.userId}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {view.missing.length ? (
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="size-5" checked={createCards} onChange={(e) => setCreateCards(e.target.checked)} />
              לפתוח כרטיס ללקוחות שאין להם כרטיס כאן ({toCreate.length})
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="h-10 rounded-md bg-action px-4 text-sm font-bold text-header disabled:opacity-50" disabled={!assignments.length || Boolean(busy)} onClick={() => void apply()}>
              שיוך {assignments.length} לקוחות
            </button>
            {replacing ? <span className="text-xs text-muted">מהם {replacing} עם סוכן אחר היום — יוחלף</span> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
