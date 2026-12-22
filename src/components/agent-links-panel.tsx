/**
 * ניהול → מחירון → קישורי סוכנים (בעלים, 22.10.2026): קישור לדף התמחור לסוכן שטח (/p/<קוד>). לכל קישור — שם (הסוכן),
 * מרווח על העלות (ברירת מחדל 10%: "מוצג עם +10% כרגע") ותוקף. הקישור המלא מוצג פעם אחת, מיד אחרי היצירה (נשמר רק
 * הגיבוב שלו) — מעתיקים או שולחים בוואטסאפ. ביטול סוגר אותו מיד. המחירים בדף — מהמחירון שמעל.
 * העובד (בעלים 25.10: "האם הסוכן הוא חלק ממצבת העובדים? — בצע קישור"): לכל קישור המנהל במפעל שהוא הסוכן — ההצעות מהדף
 * על שמו, והכרטיס שלו בעובדים מראה "סוכן שטח".
 */
import { useEffect, useState } from "react";
import { createAgentLink, listAgentLinks, listAgentStaff, revokeAgentLink, setAgentLinkMargin, setAgentLinkMember, type AgentLink } from "@/lib/mes/api/agent";
import { AGENT_DEFAULT_MARGIN, AGENT_LIMITS } from "@/lib/mes/rules/agent";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";

const FIELD = "h-10 w-full min-w-0 rounded-md border border-line bg-card px-2 text-sm text-ink outline-none focus:border-action";

