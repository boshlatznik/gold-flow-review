/**
 * תעודות משלוח → חשבשבת (בעלים 29.10.2026: "כל תעודה שהוצאה ב gold flow תיראה בחשבשבת"): הממתינות, בחירה, קובץ אחד
 * (IMOVEIN.DOC + IMOVEIN.PRM) וסימון "נשלחה"; מה שכבר נשלח — לפי אצווה, עם הורדה חוזרת והחזרה לממתינות.
 * בחשבשבת: יבוא תנועות מלאי מקובץ טקסט, מתיקיית הקלט שבהגדרות הממשקים. החישוב והסימונים בשרת (api/hash-export).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, DataTable, Note } from "@/components/mes-ui";
import { HashCheckView, HashDiagView, HashRunLine } from "@/components/hash-diag";
import { FixClosedReport } from "@/components/fix-closed-report";
import { CancelDialog } from "@/components/delivery-cancel";
import { download1255 } from "@/components/delivery-docs";
import { HashFileDialog } from "@/components/hash-file-dialog";
import {
  chargeAuxNow,
  listAuxWaiting,
  type AuxWaiting,
  createHashToken,
  downloadHashBatch,
  exportHash,
  hashSyncStatus,
  listHashExport,
  markHashSent,
  setHashGuardMode,
  setHashSyncMode,
  type HashExportView,
  type HashFile,
  type HashRow,
  type HashSyncStatus,
} from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { heDate, heDateTime } from "@/lib/mes/rules/delivery-status";
import { heNum, unitPriceShown } from "@/lib/mes/catalog";
import { auxPrice } from "@/lib/mes/rules/aux-item";

const money = (v: number) => v.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function save(file: HashFile) {
  download1255("IMOVEIN.DOC", file.doc);
  // שני קבצים ברצף: הדפדפן מוריד את השני רק אחרי רגע
  window.setTimeout(() => download1255("IMOVEIN.PRM", file.prm), 400);
}

const MODE_LABEL: Record<string, string> = { off: "כבוי", dry: "בדיקה — קבצים בלבד", live: "קולט לחשבשבת" };
const GUARD_LABEL: Record<string, string> = { warn: "מתריעה ושולחת", block: "עוצרת תעודה בעייתית" };
const DOC_TYPE_LABEL: Record<number, string> = { 4: "תעודת משלוח", 10: "ת.מ. סוכן", 119: "תעודת משלוח יצוא", 135: "ת.מ. יצוא סוכן" };

/** מה קרה לתעודה בקליטה האוטומטית */
function hashStatusText(row: HashRow): string {
  if (row.hashStatus === "imported") {
    const check = row.check === "ok" ? " · נבדקה: תקינה" : row.check ? ` · הבדל: ${row.check}` : "";
    return `נקלטה${row.hashDocId ? ` (${DOC_TYPE_LABEL[row.hashDocType ?? 0] ?? `מסמך ${row.hashDocType}`}, מזהה ${row.hashDocId})` : ""}${check}`;
  }
  if (row.hashStatus === "failed") return `נכשלה: ${row.hashError}`;
  if (row.hashStatus === "sent") return "מחכה לקליטה בשרת";
  return "";
}

/**
 * קליטה אוטומטית (בעלים 30.10.2026: "אני מעוניין במערכת אוטומטית - ללא לחיצה על הייבוא"): הסקריפט בשרת חשבשבת
 * (hash-sync.ps1, משימה מתוזמנת) — מפתח שמוצג פעם אחת והבעלים מדביק בשרת, המצב (כבוי / בדיקה / קולט) ומה קרה בריצה האחרונה.
 */
