/**
 * הוראות השטאנץ: המבלט מהמחסן בלי להקליד. מה שכבר בשדה DOT — הפרטים שלו מהמחסן (מיקום, פירוק, מידה סכין, שימוש אחרון,
 * פקעות, לקוח ועבודה אחרונה; "אין מיקום רשום במחסן" כשאין). אין DOT — המבלטים שנמצאו לפקע (אותו מק״ט, מספר מהתיאור),
 * הטובים קודם, עם הסיבה; "בחירה" ממלאת DOT, ומה שריק בטופס — מיקום, פירוק, מיקום הפירוק ומידה סכין.
 */
import { useEffect, useState } from "react";
import { suggestJobDies, type DieMatch } from "@/lib/mes/api";
import { fmtDate } from "@/lib/mes/rules/dates";

const STATUS_NOTE: Record<string, string> = {
  ordered: "הוזמן — עוד לא הגיע למחסן. השטאנץ לא יתחיל עד שייקלט",
  repair: "ממתין לתיקון — השטאנץ לא יתחיל עד שיחזור",
  machine: "על מכונה עכשיו",
  scrapped: "נזרק — צריך מבלט חדש",
};

export function DieFinder({ woId, values, onFill }: { woId: string; values: Record<string, string>; onFill: (patch: Record<string, string>) => void }) {
  const dot = (values.dot ?? "").trim();
  const [found, setFound] = useState<{ current: DieMatch | null; matches: DieMatch[] } | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void suggestJobDies({ data: { woId, dot } }).then((res) => {
        if (live && res.ok) setFound(res.data);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [woId, dot]);

  function pick(m: DieMatch) {
    const patch: Record<string, string> = { dot: m.dot };
    const empty = (k: string) => !(values[k] ?? "").trim();
    if (m.location && empty("diePlace")) patch.diePlace = m.location;
    if (m.strip && empty("strip")) patch.strip = m.strip;
    if (m.stripLocation && empty("stripPlace")) patch.stripPlace = m.stripLocation;
    if (m.knife && empty("knife")) patch.knife = m.knife;
    onFill(patch);
  }

  if (!found) return null;
  if (dot) {
    const c = found.current;
    return (
      <div className="grid gap-1 rounded-lg border border-line bg-paper p-3 text-sm" aria-label="המבלט במחסן">
        {c ? (
          <>
            <p className="font-bold text-title">
              המבלט במחסן: <bdi>{c.dot}</bdi> · {c.statusLabel}
            </p>
            {/* מבלט שלא במלאי — איפה הוא עומד, במקום מיקום (משתמש, 18.10.2026) */}
            {STATUS_NOTE[c.status] ? <p className="font-semibold text-risk-ink">{STATUS_NOTE[c.status]}</p> : null}
            <Details m={c} />
            {c.location && !(values.diePlace ?? "").trim() ? (
              <button type="button" className="justify-self-start text-sm font-semibold text-action-ink underline" onClick={() => onFill({ diePlace: c.location })}>
                למלא את מיקום המבלט: {c.location}
              </button>
            ) : null}
          </>
        ) : (
          <p className="font-semibold text-risk-ink">
            <bdi>{dot}</bdi> לא נמצא במחסן המבלטים
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-2 rounded-lg border-2 border-setup bg-setup/20 p-3 text-sm" aria-label="מבלטים מתאימים במחסן">
      {found.matches.length ? (
        <>
          <p className="font-bold">נמצאו במחסן המבלטים — הטובים קודם:</p>
          {found.matches.map((m) => (
            <div key={m.dot} className="grid gap-1 rounded-md border border-line bg-card p-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-title">
                  <bdi>{m.dot}</bdi> · {m.statusLabel}
                </span>
                <button type="button" onClick={() => pick(m)} className="rounded-md bg-action px-3 py-1 text-sm font-semibold text-title hover:bg-action-deep">
                  בחירה
                </button>
              </div>
              <p className="text-xs text-muted">למה: {m.why}</p>
              <Details m={m} />
            </div>
          ))}
        </>
      ) : (
        <p className="text-muted">לא נמצא במחסן מבלט שמתאים לפקע (לפי המק״ט והמספרים בתיאור). מקלידים DOT למטה, או מזמינים מבלט חדש.</p>
      )}
    </div>
  );
}

function Details({ m }: { m: DieMatch }) {
  const rows: [string, string][] = [
    ["מיקום", m.location || "אין מיקום רשום במחסן"],
    ["פירוק", [m.strip, m.stripLocation].filter(Boolean).join(" · ")],
    ["מידה סכין", m.knife],
    ["שימוש אחרון", m.lastUsed ? fmtDate(m.lastUsed) : ""],
    ["פקעות", m.jobs ? String(m.jobs) : ""],
    ["לקוח אחרון", m.lastCustomer],
    ["עבודה אחרונה", m.lastJob],
  ];
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k} className="flex gap-1">
            <dt className="text-muted">{k}:</dt>
            <dd className={k === "מיקום" && !m.location ? "font-semibold text-risk-ink" : "font-semibold text-title"}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}