export function AgentLinksPanel() {
  const [links, setLinks] = useState<AgentLink[] | null>(null);
  const [form, setForm] = useState({ name: "", memberId: "", margin: String(AGENT_DEFAULT_MARGIN), days: "" });
  const [staff, setStaff] = useState<{ userId: string; name: string }[]>([]);
  const [fresh, setFresh] = useState<{ name: string; url: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await listAgentLinks();
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setLinks(res.data);
  }
  useEffect(() => {
    void load();
    void listAgentStaff().then((res) => res.ok && setStaff(res.data));
  }, []);

  async function create() {
    setMsg(null);
    setBusy(true);
    const res = await createAgentLink({ data: { name: form.name, memberId: form.memberId, marginPct: form.margin, days: Number(form.days) || 0 } });
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setFresh({ name: form.name || staff.find((p) => p.userId === form.memberId)?.name || "", url: `${window.location.origin}/p/${res.data.token}` });
    setForm({ name: "", memberId: "", margin: String(AGENT_DEFAULT_MARGIN), days: "" });
    void load();
  }

  async function revoke(link: AgentLink) {
    if (!window.confirm(`לבטל את הקישור "${link.name}"? מי שמחזיק אותו לא יוכל לתמחר.`)) return;
    const res = await revokeAgentLink({ data: { id: link.id } });
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    void load();
  }

  async function member(link: AgentLink, memberId: string) {
    const res = await setAgentLinkMember({ data: { id: link.id, memberId } });
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    const who = staff.find((p) => p.userId === memberId)?.name;
    setMsg({ ok: true, text: who ? `הקישור "${link.name}" מקושר ל${who} — ההצעות מהדף על שמו` : `הקישור "${link.name}" בלי עובד` });
    void load();
  }

  async function margin(link: AgentLink, value: string) {
    if (value.trim() === "" || Number(value) === link.marginPct) return;
    const res = await setAgentLinkMargin({ data: { id: link.id, marginPct: value } });
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    void load();
  }

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-3" aria-label="קישורי סוכנים">
      <div>
        <h3 className="font-bold text-title">קישורי סוכנים</h3>
        <p className="text-sm text-muted">
          לכל סוכן קישור משלו לדף התמחור בטלפון: צילום קופסה, חומר, צבעים וגימורים — ומחיר לכל כמות. הבחירות בדף (סוגי למינציה, UV …) הן
          הבחירות של התחנות בלשונית "תחנות ובחירות". עד {AGENT_LIMITS.photo} צילומים ליום לכל קישור.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_12rem_8rem_8rem_auto] sm:items-end">
        <label className="grid gap-0.5 text-xs text-muted">
          שם (הסוכן)
          <input className={FIELD} aria-label="שם הקישור" placeholder="ריק = שם העובד" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="grid gap-0.5 text-xs text-muted">
          העובד (הסוכן במפעל)
          <select className={FIELD} aria-label="עובד לקישור החדש" value={form.memberId} onChange={(e) => setForm({ ...form, memberId: e.target.value })}>
            <option value="">— בלי עובד —</option>
            {staff.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-0.5 text-xs text-muted">
          מרווח על העלות (%)
          <input className={FIELD} inputMode="decimal" aria-label="מרווח" value={form.margin} onChange={(e) => setForm({ ...form, margin: e.target.value })} />
        </label>
        <label className="grid gap-0.5 text-xs text-muted">
          תוקף (ימים, ריק = בלי)
          <input className={FIELD} inputMode="numeric" aria-label="תוקף בימים" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} />
        </label>
        <button type="button" disabled={busy} className="h-10 rounded-md bg-action px-4 text-sm font-semibold text-white disabled:opacity-50" onClick={() => void create()}>
          קישור חדש
        </button>
      </div>
      {msg ? (
        <p className={`text-sm ${msg.ok ? "text-run-ink" : "font-semibold text-late-ink"}`} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      ) : null}
      {fresh ? (
        <div className="grid gap-2 rounded-lg border border-action bg-action-tint p-3" aria-label="הקישור החדש">
          <p className="text-sm font-semibold">הקישור של {fresh.name} — מוצג רק עכשיו. מעתיקים או שולחים לסוכן:</p>
          <input readOnly dir="ltr" className={FIELD} aria-label="כתובת הקישור" value={fresh.url} onFocus={(e) => e.target.select()} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="h-9 rounded-md border border-line bg-card px-3 text-sm font-semibold" onClick={() => void navigator.clipboard?.writeText(fresh.url)}>
              העתקה
            </button>
            <a className="grid h-9 place-items-center rounded-md border border-line bg-card px-3 text-sm font-semibold" href={`https://wa.me/?text=${encodeURIComponent(`מחשבון האריזות של GoldLetter: ${fresh.url}`)}`} target="_blank" rel="noreferrer">
              שליחה בוואטסאפ
            </a>
            <button type="button" className="h-9 px-3 text-sm text-muted" onClick={() => setFresh(null)}>
              סגירה
            </button>
          </div>
        </div>
      ) : null}
      {links?.length ? (
        <table className="w-full text-sm" aria-label="הקישורים">
          <thead>
            <tr className="text-start text-xs text-muted">
              <th className="py-1 text-start">שם</th>
              <th className="py-1 text-start">עובד</th>
              <th className="py-1 text-start">מרווח</th>
              <th className="py-1 text-start">נוצר</th>
              <th className="py-1 text-start">שימוש אחרון</th>
              <th className="py-1 text-start">היום</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {links.map((l) => {
              const expired = l.expiresAt ? new Date(l.expiresAt).getTime() < Date.now() : false;
              return (
                <tr key={l.id} className={`border-t border-line ${l.revoked || expired ? "text-muted" : ""}`}>
                  <td className="py-1.5">
                    {l.name}
                    {l.revoked ? " · בוטל" : expired ? " · פג" : l.expiresAt ? ` · עד ${fmtDate(l.expiresAt)}` : ""}
                  </td>
                  <td className="py-1.5">
                    {l.revoked ? (
                      l.memberName || "—"
                    ) : (
                      <select className={FIELD} aria-label={`עובד ${l.name}`} value={l.memberId} onChange={(e) => void member(l, e.target.value)}>
                          <option value="">— בלי עובד —</option>
                          {staff.map((p) => (
                            <option key={p.userId} value={p.userId}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                    )}
                  </td>
                  <td className="py-1.5">
                    {l.revoked ? (
                      `${l.marginPct}%`
                    ) : (
                      <input className={`${FIELD} h-8 w-20`} inputMode="decimal" aria-label={`מרווח ${l.name}`} defaultValue={String(l.marginPct)} onBlur={(e) => void margin(l, e.target.value)} />
                    )}
                  </td>
                  <td className="py-1.5">
                    {fmtDate(l.createdAt)} · {l.createdBy}
                  </td>
                  <td className="py-1.5">{l.lastUsedAt ? fmtDateTime(l.lastUsedAt) : "—"}</td>
                  <td className="py-1.5">{l.usesToday || "—"}</td>
                  <td className="py-1.5 text-end">
                    {l.revoked ? null : (
                      <button type="button" className="text-sm font-semibold text-late-ink" onClick={() => void revoke(l)}>
                        ביטול
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : links ? (
        <p className="text-sm text-muted">אין עדיין קישורים.</p>
      ) : null}
    </section>
  );
}
