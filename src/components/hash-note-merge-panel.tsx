/**
 * הגדרות → חשבשבת → איחוד מסמכי H של אותה תעודה בחשבשבת (בעלים 3.11.2026). מעלים את הקובץ, רואים מה מתאחד ומה נשאר לבעלים
 * ולמה, ומחילים. כל איחוד אפשר להחזיר מהיומן שמתחת (api/hash-note-merge.ts). בעלים בלבד.
 */
import { useEffect, useState } from "react";
import { hashNoteMerge, hashNoteMergeLog, hashNoteMergeUndo, type NoteMergeEntry, type NoteMergeLine } from "@/lib/mes/api";

const ACTION: Record<NoteMergeLine["action"], string> = { merge: "מתאחד", done: "כבר אוחד", alone: "אין מה לאחד", blocked: "נשאר לבדיקה" };

export function HashNoteMergePanel() {
  const [input, setInput] = useState<unknown>(null);
  const [lines, setLines] = useState<NoteMergeLine[]>([]);
  const [filled, setFilled] = useState(0);
  const [log, setLog] = useState<NoteMergeEntry[]>([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = () => void hashNoteMergeLog().then((r) => (r.ok ? setLog(r.data) : setMsg({ ok: false, text: r.error })));
  useEffect(reload, []);

  async function check(f: File | undefined) {
    if (!f) return;
    setMsg(null);
    setInput(null);
    setLines([]);
    let parsed: { notes?: unknown[]; details?: unknown[] };
    try {
      parsed = JSON.parse((await f.text()).replace(/^\uFEFF/, "")) as typeof parsed;
    } catch {
      return setMsg({ ok: false, text: "זה לא קובץ איחוד" });
    }
    setBusy("בודק…");
    const res = await hashNoteMerge({ data: { apply: false, notes: parsed.notes ?? [], details: parsed.details ?? [] } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    setInput(parsed);
    setLines(res.data.lines);
    setFilled(res.data.detailsFilled);
  }

  async function apply() {
    const parsed = input as { notes?: unknown[]; details?: unknown[] } | null;
    if (!parsed) return;
    setBusy("מאחד…");
    const res = await hashNoteMerge({ data: { apply: true, notes: parsed.notes ?? [], details: parsed.details ?? [] } });
    setBusy("");
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    const count = (a: NoteMergeLine["action"]) => res.data.lines.filter((l) => l.action === a).length;
    setMsg({ ok: true, text: `אוחדו ${count("merge")} תעודות. נשארו לבדיקה ${count("blocked")}. פרטים נוספו ל־${res.data.detailsFilled} שורות במסמכים אחרים.` });
    setLines(res.data.lines);
    setInput(null);
    reload();
  }

  async function undo(entry: NoteMergeEntry) {
    if (!window.confirm(entry.note ? `להחזיר את האיחוד של תעודה ${entry.note}? המסמכים המקוריים יחזרו.` : "להחזיר את מילוי הפרטים?")) return;
    setBusy("מחזיר…");
    const res = await hashNoteMergeUndo({ data: entry.id });
    setBusy("");
    setMsg(res.ok ? { ok: true, text: entry.note ? `האיחוד של תעודה ${entry.note} הוחזר` : "מילוי הפרטים הוחזר" } : { ok: false, text: res.error });
    reload();
  }

  const todo = lines.filter((l) => l.action === "merge").length;

  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label="איחוד מסמכים של אותה תעודה בחשבשבת">
      <h2 className="text-lg font-bold text-title">איחוד מסמכים של אותה תעודה בחשבשבת</h2>
      <p className="text-sm text-muted">
        תעודה אחת בחשבשבת עם כמה שורות נרשמה כאן כמסמך לכל פקע. מעלים את הקובץ ורואים מה מתאחד. הכמויות והמלאי לא משתנים, ושום דבר לא נשלח לחשבשבת.
      </p>
      <input type="file" accept=".json,application/json" aria-label="קובץ איחוד" onChange={(e) => void check(e.target.files?.[0])} />
      {busy ? <p className="text-sm text-muted">{busy}</p> : null}
      {msg ? <p className={msg.ok ? "text-sm font-semibold text-emerald-700" : "text-sm font-semibold text-red-700"}>{msg.text}</p> : null}
      {lines.length ? (
        <div className="max-h-96 overflow-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="p-2 text-start">תעודה</th>
                <th className="p-2 text-start">לקוח</th>
                <th className="p-2 text-start">מסמכים</th>
                <th className="p-2 text-start">שורות</th>
                <th className="p-2 text-start">מה קורה</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.note} className="border-t border-line align-top">
                  <td className="p-2 font-semibold">{l.note}</td>
                  <td className="p-2">{l.customer}</td>
                  <td className="p-2">{l.docs.join(", ")}</td>
                  <td className="p-2">
                    {l.lines.map((x) => (
                      <span key={x.jobNo} className="block">
                        {x.jobNo} · {x.qty.toLocaleString("he-IL")} {x.details ? `· ${x.details}` : ""}
                      </span>
                    ))}
                    {l.extra.map((x) => (
                      <span key={`${x.key}-${x.qty}-${x.details}`} className="block text-muted">
                        רק בחשבשבת: {x.key} · {x.qty.toLocaleString("he-IL")} {x.details ? `· ${x.details}` : ""}
                      </span>
                    ))}
                  </td>
                  <td className="p-2">
                    {ACTION[l.action]}
                    {l.docNo && l.action === "merge" ? ` ל־${l.docNo}` : ""}
                    {l.action === "blocked" ? <span className="block text-xs text-red-700">{l.reason}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {input && filled ? <p className="text-sm text-muted">פרטים מחשבשבת יתווספו גם ל־{filled.toLocaleString("he-IL")} שורות במסמכים שלא מתאחדים.</p> : null}
      {input && (todo || filled) ? (
        <button type="button" className="h-10 justify-self-start rounded-md bg-action px-4 text-sm font-bold text-header disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void apply()}>
          {todo ? `איחוד ${todo} תעודות` : "הוספת הפרטים"}
        </button>
      ) : null}
      {log.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">יומן ואפשרות החזרה ({log.length})</summary>
          <ul className="mt-2 grid gap-1">
            {log.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-2 border-t border-line py-1">
                <span className="font-semibold">{e.note ? `${e.docNo}` : "פרטים בלבד"}</span>
                <span className="text-muted">
                  פקעות {e.jobs} · {e.by}
                </span>
                {e.undoneAt ? (
                  <span className="text-muted">הוחזר · {e.undoneBy}</span>
                ) : (
                  <button type="button" className="rounded border border-line px-2 py-0.5 text-xs font-semibold" disabled={Boolean(busy)} onClick={() => void undo(e)}>
                    להחזיר
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
