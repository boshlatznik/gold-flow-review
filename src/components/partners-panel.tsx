/**
 * ספקים ולקוחות (ניהול): מי שולח לנו מיילים ומה התפקיד שלו — כדי שהקליטה תשאל את ה־AI את השאלה הנכונה, או לא תשאל בכלל.
 * • בדיקת קליטה: כל מייל מה־Gmail מ־14 הימים האחרונים, פעם אחת (עותקים מכמה תיבות — בשורה אחת), עובר את הניתוב החדש;
 *   הזמנה — גם נקראת. המנהל מאשר או מתקן, והתיקון מלמד (תפקיד השולח, דוגמה לשער). הורדה כקובץ (CSV ל־Excel).
 * • הרשימות: ספק בלבד / לקוח וגם ספק / לקוח בלבד — שם, ח.פ., דומיינים ואנשי הקשר שמתכתבים איתנו.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { listPartners, listRouteMails, reviewRoute, routeOneMail, setPartnerActive, savePartner, type PartnerRow, type RouteMail } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { batchConfirmKey, runBatch } from "@/lib/batch-run";
import { useT } from "@/lib/i18n";

const ROLE: Record<string, string> = { customer: "לקוח בלבד", supplier: "ספק בלבד", both: "לקוח וגם ספק" };
const DECISION: Record<string, string> = { order: "הזמנה", not_order: "לא הזמנה", supplier: "שרשור מספק" };
const QUESTION: Record<string, string> = { none: "בלי AI", full: "שאלה מלאה (שולח לא מוכר)", direction: "שאלת כיוון", topic: "הזמנה או נושא אחר" };
const REVIEW: [string, string][] = [
  ["ok", "נכון"],
  ["order", "זו הזמנה"],
  ["other_topic", "לקוח — נושא אחר"],
  ["not_order", "לא הזמנה"],
  ["supplier", "השולח ספק"],
  ["both", "לקוח וגם ספק"],
];
const REVIEW_LABEL = Object.fromEntries(REVIEW);

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** הדוח כקובץ ל־Excel (עברית: UTF-8 עם BOM) */
function downloadReport(mails: RouteMail[]) {
  const head = ["תאריך", "נושא", "עותקים", "מאת", "השולח המקורי", "ברשימה", "תפקיד", "שאלה ל־AI", "החלטה", "סיבה", "נלמד", "לקוח", "ח.פ.", "מספר הזמנה", "שורות", "שורה ראשונה", "קובץ", "אישור / תיקון", "הערה"];
  const rows = mails.flatMap((m) => {
    const r = m.route;
    const base = [
      fmtDateTime(m.received),
      m.subject,
      m.copies.length,
      m.copies.map((c) => c.from).join(" | "),
      r?.sender ?? "",
      r?.partner ?? "",
      r?.role ? ROLE[r.role] : "",
      r ? QUESTION[r.question] ?? r.question : "",
      r ? DECISION[r.decision] ?? r.decision : "לא נבדק",
      r?.reason ?? "",
      r?.learned.join(" · ") ?? "",
    ];
    const review = [r?.review ? REVIEW_LABEL[r.review] ?? r.review : "", r?.reviewNote ?? ""];
    const orders = r?.orders.length ? r.orders : [null];
    return orders.map((o) => [...base, o?.customer ?? "", o?.taxId ?? "", o?.orderNo ?? "", o ? o.lines : "", o?.first ?? "", o?.file || o?.error || "", ...review]);
  });
  const text = "﻿" + [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `בדיקת-קליטה-${israelYmd()}.csv`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function PartnersPanel() {
  const [mails, setMails] = useState<RouteMail[] | null>(null);
  const [partners, setPartners] = useState<PartnerRow[] | null>(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Partial<PartnerRow> | null>(null);
  const { t } = useT();
  /** דגל העצירה: נבדק לפני כל מייל. כפתור "עצור" ויציאה מהמסך מדליקים אותו */
  const stop = useRef(false);
  const [stopping, setStopping] = useState(false);
  const [stoppedNote, setStoppedNote] = useState("");

  async function load() {
    const [m, p] = await Promise.all([listRouteMails(), listPartners()]);
    if (m.ok) setMails(m.data);
    else setError(m.error);
    if (p.ok) setPartners(p.data);
    else setError(p.error);
  }
  useEffect(() => {
    void load();
    return () => {
      stop.current = true;
    };
  }, []);

  const replace = (m: RouteMail) => setMails((cur) => (cur ?? []).map((x) => (x.key === m.key ? m : x)));

  /** new — מה שלא נבדק · all — הכל · רשימת מפתחות — רק המיילים האלה (אחרי תיקון ברשימות) */
  async function runAll(only: "new" | "all" | string[]) {
    const keys = Array.isArray(only) ? only : (mails ?? []).filter((m) => only === "all" || !m.route).map((m) => m.key);
    if (!keys.length) return;
    // כל בדיקה היא קריאת AI שעולה קרדיט — מאשרים לפני ההתחלה (בדיקה בודדת של מייל אחד — בלי חלון)
    if (!Array.isArray(only) && !window.confirm(t(batchConfirmKey(keys.length), { n: keys.length }))) return;
    stop.current = false;
    setStopping(false);
    setStoppedNote("");
    setBusy(true);
    const res = await runBatch(keys, stop, async (key) => {
      setRunning([key]);
      const r = await routeOneMail({ data: key }).catch(() => null);
      if (r?.ok) replace(r.data);
      else if (r) setError(r.error);
    });
    setRunning([]);
    setBusy(false);
    setStopping(false);
    if (res.stopped) setStoppedNote(t("batch.stoppedAfter", { n: res.done, m: res.total }));
    const p = await listPartners();
    if (p.ok) setPartners(p.data);
  }

  async function review(m: RouteMail, verdict: string) {
    const note = verdict === "ok" ? "" : (window.prompt("הערה (לא חובה)", "") ?? "");
    const partnerName = verdict === "supplier" || verdict === "both" ? (window.prompt("שם החברה (ריק — לפי מה שזוהה / הדומיין)", m.route?.partner ?? "") ?? "") : "";
    const res = await reviewRoute({ data: { key: m.key, verdict, note, partnerName } });
    if (res.ok) {
      replace(res.data);
      const p = await listPartners();
      if (p.ok) setPartners(p.data);
    } else setError(res.error);
  }

  async function setActive(p: PartnerRow, active: boolean) {
    const res = await setPartnerActive({ data: { id: p.id, active } });
    if (res.ok) setPartners(res.data);
    else setError(res.error);
  }

  async function save() {
    if (!editing) return;
    const res = await savePartner({ data: { id: editing.id ?? "", name: editing.name ?? "", role: editing.role ?? "customer", taxId: editing.taxId ?? "", domains: editing.domains ?? "" } });
    if (res.ok) {
      setPartners(res.data);
      setEditing(null);
    } else setError(res.error);
  }

  const counts = useMemo(() => {
    const c = { done: 0, order: 0, notOrder: 0, supplier: 0, reviewed: 0, copies: 0 };
    for (const m of mails ?? []) {
      c.copies += m.copies.length - 1;
      if (!m.route) continue;
      c.done++;
      if (m.route.decision === "order") c.order++;
      else if (m.route.decision === "supplier") c.supplier++;
      else c.notOrder++;
      if (m.route.review) c.reviewed++;
    }
    return c;
  }, [mails]);

  return (
    <section className="grid gap-4 rounded-xl border border-line bg-card p-4" aria-label="ספקים ולקוחות">
      <div>
        <h2 className="text-lg font-bold">ספקים ולקוחות</h2>
        <p className="text-sm text-muted">
          מי שולח לנו מיילים ומה התפקיד שלו. ספק בלבד — שרשור ממנו לא נבדק כהזמנה. לקוח וגם ספק — בודקים את הכיוון של המסמך. לקוח בלבד — בודקים אם זו הזמנה או נושא אחר.
        </p>
      </div>
      {error ? <Note text={error} /> : null}

      <div className="grid gap-2 rounded-lg border border-line p-3" aria-label="בדיקת קליטה">
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 font-semibold">
            בדיקת קליטה — {heNum(mails?.length ?? 0)} מיילים (14 יום){counts.copies ? ` · ${heNum(counts.copies)} עותקים אוחדו` : ""}
          </p>
          <BarButton disabled={busy || !mails?.length} onClick={() => void runAll("new")}>
            בדיקה של מה שלא נבדק
          </BarButton>
          <BarButton disabled={busy || !mails?.length} onClick={() => void runAll("all")}>
            בדיקה מחדש של הכל
          </BarButton>
          {busy ? (
            <BarButton
              disabled={stopping}
              onClick={() => {
                stop.current = true;
                setStopping(true);
              }}
            >
              {stopping ? t("batch.stopping") : t("batch.stop")}
            </BarButton>
          ) : null}
          <BarButton disabled={!mails?.length} onClick={() => downloadReport(mails ?? [])}>
            הורדת הדוח
          </BarButton>
        </div>
        {stoppedNote ? <p className="text-sm font-semibold text-hold-ink">{stoppedNote}</p> : null}
        <p className="text-sm text-muted">
          נבדקו {heNum(counts.done)} · הזמנות {heNum(counts.order)} · לא הזמנה {heNum(counts.notOrder)} · שרשור מספק {heNum(counts.supplier)} · אושרו / תוקנו {heNum(counts.reviewed)}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="text-muted">
              <tr>
                <th className="text-start">התקבל</th>
                <th className="text-start">נושא</th>
                <th className="text-start">שולח</th>
                <th className="text-start">ברשימה</th>
                <th className="text-start">החלטה</th>
                <th className="text-start">מה נקרא</th>
                <th className="text-start">אישור / תיקון</th>
              </tr>
            </thead>
            <tbody>
              {(mails ?? []).map((m) => {
                const r = m.route;
                return (
                  <tr key={m.key} className="border-t border-line align-top" aria-label={`מייל · ${m.subject}`}>
                    <td className="whitespace-nowrap">{fmtDateTime(m.received)}</td>
                    <td className="max-w-64">
                      <bdi>{m.subject || "(בלי נושא)"}</bdi>
                      {m.files.length ? <div className="text-xs text-muted">{m.files.join(" · ")}</div> : null}
                      {m.filesMissing ? <div className="text-xs text-hold-ink">הקובץ לא נשמר (סומן לא הזמנה) — לפי השולח והגוף</div> : null}
                    </td>
                    <td>
                      <bdi dir="ltr">{r?.sender || m.copies[0]?.from}</bdi>
                      {m.copies.length > 1 ? (
                        <div className="text-xs text-muted" title={m.copies.map((c) => c.from).join("\n")}>
                          עוד {heNum(m.copies.length - 1)} עותקים: <bdi dir="ltr">{m.copies.slice(1).map((c) => c.from).join(", ")}</bdi>
                        </div>
                      ) : null}
                    </td>
                    <td>{r?.partner ? `${r.partner} · ${ROLE[r.role] ?? ""}` : r ? <span className="text-muted">לא ברשימה</span> : null}</td>
                    <td className="max-w-72">
                      {running.includes(m.key) ? (
                        <span className="text-muted">בודק…</span>
                      ) : r ? (
                        <>
                          <span className={`font-semibold ${r.decision === "order" ? "text-run-ink" : ""}`}>{DECISION[r.decision] ?? r.decision}</span>
                          <span className="text-xs text-muted"> · {QUESTION[r.question] ?? r.question}</span>
                          <div className="text-xs">{r.reason}</div>
                          {r.learned.length ? <div className="text-xs text-muted">נלמד: {r.learned.join(" · ")}</div> : null}
                        </>
                      ) : (
                        <span className="text-muted">לא נבדק</span>
                      )}
                    </td>
                    <td className="max-w-72 text-xs">
                      {r?.orders.map((o, i) => (
                        <div key={i}>
                          {o.error ? (
                            <span className="text-hold-ink">{o.error}</span>
                          ) : (
                            <>
                              {o.customer || "—"}
                              {o.taxId ? ` · ${o.taxId}` : ""} · הזמנה {o.orderNo || "—"} · {heNum(o.lines)} שורות
                              {o.first ? <div className="text-muted">{o.first}</div> : null}
                            </>
                          )}
                        </div>
                      ))}
                    </td>
                    <td>
                      {r ? (
                        <div className="flex flex-wrap gap-1">
                          {REVIEW.map(([v, label]) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => void review(m, v)}
                              className={`rounded border px-1.5 py-0.5 text-xs ${r.review === v ? "border-header bg-header text-white" : "border-line"}`}
                            >
                              {label}
                            </button>
                          ))}
                          {r.review ? (
                            <div className="w-full text-xs text-muted">
                              {r.reviewedBy}
                              {r.reviewNote ? ` · ${r.reviewNote}` : ""}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <button type="button" disabled={busy} onClick={() => void runAll([m.key])} className="mt-1 text-xs text-action-ink underline">
                        בדיקה שוב
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-3" aria-label="הרשימות">
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 font-semibold">הרשימות</p>
          <BarButton onClick={() => setEditing({ role: "supplier", name: "", taxId: "", domains: "" })}>הוספה</BarButton>
        </div>
        {editing ? (
          <div className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-3" aria-label="עריכת שותף">
            <label className="grid text-sm">
              שם
              <input className="rounded border border-line px-2 py-1" value={editing.name ?? ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <label className="grid text-sm">
              תפקיד
              <select className="rounded border border-line px-2 py-1" value={editing.role ?? "customer"} onChange={(e) => setEditing({ ...editing, role: e.target.value as PartnerRow["role"] })}>
                {Object.entries(ROLE).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid text-sm">
              ח.פ.
              <input className="w-32 rounded border border-line px-2 py-1" dir="ltr" value={editing.taxId ?? ""} onChange={(e) => setEditing({ ...editing, taxId: e.target.value })} />
            </label>
            <label className="grid text-sm">
              דומיינים, או כתובת מלאה לשולח מ־gmail (מופרדים בפסיק)
              <input className="w-64 rounded border border-line px-2 py-1" dir="ltr" value={editing.domains ?? ""} onChange={(e) => setEditing({ ...editing, domains: e.target.value })} />
            </label>
            <BarButton onClick={() => void save()}>שמירה</BarButton>
            <BarButton onClick={() => setEditing(null)}>ביטול</BarButton>
          </div>
        ) : null}
        {(["supplier", "both", "customer"] as const).map((role) => {
          const list = (partners ?? []).filter((p) => p.role === role && p.active);
          return (
            <div key={role} className="grid gap-1 rounded-lg border border-line p-3" aria-label={ROLE[role]}>
              <p className="font-semibold">
                {ROLE[role]} ({heNum(list.length)})
              </p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[800px] text-sm">
                  <tbody>
                    {list.map((p) => (
                      <tr key={p.id} className="border-t border-line align-top">
                        <td className="font-semibold">{p.name}</td>
                        <td dir="ltr" className="text-start">
                          {p.taxId}
                        </td>
                        <td dir="ltr" className="text-start text-xs">
                          {p.domains}
                        </td>
                        <td className="text-xs">
                          {p.contacts.map((c) => (
                            <div key={c.email}>
                              <bdi dir="ltr">{c.email}</bdi>
                              {c.name ? ` · ${c.name}` : ""} · {heNum(c.mails)} מיילים{c.lastSeen ? ` · ${fmtDateTime(c.lastSeen)}` : ""}
                            </div>
                          ))}
                        </td>
                        <td className="text-xs text-muted">{p.decidedBy === "manager" ? "נקבע ידנית" : p.decidedBy}</td>
                        <td>
                          <button type="button" className="text-xs text-action-ink underline" onClick={() => setEditing(p)}>
                            עריכה
                          </button>
                          <button type="button" className="ms-2 text-xs text-action-ink underline" aria-label={`השבתת ${p.name}`} onClick={() => void setActive(p, false)}>
                            השבתה
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
        {(partners ?? []).some((p) => !p.active) ? (
          <div className="grid gap-1 rounded-lg border border-line p-3" aria-label="מושבתים">
            <p className="font-semibold">מושבתים ({heNum((partners ?? []).filter((p) => !p.active).length)})</p>
            {(partners ?? [])
              .filter((p) => !p.active)
              .map((p) => (
                <div key={p.id} className="flex flex-wrap items-center gap-2 border-t border-line py-1 text-sm">
                  <span className="font-semibold">{p.name}</span>
                  <span className="text-xs text-muted">{ROLE[p.role]}</span>
                  <button type="button" className="text-xs text-action-ink underline" aria-label={`הפעלת ${p.name}`} onClick={() => void setActive(p, true)}>
                    הפעלה
                  </button>
                </div>
              ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
