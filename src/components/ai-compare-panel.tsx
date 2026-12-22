/**
 * השוואת מודלים לקריאת הזמנות: קבצים שמעלים (כמו גרירה למסך פתיחת ההזמנה) והזמנות שהגיעו ב־Gmail.
 * כל הזמנה נקראת בכל מודל (וגם בקריאה המהירה בלי AI); לכל אחת — ציון, זמן ומה נקרא. במייל — גם מה שנקלט אז,
 * ומה שונה בינו לבין קריאה כמו במסך. למטה: סיכום לכל מודל, והמודל שנבחר לכל לקוח / פורמט (נשמר ונלמד).
 */
import { useEffect, useMemo, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { compareMailOrder, compareUploadedOrder, listCompareSources, type CompareSource, type OrderFormatRow } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { fmtDateTime } from "@/lib/mes/rules/dates";

type Result = Awaited<ReturnType<typeof compareUploadedOrder>> extends { ok: true; data: infer D } | { ok: false; error: string } ? D : never;
type Row = { key: string; title: string; result?: Result; error?: string; running?: boolean };

const PATH: Record<string, string> = { quick: "נקרא בלי AI", "ai-text": "AI מטקסט", "ai-scan": "AI מסריקה", "mail-body": "גוף מייל", "not-order": "לא הזמנה" };

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("read"));
    r.readAsDataURL(file);
  });
}

