
import { Flame } from "lucide-react";
import { useEffect, useState } from "react";
import { DataTable, Note, Shell } from "@/components/mes-ui";
import { listTrialPlants, type TrialPlantRow } from "@/lib/mes/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { MachineLabel, stationLabel } from "@/modules/trial_demo/ui/trial-ui";
import type { StationId } from "@/modules/trial_demo/rules/trial";
import { trialText } from "@/modules/trial_demo/rules/trial-text";

const he = trialText("he");

/**
 * לוח Trial plants (בעלים): קונים מבחוץ שפתחו מפעל ניסיון ב־/trial. חמים קודם.
 * ליד חם רק אם הקובץ שלו, וגם שמר הצעה אחרי שינוי או אישר הזמנה (rules/trial.ts hotLead).
 */

export function TrialPlants() {
  const [rows, setRows] = useState<TrialPlantRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void listTrialPlants().then((res) => (res.ok ? setRows(res.data) : setError(res.error)));
  }, []);
  const hot = rows?.filter((r) => r.hot).length ?? 0;
  const open = rows?.filter((r) => !r.locked).length ?? 0;
  return (
    <Shell title="מפעלי ניסיון · Trial plants" backTo="/floor" hint="קונה מבחוץ פותח מפעל ניסיון משלו בכתובת /trial (מפעל נפרד — לא רואה שום נתון של אות הזהב). ליד חם רק אם הקובץ שלו, וגם שמר הצעה אחרי שינוי או אישר הזמנה.">
      <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-3 p-3">
        <Note text={error} />
        {rows === null && !error ? <p className="min-h-dvh py-8 text-center text-muted">טוען…</p> : null}
        {rows ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Stat label="מפעלי ניסיון" value={rows.length} />
              <Stat label="פתוחים (30 יום)" value={open} />
              <Stat label="לידים חמים" value={hot} />
            </div>
            {rows.length === 0 ? (
              <p className="rounded-lg border border-line bg-card px-3 py-3 text-sm text-muted">עוד אין מפעלי ניסיון. הקישור לקונים: /trial</p>
            ) : (
              <DataTable>
                <thead>
                  <tr className="border-b border-line text-muted">
                    <th className="px-2 py-2 text-right font-semibold">ליד</th>
                    <th className="px-2 py-2 text-right font-semibold">מפעל</th>
                    <th className="px-2 py-2 text-right font-semibold">איש קשר</th>
                    <th className="px-2 py-2 text-right font-semibold">מדינה</th>
                    <th className="px-2 py-2 text-right font-semibold">מכונות ותחנות</th>
                    <th className="px-2 py-2 text-right font-semibold">עליו</th>
                    <th className="px-2 py-2 text-right font-semibold">נפתח</th>
                    <th className="px-2 py-2 text-right font-semibold">נותרו</th>
                    <th className="px-2 py-2 text-right font-semibold">קריאות</th>
                    <th className="px-2 py-2 text-right font-semibold">הצעות</th>
                    <th className="px-2 py-2 text-right font-semibold">הזמנות</th>
                    <th className="px-2 py-2 text-right font-semibold">פעילות אחרונה</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.plantId} className={`border-b border-line align-top ${r.hot ? "bg-risk" : ""}`}>
                      <td className="min-w-48 px-2 py-2">
                        {r.hot ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-late-ink px-2 py-0.5 text-xs font-bold text-card">
                            <Flame className="size-3.5" aria-hidden />
                            ליד חם
                          </span>
                        ) : (
                          <span className="text-xs text-muted">—</span>
                        )}
                        {r.why ? <span className="mt-1 block max-w-56 text-xs text-muted">{r.why}</span> : null}
                      </td>
                      <td className="px-2 py-2 font-semibold text-title">{r.plantName}</td>
                      <td className="px-2 py-2">
                        <span className="block">{r.contactName}</span>
                        <a dir="ltr" href={`mailto:${r.email}`} className="block text-xs text-action-ink">
                          {r.email}
                        </a>
                        <span className="block text-xs text-muted">
                          {r.verified ? "מייל אושר" : "מייל לא אושר"}
                          {r.marketing ? " · מסכים/ה לעדכונים" : " · בלי עדכונים"}
                        </span>
                      </td>
                      <td className="px-2 py-2">{r.country}</td>
                      <td className="px-2 py-2 text-xs">
                        {r.machines.map((m) => (
                          <span key={m.n} className="block whitespace-nowrap">
                            <MachineLabel m={m} t={he} />
                          </span>
                        ))}
                        <span className="mt-1 block text-muted">{r.stations.map((id) => stationLabel(id as StationId, "he")).join(" · ")}</span>
                      </td>
                      <td className="min-w-40 px-2 py-2 text-xs">
                        {r.profile ? (
                          <span className="block" dir="ltr">
                            {[r.profile.segment, r.profile.size && `${r.profile.size} people`, r.profile.system, r.profile.role].filter(Boolean).join(" · ")}
                          </span>
                        ) : (
                          <span className="text-muted">לא ענה</span>
                        )}
                        {r.sampleOnly ? <span className="mt-1 block text-muted">רק דוגמה, בלי קובץ משלו</span> : null}
                      </td>
                      <td className="px-2 py-2 tabular-nums">{fmtDate(r.createdAt)}</td>
                      <td className="px-2 py-2">
                        {r.locked ? <span className="text-muted">נעול (קריאה בלבד)</span> : `${r.daysLeft} ימים`}
                        {r.locked ? <span className="block text-xs text-muted">נמחק ב־{fmtDate(r.deletesAt)}</span> : null}
                      </td>
                      <td className="px-2 py-2 tabular-nums">
                        {r.readings} / {r.limit}
                        <span className="block text-xs text-muted">{r.filesRead} נקראו</span>
                      </td>
                      <td className="px-2 py-2 tabular-nums">
                        {r.quotes}
                        {r.quotesChanged ? <span className="block text-xs text-muted">{r.quotesChanged} אחרי שינוי</span> : null}
                      </td>
                      <td className="px-2 py-2 tabular-nums">{r.orders}</td>
                      <td className="px-2 py-2 tabular-nums">{fmtDateTime(r.lastAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            )}
          </>
        ) : null}
      </div>
    </Shell>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="grid min-w-28 rounded-md border border-line bg-card px-3 py-1.5">
      <span className="text-xl font-bold tabular-nums">{value.toLocaleString("he-IL")}</span>
      <span className="text-xs text-muted">{label}</span>
    </div>
  );
}