function HashSyncBox({ onChange }: { onChange: () => void }) {
  const { t } = useT();
  const [status, setStatus] = useState<HashSyncStatus | null>(null);
  const [token, setToken] = useState("");
  const [note, setNote] = useState("");
  const load = useCallback(() => {
    void hashSyncStatus().then((res) => res.ok && setStatus(res.data));
  }, []);
  useEffect(load, [load]);

  async function newToken() {
    setNote("");
    const res = await createHashToken();
    if (!res.ok) return setNote(res.error);
    setToken(res.data.token);
    load();
  }
  async function mode(next: string) {
    setNote("");
    const res = await setHashSyncMode({ data: { mode: next } });
    if (!res.ok) return setNote(res.error);
    load();
    onChange();
  }
  async function guard(next: string) {
    setNote("");
    const res = await setHashGuardMode({ data: { mode: next } });
    if (!res.ok) return setNote(res.error);
    load();
    onChange();
  }

  if (!status) return null;
  return (
    <section className="grid gap-1 rounded-lg border border-line bg-card p-2 text-sm" aria-label="קליטה אוטומטית">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">קליטה אוטומטית לחשבשבת</span>
        {status.connected ? (
          <>
            <span className="text-muted">
              {status.computer || "השרת"} · {status.lastSeen ? `פנה לאחרונה ${status.lastSeen}` : "עוד לא פנה"}
            </span>
            <label className="flex items-center gap-1">
              מצב
              <select className="h-9 rounded-md border border-line bg-card px-1" value={status.mode} onChange={(e) => void mode(e.target.value)} aria-label="מצב הקליטה האוטומטית">
                {Object.entries(MODE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              בדיקה לפני שליחה
              <select className="h-9 rounded-md border border-line bg-card px-1" value={status.guardMode} onChange={(e) => void guard(e.target.value)} aria-label="הבדיקה לפני השליחה">
                {Object.entries(GUARD_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <span className="text-muted">עוד לא מחובר לשרת חשבשבת.</span>
        )}
        <BarButton size="sm" tone="ghost" onClick={() => void newToken()}>
          {status.connected ? "מפתח חדש לשרת" : "יצירת מפתח לשרת חשבשבת"}
        </BarButton>
      </div>
      {status.lastChange ? (
        <p className="text-muted" data-testid="hash-last-change">
          {t("hash.lastChange", { name: status.lastChange.by, time: status.lastChange.at })}
        </p>
      ) : null}
      {status.lastReport ? (
        <p className="text-muted">
          ריצה אחרונה: נקלטו {heNum(status.lastReport.imported ?? 0)}, נכשלו {heNum(status.lastReport.failed ?? 0)}
          {status.lastReport.at ? ` · ${heDateTime(status.lastReport.at)}` : ""}
        </p>
      ) : null}
      {status.lastError ? <p className="text-[#b42318]">שגיאה אחרונה בשרת: {status.lastError}</p> : null}
      {status.lastReport?.run ? <HashRunLine run={status.lastReport.run} /> : null}
      {status.lastReport?.check ? <HashCheckView check={status.lastReport.check} /> : null}
      {status.lastReport?.diag ? <HashDiagView diag={status.lastReport.diag} /> : null}
      {token ? (
        <p className="rounded-md bg-paper p-2" role="status">
          המפתח (מוצג פעם אחת): <bdi dir="ltr" className="select-all font-mono">{token}</bdi>
          <span className="block text-muted">מדביקים אותו בשרת חשבשבת בקובץ ProgramData\GoldFlow\hash-sync.json. המפתח הקודם הפסיק לעבוד, והמצב חזר לבדיקה.</span>
        </p>
      ) : null}
      <Note text={note} />
    </section>
  );
}

export function HashExportPanel() {
  const { t } = useT();
  /** תעודה שהקובץ שלה מוצג (תצוגת קובץ / הורדה לקליטה ידנית) */
  const [fileOf, setFileOf] = useState<{ id: string; docNo: string } | null>(null);
  const [view, setView] = useState<HashExportView | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [auxAsk, setAuxAsk] = useState(false);
  /** חיוב חומר עזר שמבטלים (מסמך בלי תעודה: אין לו מסך אחר) */
  const [cancelCharge, setCancelCharge] = useState("");
  /** תעודה שסומנה ביד ושואלים עליה לפני שהיא חוזרת לממתינות */
  const [backAsk, setBackAsk] = useState("");
  const [auxRound, setAuxRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(() => {
    void listHashExport().then((res) => {
      if (res.ok) setView(res.data);
      else setMsg(res.error);
    });
  }, []);
  useEffect(load, [load]);

  const pending = view?.pending ?? [];
  const batches = useMemo(() => {
    const map = new Map<string, HashRow[]>();
    for (const row of view?.sent ?? []) map.set(row.batch, [...(map.get(row.batch) ?? []), row]);
    return [...map.entries()];
  }, [view]);
  const all = pending.length > 0 && pending.every((r) => picked.has(r.id));

  function toggle(id: string) {
    setAuxAsk(false);
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function run(work: () => Promise<string>) {
    setAuxAsk(false);
    setBusy(true);
    setMsg("");
    try {
      setMsg(await work());
    } finally {
      setBusy(false);
      setPicked(new Set());
      load();
    }
  }

  const send = () =>
    run(async () => {
      const res = await exportHash({ data: { ids: [...picked] } });
      if (!res.ok) return res.error;
      save(res.data);
      const skipped = res.data.skipped.length ? ` · לא נכללו: ${res.data.skipped.map((s) => `${s.docNo} (${s.why})`).join(", ")}` : "";
      const warnings = res.data.warnings.length ? ` · לבדוק: ${res.data.warnings.join(", ")}` : "";
      return `הקובץ ירד: ${res.data.count} תעודות (IMOVEIN.DOC + IMOVEIN.PRM). שמים אותם בתיקיית הקלט של חשבשבת, ובחשבשבת: יבוא תנועות מלאי ← יבוא מקובץ טקסט${skipped}${warnings}`;
    });
  const markDone = () => {
    // "כבר בחשבשבת" לא בונה קובץ: חומר עזר על התעודה לא יישלח. שואלים לפני
    const withAux = pending.filter((r) => picked.has(r.id) && r.aux.length);
    if (withAux.length && !auxAsk) {
      setAuxAsk(true);
      return;
    }
    setAuxAsk(false);
    return run(async () => {
      const res = await markHashSent({ data: { ids: [...picked], sent: true } });
      return res.ok ? `${res.data} תעודות סומנו "כבר בחשבשבת"` : res.error;
    });
  };
  const back = (ids: string[]) =>
    run(async () => {
      setBackAsk("");
      const res = await markHashSent({ data: { ids, sent: false } });
      return res.ok ? `${res.data} הוחזרו לממתינות` : res.error;
    });
  const again = (batch: string) =>
    run(async () => {
      const res = await downloadHashBatch({ data: { batch } });
      if (!res.ok) return res.error;
      save(res.data);
      return `הקובץ של האצווה ירד שוב (${res.data.count} תעודות)`;
    });

  if (!view) return <p className="text-sm text-muted">טוען…</p>;
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3" aria-label="חשבשבת">
      <HashSyncBox onChange={load} />
      {fileOf ? <HashFileDialog id={fileOf.id} docNo={fileOf.docNo} onClose={() => setFileOf(null)} /> : null}
      <FixClosedReport />
      <AuxWaitingBox key={auxRound} onChange={load} />
      {cancelCharge ? (
        <CancelDialog
          ids={[cancelCharge]}
          onClose={() => setCancelCharge("")}
          onDone={(summary) => {
            setPicked((cur) => new Set([...cur].filter((id) => id !== cancelCharge)));
            setCancelCharge("");
            setMsg(summary);
            setAuxRound((n) => n + 1);
            load();
          }}
        />
      ) : null}
      <p className="text-sm text-muted">
        תעודות שהונפקו ועוד לא נשלחו לחשבשבת. בוחרים ומורידים קובץ אחד, ושמים את IMOVEIN.DOC ו־IMOVEIN.PRM בתיקיית הקלט של
        חשבשבת (כללי ← הגדרות ממשקים). בחשבשבת: כללי ← ממשקים - יבוא נתוני מלאי ← יבוא תנועות מלאי ← יבוא מקובץ טקסט ← הפקה, והתעודות
        נכנסות כתעודות משלוח סוכן, במספר של GOLD FLOW, עם המחיר מההזמנה. תעודה שנשלחה לא תישלח שוב.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <BarButton disabled={busy || picked.size === 0} onClick={() => void send()}>
          הורדת קובץ לחשבשבת ({heNum(picked.size)})
        </BarButton>
        <BarButton tone="ghost" disabled={busy || picked.size === 0} onClick={() => void markDone()}>
          כבר בחשבשבת ({heNum(picked.size)})
        </BarButton>
        <span className="text-sm text-muted">ממתינות: {heNum(pending.length)}</span>
      </div>
      {auxAsk ? (
        <p className="rounded-lg bg-setup/60 px-3 py-2 text-sm" role="alert">
          בתעודות שסימנת יש חיוב חומר עזר, וסימון "כבר בחשבשבת" לא שולח אותו. אם הוא לא הוקלד שם, הוא לא יחויב. כדי להמשיך לוחצים שוב על "כבר בחשבשבת".
        </p>
      ) : null}
      <Note text={msg} />
      {pending.length ? (
        <DataTable>
          <thead>
            <tr>
              <th className="px-2 py-2 text-right">
                <input type="checkbox" className="size-5" checked={all} onChange={() => {
                    setAuxAsk(false);
                    setPicked(all ? new Set() : new Set(pending.map((r) => r.id)));
                  }} aria-label="בחירת כל הממתינות" />
              </th>
              <th className="px-2 py-2 text-right">תעודה</th>
              <th className="px-2 py-2 text-right">תאריך</th>
              <th className="px-2 py-2 text-right">לקוח</th>
              <th className="px-2 py-2 text-right" title="מפתח החשבון בחשבשבת">מס׳ לקוח</th>
              <th className="px-2 py-2 text-right">שורות</th>
              <th className="px-2 py-2 text-right">סכום</th>
              <th className="px-2 py-2 text-right">הערות</th>
            </tr>
          </thead>
          <tbody>
            {pending.map((row) => (
              <tr key={row.id} className={picked.has(row.id) ? "bg-run/40" : "even:bg-paper"}>
                <td className="px-2 py-1">
                  <input type="checkbox" className="size-5" checked={picked.has(row.id)} onChange={() => toggle(row.id)} aria-label={`בחירת תעודה ${row.docNo}`} />
                </td>
                <td className="px-2 py-1 font-semibold">
                  <bdi dir="ltr">{row.docNo}</bdi>
                </td>
                <td className="px-2 py-1">{heDate(row.docDate)}</td>
                <td className="px-2 py-1">{row.customer}</td>
                <td className="px-2 py-1">{row.customerKey || "—"}</td>
                <td className="px-2 py-1">{heNum(row.lines)}</td>
                <td className="px-2 py-1">{money(row.value)}</td>
                <td className="px-2 py-1 text-[#9a5b12]">
                  {row.problems.join(" · ")}
                  {row.aux.length ? <span className="block text-muted">כולל חומר עזר: {row.aux.join(", ")}</span> : null}
                  <button type="button" className="mt-1 me-1 rounded-md border border-line px-2 py-0.5 text-xs font-semibold text-title hover:bg-paper" aria-label={t("hashFile.openAria", { doc: row.docNo })} onClick={() => setFileOf({ id: row.id, docNo: row.docNo })}>
                    {t("hashFile.open")}
                  </button>
                  {row.kind === "charge" ? (
                    <button type="button" className="mt-1 rounded-md border border-line px-2 py-0.5 text-xs font-semibold text-title hover:bg-paper" aria-label={`ביטול חיוב ${row.docNo}`} onClick={() => setCancelCharge(row.id)}>
                      ביטול חיוב
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : (
        <p className="text-sm text-muted">אין תעודות שממתינות לחשבשבת.</p>
      )}
      {batches.length ? (
        <div className="grid gap-2" aria-label="נשלחו לחשבשבת">
          <h2 className="font-semibold">נשלחו לחשבשבת</h2>
          {batches.map(([batch, rows]) => {
            // מה שנקלט לא חוזר: הוא היה נשלח שוב. מה שסומן ביד אינו אצווה, ולכן כל תעודה חוזרת לבד, ואחרי שאלה
            const returnable = rows.filter((r) => r.hashStatus !== "imported");
            return (
            <div key={batch || "hand"} className="grid gap-1 rounded-lg border border-line bg-card p-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{batch || "סומנו ביד — כבר בחשבשבת"}</span>
                <span className="text-muted">{rows[0]?.sentBy ? `· ${rows[0].sentBy}` : ""}</span>
                {batch ? (
                  <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void again(batch)}>
                    הורדה שוב
                  </BarButton>
                ) : null}
                {batch && returnable.length ? (
                  backAsk === batch ? (
                    <span className="flex flex-wrap items-center gap-1" role="alert">
                      <span>הקובץ של האצווה עוד מחכה לקליטה. אם הוא לא אבד, הוא ייקלט גם אחרי ההחזרה, והתעודות ייכנסו פעמיים. להחזיר?</span>
                      <button type="button" disabled={busy} className="rounded-md bg-action px-2 py-0.5 text-xs font-bold text-title disabled:opacity-50" onClick={() => void back(returnable.map((r) => r.id))}>
                        כן, להחזיר
                      </button>
                      <button type="button" className="rounded-md border border-line px-2 py-0.5 text-xs font-semibold" onClick={() => setBackAsk("")}>
                        לא
                      </button>
                    </span>
                  ) : (
                    <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => (returnable.some((r) => r.hashStatus === "sent") ? setBackAsk(batch) : void back(returnable.map((r) => r.id)))}>
                      החזרה לממתינות{returnable.length < rows.length ? ` (${heNum(returnable.length)})` : ""}
                    </BarButton>
                  )
                ) : null}
              </div>
              <p className="text-sm text-muted">
                {rows.map((r) => r.docNo).join(" · ")}
                {rows[0]?.sentAt ? ` · ${heDateTime(rows[0].sentAt)}` : ""}
              </p>
              {!batch && returnable.length ? (
                <div className="flex flex-wrap items-center gap-1 text-sm">
                  <span className="text-muted">החזרה לממתינות:</span>
                  {returnable.map((r) =>
                    backAsk === r.id ? (
                      <span key={r.id} className="flex flex-wrap items-center gap-1" role="alert">
                        <span>
                          <bdi dir="ltr">{r.docNo}</bdi> תישלח לחשבשבת בריצה הבאה. אם היא כבר שם, היא תיכנס פעמיים. להחזיר?
                        </span>
                        <button type="button" disabled={busy} className="rounded-md bg-action px-2 py-0.5 text-xs font-bold text-title disabled:opacity-50" onClick={() => void back([r.id])}>
                          כן, להחזיר
                        </button>
                        <button type="button" className="rounded-md border border-line px-2 py-0.5 text-xs font-semibold" onClick={() => setBackAsk("")}>
                          לא
                        </button>
                      </span>
                    ) : (
                      <button key={r.id} type="button" disabled={busy} className="rounded-md border border-line px-2 py-0.5 text-xs font-semibold hover:bg-paper disabled:opacity-50" aria-label={`החזרה לממתינות ${r.docNo}`} onClick={() => setBackAsk(r.id)}>
                        <bdi dir="ltr">{r.docNo}</bdi>
                      </button>
                    ),
                  )}
                </div>
              ) : null}
              {rows
                .filter((r) => r.kind === "charge")
                .map((r) => (
                  <p key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <span>
                      חיוב חומר עזר <bdi dir="ltr">{r.docNo}</bdi>
                    </span>
                    <button type="button" className="rounded-md border border-line px-2 py-0.5 text-xs font-semibold hover:bg-paper" aria-label={`ביטול חיוב ${r.docNo}`} onClick={() => setCancelCharge(r.id)}>
                      ביטול חיוב
                    </button>
                  </p>
                ))}
              {rows.some((r) => r.hashStatus) ? (
                <ul className="grid gap-0.5 text-sm">
                  {rows
                    .filter((r) => r.hashStatus)
                    .map((r) => (
                      <li key={r.id} className={r.hashStatus === "failed" || (r.check && r.check !== "ok") ? "text-[#b42318]" : r.hashStatus === "imported" ? "text-run-ink" : "text-muted"}>
                        <bdi dir="ltr">{r.docNo}</bdi> · {hashStatusText(r)}
                        {r.guard ? <span className="text-[#9a5b12]"> · לפני השליחה: {r.guard}</span> : null}
                      </li>
                    ))}
                </ul>
              ) : null}
            </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/**
 * חומרי עזר שעוד לא חויבו (בעלים 2.11, SH02): הם מחכים לתעודה הראשונה של ההזמנה. הזמנה בלי שורות ייצור פעילות לא תביא תעודה:
 * "חיוב בלי תעודה" שולח אותם לחשבשבת במסמך משלהם, בלי הדפסה.
 */
function AuxWaitingBox({ onChange }: { onChange: () => void }) {
  const [rows, setRows] = useState<AuxWaiting[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  /** השורה ששואלים עליה לפני שנוצר מסמך לחשבשבת */
  const [asking, setAsking] = useState("");
  const load = useCallback(() => {
    void listAuxWaiting().then((res) => res.ok && setRows(res.data));
  }, []);
  useEffect(load, [load]);
  async function charge(ids: string[]) {
    setAsking("");
    setBusy(true);
    const res = await chargeAuxNow({ data: { ids } });
    setBusy(false);
    setNote(res.ok ? `נוצר מסמך ${res.data.docs.join(", ")} לחשבשבת, בלי הדפסה` : res.error);
    load();
    onChange();
  }
  if (!rows.length && !note) return null;
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm" aria-label="חומרי עזר שממתינים לחיוב">
      <h2 className="font-semibold">חומרי עזר שממתינים לחיוב ({heNum(rows.length)})</h2>
      <p className="text-muted">כל שורה עם מחיר תחויב לבד עם התעודה הראשונה של ההזמנה. לוחצים על "חיוב בלי תעודה" רק כשלא תצא תעודה, למשל כשהעבודה בוטלה.</p>
      <Note text={note} />
      <ul className="grid gap-1">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-2 py-1">
            <span className="min-w-0">
              <bdi dir="ltr">{r.orderCode}</bdi> · {r.customer} · <bdi dir="ltr">{r.itemCode}</bdi> {r.description} · {heNum(r.qty)}
              {auxPrice(r.unitPrice) > 0 ? ` · מחיר ${unitPriceShown(r.unitPrice)}` : <span className="ms-1 font-semibold text-[#9a5b12]">בלי מחיר: לא יחויב עד שיוקלד מחיר בחלון ההזמנה</span>}
              {r.openLines ? null : <span className="ms-1 font-semibold text-[#9a5b12]">אין בהזמנה שורה שמחכה לאספקה, אז לא תצא תעודה שתישא אותו</span>}
            </span>
            {asking === r.id ? (
              <span className="flex flex-wrap items-center gap-1" role="alert">
                <span>{r.openLines ? "בהזמנה יש שורות שמחכות לאספקה, והתעודה הראשונה תחייב אותו לבד. לחייב עכשיו בכל זאת?" : "ייווצר מסמך לחשבשבת בלי תעודה. לחייב?"}</span>
                <button type="button" disabled={busy} className="rounded-md bg-action px-2 py-1 text-xs font-bold text-title disabled:opacity-50" onClick={() => void charge([r.id])}>
                  כן, לחייב
                </button>
                <button type="button" className="rounded-md border border-line px-2 py-1 text-xs font-semibold" onClick={() => setAsking("")}>
                  לא
                </button>
              </span>
            ) : (
              <button type="button" disabled={busy || !(auxPrice(r.unitPrice) > 0)} className="rounded-md border border-line px-2 py-1 text-xs font-semibold hover:bg-paper disabled:opacity-50" aria-label={`חיוב בלי תעודה ${r.itemCode} ${r.orderCode}`} onClick={() => setAsking(r.id)}>
                חיוב בלי תעודה
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