export function AiComparePanel() {
  const [sources, setSources] = useState<{ route: string; gatewayRefusal: string; models: string[]; mail: CompareSource[]; formats: OrderFormatRow[] } | null>(null);
  const [error, setError] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [pickedMail, setPickedMail] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await listCompareSources();
    if (!res.ok) setError(res.error);
    else {
      setSources(res.data);
      setPickedMail(new Set(res.data.mail.map((m) => m.id)));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  async function run(jobs: { key: string; title: string; go: () => ReturnType<typeof compareUploadedOrder> }[]) {
    setBusy(true);
    setRows((cur) => [...jobs.map((j) => ({ key: j.key, title: j.title, running: true })), ...cur.filter((r) => !jobs.some((j) => j.key === r.key))]);
    // אחת אחרי השנייה: כל הזמנה נקראת בכל המודלים במקביל, עד דקה וחצי
    for (const j of jobs) {
      try {
        const res = await j.go();
        setRows((cur) => cur.map((r) => (r.key === j.key ? { key: j.key, title: j.title, ...(res.ok ? { result: res.data } : { error: res.error }) } : r)));
      } catch {
        setRows((cur) => cur.map((r) => (r.key === j.key ? { key: j.key, title: j.title, error: "נכשל" } : r)));
      }
    }
    setBusy(false);
    void load();
  }

  const runFiles = () =>
    run(
      files.map((f) => ({
        key: `file:${f.name}:${f.size}`,
        title: f.name,
        go: async () => compareUploadedOrder({ data: { name: f.name, mime: f.type || "application/pdf", data: await toBase64(f) } }),
      })),
    );
  const runMail = () =>
    run(
      (sources?.mail ?? [])
        .filter((m) => pickedMail.has(m.id))
        .map((m) => ({ key: `${m.kind}:${m.id}`, title: `${m.from} · ${m.name || m.subject}`, go: () => compareMailOrder({ data: { kind: m.kind, id: m.id } }) })),
    );

  // סיכום לכל מודל: ציון ממוצע, ניצחונות, זמן ממוצע, כשלונות
  const summary = useMemo(() => {
    const by = new Map<string, { scores: number[]; wins: number; ms: number[]; failed: number }>();
    for (const r of rows) {
      for (const c of r.result?.candidates ?? []) {
        if (c.model === "intake") continue;
        const s = by.get(c.label) ?? { scores: [], wins: 0, ms: [], failed: 0 };
        s.scores.push(c.score);
        if (c.ms) s.ms.push(c.ms);
        if (c.error) s.failed++;
        if (c.model === r.result?.best) s.wins++;
        by.set(c.label, s);
      }
    }
    return [...by.entries()]
      .map(([label, s]) => ({ label, avg: s.scores.reduce((a, b) => a + b, 0) / Math.max(1, s.scores.length), n: s.scores.length, wins: s.wins, ms: s.ms.length ? s.ms.reduce((a, b) => a + b, 0) / s.ms.length : 0, failed: s.failed }))
      .sort((a, b) => b.avg - a.avg);
  }, [rows]);

  return (
    <section className="grid gap-4 rounded-xl border border-line bg-card p-4" aria-label="השוואת מודלים">
      <div>
        <h2 className="text-lg font-bold">השוואת מודלים לקריאת הזמנות</h2>
        <p className="text-sm text-muted">
          כל הזמנה נקראת בכל מודל, ונקבע ציון לכל קריאה: שדות, סכומים, התאמה לטקסט שבקובץ והסכמה בין המודלים. המנצח נשמר ללקוח / לפורמט — ואחרי ההזמנה נשמרת, נבדק גם מול מה שנשמר בפועל.
        </p>
        {sources ? (
          <p className="mt-1 text-sm">
            מודלים: <bdi dir="ltr">{sources.models.join(" · ")}</bdi>
            {sources.route !== "gateway" ? <span className="ms-2 font-semibold text-hold-ink">בלי מפתח AI Gateway — רק Grok. להשוואה עם Claude / Gemini / GPT מוסיפים AI_GATEWAY_API_KEY ב־Vercel</span> : null}
            {sources.gatewayRefusal ? (
              <span className="mt-1 block text-hold-ink">
                ה־Gateway סירב לאחרונה: <bdi dir="ltr">{sources.gatewayRefusal}</bdi>
              </span>
            ) : null}
          </p>
        ) : null}
      </div>
      <Note text={error} />

      <div className="grid gap-2 rounded-lg border border-line p-3">
        <p className="font-semibold">קבצי הזמנות (כמו גרירה למסך פתיחת ההזמנה)</p>
        <input type="file" multiple accept=".pdf,image/*" aria-label="קבצי הזמנות להשוואה" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
        <div>
          <BarButton disabled={busy || !files.length} onClick={() => void runFiles()}>
            השוואה ל־{heNum(files.length)} קבצים
          </BarButton>
        </div>
      </div>

      <div className="grid gap-2 rounded-lg border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex-1 font-semibold">הזמנות שהגיעו ב־Gmail ({heNum(sources?.mail.length ?? 0)})</p>
          <BarButton disabled={busy || !pickedMail.size} onClick={() => void runMail()}>
            השוואה ל־{heNum(pickedMail.size)} מיילים
          </BarButton>
        </div>
        <div className="max-h-56 overflow-y-auto text-sm">
          {(sources?.mail ?? []).map((m) => (
            <label key={m.id} className="flex items-center gap-2 py-0.5">
              <input
                type="checkbox"
                checked={pickedMail.has(m.id)}
                onChange={() =>
                  setPickedMail((cur) => {
                    const next = new Set(cur);
                    if (next.has(m.id)) next.delete(m.id);
                    else next.add(m.id);
                    return next;
                  })
                }
              />
              <span className="text-muted">{fmtDateTime(m.received)}</span>
              <bdi>{m.from}</bdi> · {m.name || <span className="text-muted">בלי קובץ — {m.subject}</span>}
            </label>
          ))}
        </div>
      </div>

      {summary.length ? (
        <div className="grid gap-1">
          <p className="font-semibold">סיכום לכל מודל</p>
          <table className="w-full text-sm">
            <thead className="text-muted">
              <tr>
                <th className="text-start">מודל</th>
                <th className="text-start">ציון ממוצע</th>
                <th className="text-start">ניצחונות</th>
                <th className="text-start">הזמנות</th>
                <th className="text-start">זמן ממוצע</th>
                <th className="text-start">נכשל</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((s) => (
                <tr key={s.label} className="border-t border-line">
                  <td>
                    <bdi dir="ltr">{s.label}</bdi>
                  </td>
                  <td className="font-semibold">{Math.round(s.avg)}</td>
                  <td>{heNum(s.wins)}</td>
                  <td>{heNum(s.n)}</td>
                  <td>{s.ms ? `${(s.ms / 1000).toFixed(1)} ש׳` : "—"}</td>
                  <td>{heNum(s.failed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {rows.map((r) => (
        <div key={r.key} className="grid gap-1 rounded-lg border border-line p-3" aria-label={`השוואה · ${r.title}`}>
          <p className="font-semibold">
            <bdi>{r.title}</bdi>
            {r.result ? (
              <span className="ms-2 text-xs font-normal text-muted">
                {PATH[r.result.path] ?? r.result.path} · פורמט <bdi dir="ltr">{r.result.formatKey || "—"}</bdi>
                {r.result.best ? (
                  <>
                    {" "}
                    · נבחר <bdi dir="ltr">{r.result.best}</bdi>
                  </>
                ) : null}
              </span>
            ) : null}
          </p>
          {r.running ? <p className="text-sm text-muted">קורא בכל המודלים…</p> : null}
          {r.error ? <Note text={r.error} /> : null}
          {r.result ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="text-muted">
                    <tr>
                      <th className="text-start">קריאה</th>
                      <th className="text-start">ציון</th>
                      <th className="text-start">זמן</th>
                      <th className="text-start">לקוח</th>
                      <th className="text-start">ח.פ.</th>
                      <th className="text-start">הזמנה</th>
                      <th className="text-start">שורות</th>
                      <th className="text-start">שורה ראשונה</th>
                      <th className="text-start">מה חסר</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.result.candidates.map((c) => (
                      <tr key={c.label} className={`border-t border-line ${c.model === r.result!.best ? "bg-run/40" : ""}`}>
                        <td>
                          <bdi dir="ltr">{c.label}</bdi>
                        </td>
                        <td className="font-semibold">{c.score}</td>
                        <td>{c.ms ? `${(c.ms / 1000).toFixed(1)} ש׳` : "—"}</td>
                        <td>{c.customer}</td>
                        <td>{c.taxId}</td>
                        <td>{c.orderNo}</td>
                        <td>{heNum(c.lines)}</td>
                        <td className="max-w-72 truncate" title={c.first}>
                          {c.first}
                        </td>
                        <td className="text-xs text-hold-ink">{c.error || c.checks.join(" · ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {r.result.mailVsScreen.length ? (
                <div className="text-sm">
                  <p className="font-semibold">מייל מול מסך (מה שנקלט מהמייל / קריאה כמו במסך הפתיחה):</p>
                  <ul className="list-disc ps-5">
                    {r.result.mailVsScreen.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </div>
              ) : r.result.source === "mail" ? (
                <p className="text-sm text-muted">מייל מול מסך: אותה תוצאה</p>
              ) : null}
            </>
          ) : null}
        </div>
      ))}

      {sources?.formats.length ? (
        <div className="grid gap-1">
          <p className="font-semibold">המודל לכל לקוח / פורמט (נלמד)</p>
          <table className="w-full text-sm">
            <thead className="text-muted">
              <tr>
                <th className="text-start">פורמט</th>
                <th className="text-start">לקוח</th>
                <th className="text-start">מודל</th>
                <th className="text-start">לפי</th>
                <th className="text-start">קריאות</th>
                <th className="text-start">עודכן</th>
              </tr>
            </thead>
            <tbody>
              {sources.formats.map((f) => (
                <tr key={f.key} className="border-t border-line">
                  <td>
                    <bdi dir="ltr">{f.key}</bdi>
                  </td>
                  <td>{f.label}</td>
                  <td>
                    <bdi dir="ltr">{f.bestModel}</bdi>
                  </td>
                  <td>{f.decidedBy}</td>
                  <td>{heNum(f.reads)}</td>
                  <td>{fmtDateTime(f.decidedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
